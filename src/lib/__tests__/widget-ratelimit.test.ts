// Is the limiter actually ON these routes?
//
// A limiter that exists but is never called leaves the surface exactly as open
// as it was, while looking protected in review and in the file listing. That is
// the failure this file is for, so it drives the real route modules as HTTP
// rather than reading their source.
//
// The widget endpoints are the reason any of this exists: public, cross-origin,
// no account behind them, and /api/widget/message runs an LLM turn per accepted
// message.
import { describe, it, expect, beforeEach, vi } from "vitest";

let allowed = true;

// Every export the routes and routescope use. Mocking the module rather than
// the database keeps this about WIRING — whether the call happens at all —
// and leaves the counting itself to ratelimit.test.ts.
vi.mock("@/lib/ratelimit", () => ({
  clientIp: () => "1.2.3.4",
  rateLimit: async () => ({ allowed, retryAfterSec: 30 }),
  rateLimitAll: async () => ({ allowed, retryAfterSec: 30 }),
  WIDGET_MSG_PER_IP: { limit: 60, windowSec: 300 },
  WIDGET_POLL_PER_IP: { limit: 600, windowSec: 300 },
  widgetMsgPerSite: () => ({ limit: 600, windowSec: 300 }),
  apiPerKey: () => ({ limit: 600, windowSec: 60 }),
}));

beforeEach(() => {
  allowed = true;
  delete process.env.BROADCAST_API_KEY;
});

describe("the public widget", () => {
  it("refuses a message once the limit is reached", async () => {
    allowed = false;
    const { POST } = await import("../../app/api/widget/message/route");
    const res = await POST(new Request("https://x.test/api/widget/message", {
      method: "POST",
      headers: { origin: "https://shop.example" },
      body: JSON.stringify({ siteKey: "sk_live", visitorId: "v_9f3a21c8b704", text: "hello" }),
    }));
    expect(res.status).toBe(429);
    // A client that is told to wait can wait. Without this it retries at once.
    expect(res.headers.get("Retry-After")).toBe("30");
    // CORS still has to be present, or the browser shows a cross-origin error
    // instead of the 429 and the widget cannot explain itself.
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeTruthy();
  });

  it("refuses polling once the limit is reached", async () => {
    allowed = false;
    const { GET } = await import("../../app/api/widget/poll/route");
    const res = await GET(new Request("https://x.test/api/widget/poll?siteKey=sk_live&visitorId=v_9f3a21c8b704", {
      headers: { origin: "https://shop.example" },
    }));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
  });

  it("the limit is checked BEFORE the site key is looked up", async () => {
    // Otherwise every refused request still costs a database read, and a flood
    // with a bogus key is unbounded. A 429 for an unknown key — rather than the
    // 404 that key would earn — is what proves the order.
    allowed = false;
    const { POST } = await import("../../app/api/widget/message/route");
    const res = await POST(new Request("https://x.test/api/widget/message", {
      method: "POST",
      body: JSON.stringify({ siteKey: "no-such-key-at-all", visitorId: "v_9f3a21c8b704", text: "hi" }),
    }));
    expect(res.status).toBe(429);
  });

  it("refuses a visitor id that could not be a real one", async () => {
    // The id keys the conversation and is whatever the body says, so junk has
    // to be turned away on both the write and the read side — /poll is where a
    // guessed id would hand back somebody else's chat history.
    allowed = true;
    const { POST } = await import("../../app/api/widget/message/route");
    for (const visitorId of ["v1", "has space", "line\nbreak", "a".repeat(81)]) {
      const res = await POST(new Request("https://x.test/api/widget/message", {
        method: "POST",
        body: JSON.stringify({ siteKey: "sk_live", visitorId, text: "hi" }),
      }));
      expect(res.status, visitorId).toBe(400);
    }

    const { GET } = await import("../../app/api/widget/poll/route");
    const poll = await GET(new Request("https://x.test/api/widget/poll?siteKey=sk_live&visitorId=v1"));
    expect(poll.status).toBe(400);
  });

  it("still validates the request before counting it", async () => {
    // A malformed call is a 400, not a 429 — it should not consume anyone's
    // allowance, and the caller needs to be told what is actually wrong.
    allowed = false;
    const { POST } = await import("../../app/api/widget/message/route");
    const res = await POST(new Request("https://x.test/api/widget/message", {
      method: "POST",
      body: JSON.stringify({ siteKey: "sk_live" }),   // no visitorId, no text
    }));
    expect(res.status).toBe(400);
  });
});

describe("the integration API", () => {
  it("refuses an AUTHENTICATED caller over the limit", async () => {
    // Authenticated is not the same as unlimited: a leaked key that can
    // broadcast should not be able to empty an account before anyone notices.
    allowed = false;
    process.env.BROADCAST_API_KEY = "company-key";
    const { POST } = await import("../../app/api/broadcast/route");
    const res = await POST(new Request("https://x.test/api/broadcast", {
      method: "POST",
      headers: { authorization: "Bearer company-key" },
      body: "{}",
    }));
    expect(res.status).toBe(429);
  });

  it("answers 401 before 429 for a caller with no key at all", async () => {
    // An unauthenticated caller must not learn anything about limits, and must
    // not be able to fill another caller's bucket by guessing.
    allowed = false;
    process.env.BROADCAST_API_KEY = "company-key";
    const { POST } = await import("../../app/api/broadcast/route");
    const res = await POST(new Request("https://x.test/api/broadcast", {
      method: "POST",
      headers: { authorization: "Bearer wrong" },
      body: "{}",
    }));
    expect(res.status).toBe(401);
  });

  it("lets an authenticated caller under the limit through", async () => {
    // The control. A wrapper that refused everything would pass every test
    // above while taking the company's live integrations offline.
    process.env.BROADCAST_API_KEY = "company-key";
    const { POST } = await import("../../app/api/broadcast/route");
    const res = await POST(new Request("https://x.test/api/broadcast", {
      method: "POST",
      headers: { authorization: "Bearer company-key" },
      body: "not json",
    }));
    expect(res.status).toBe(400);   // reached the handler
  });
});
