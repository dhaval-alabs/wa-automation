// The twelve server-to-server routes, driven as HTTP.
//
// Each of these used to check its own credential on the first line of the
// handler. Those checks were deleted when the routes moved to keyScoped(),
// which authenticates before the handler runs — and the entire suite stayed
// green through the deletion. Nothing covered them.
//
// So this file does not read the source. It imports each route module and
// calls the exported handler with a real Request, because "the wrapper does
// it" is precisely the assumption worth driving rather than asserting.
//
// A route that loses its wrapper, or gains a path around it, fails here.
import { describe, it, expect, beforeEach } from "vitest";

type Method = "GET" | "POST";

// Every route the integration API exposes, and the credential family it
// belongs to. Keep this list complete: a new machine-facing route that is not
// listed is not covered, and the control below only proves the list is not
// empty, not that it is exhaustive.
const ROUTES: { path: string; method: Method; scope: string }[] = [
  { path: "../../app/api/broadcast/route", method: "POST", scope: "broadcast" },
  { path: "../../app/api/broadcast/status/route", method: "GET", scope: "broadcast" },
  { path: "../../app/api/contacts/route", method: "POST", scope: "contacts" },
  { path: "../../app/api/events/route", method: "POST", scope: "events" },
  { path: "../../app/api/otp/send/route", method: "POST", scope: "otp" },
  { path: "../../app/api/otp/verify/route", method: "POST", scope: "otp" },
  { path: "../../app/api/crm/suggest/route", method: "POST", scope: "crm" },
  { path: "../../app/api/crm/insights/route", method: "GET", scope: "crm" },
  { path: "../../app/api/crm/lead/route", method: "GET", scope: "crm" },
  { path: "../../app/api/crm/lead/route", method: "POST", scope: "crm" },
  { path: "../../app/api/crm/templates/route", method: "GET", scope: "crm" },
  { path: "../../app/api/crm/send/route", method: "POST", scope: "crm" },
  { path: "../../app/api/crm/thread/route", method: "GET", scope: "crm" },
  { path: "../../app/api/crm/broadcast/route", method: "POST", scope: "crm" },
];

const ENV = ["BROADCAST_API_KEY", "CRM_API_KEY", "CRM_PANEL_TOKEN", "OTP_API_SECRET"];

beforeEach(() => {
  // No platform credential configured, and no database reachable — so the only
  // possible answer for an unauthenticated request is a refusal.
  for (const v of ENV) delete process.env[v];
});

async function call(path: string, method: Method, headers: Record<string, string> = {}) {
  const mod = await import(path);
  const handler = mod[method];
  expect(handler, `${path} exports no ${method}`).toBeTypeOf("function");
  const url = "https://x.test/api/test?phone=919999999999";
  const req = new Request(url, method === "GET" ? { headers } : { method, headers, body: "{}" });
  return handler(req);
}

describe("no credential is refused", () => {
  it("there are routes to check — the control", () => {
    expect(ROUTES.length).toBeGreaterThanOrEqual(14);
  });

  for (const { path, method, scope } of ROUTES) {
    const name = path.replace("../../app/api/", "").replace("/route", "");
    it(`${method} /api/${name} (${scope}) refuses a request with no key`, async () => {
      const res = await call(path, method);
      expect(res.status, `${name} let an unauthenticated caller through`).toBe(401);
    });
  }
});

describe("a wrong credential is refused", () => {
  for (const { path, method } of ROUTES) {
    const name = path.replace("../../app/api/", "").replace("/route", "");
    it(`${method} /api/${name} refuses a key that is not ours`, async () => {
      // Set the real platform keys to something else entirely, so this is a
      // genuine mismatch rather than "nothing is configured".
      for (const v of ENV) process.env[v] = "the-real-platform-key";
      const res = await call(path, method, {
        authorization: "Bearer not-the-key",
        "x-crm-token": "not-the-key",
        "x-otp-secret": "not-the-key",
      });
      expect(res.status).toBe(401);
    });
  }
});

describe("the platform's own key still works", () => {
  // The other direction. A wrapper that refused EVERYTHING would pass every
  // test above while taking the company's live integrations offline.
  it("reaches the handler on /api/crm/lead", async () => {
    process.env.CRM_API_KEY = "company-crm-key";
    const res = await call("../../app/api/crm/lead/route", "GET", {
      authorization: "Bearer company-crm-key",
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.stages)).toBe(true);
  });

  it("reaches the handler on /api/broadcast", async () => {
    process.env.BROADCAST_API_KEY = "company-broadcast-key";
    const mod = await import("../../app/api/broadcast/route");
    // Deliberately malformed body: proves we got PAST auth and into the
    // handler, without needing a database or Meta.
    const req = new Request("https://x.test/api/broadcast", {
      method: "POST",
      headers: { authorization: "Bearer company-broadcast-key" },
      body: "not json",
    });
    const res = await mod.POST(req);
    expect(res.status).toBe(400);
  });

  it("the OTP secret is not a skeleton key for the other families", async () => {
    // Each family keeps its own credential. One leaked OTP secret must not
    // become the ability to broadcast to every contact.
    process.env.OTP_API_SECRET = "otp-only";
    const res = await call("../../app/api/broadcast/route", "POST", {
      "x-otp-secret": "otp-only",
      authorization: "Bearer otp-only",
    });
    expect(res.status).toBe(401);
  });
});
