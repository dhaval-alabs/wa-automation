// Creating a template with a "Personal chat" button.
//
// The builder sends the button as a link whose address is the typed message
// behind a "personal-chat:" prefix. The server turns it into a tracked link
// ({SITE}/r/{{1}}) whether or not click tracking is on, and keeps the message in
// wa_template_meta. It refuses the button while no sales team member's line is
// linked, because every tap would then land on the website.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  posted: [] as Record<string, unknown>[],
  meta: [] as { name: string; meta: { clickTracking: boolean; trackedUrls: { index: number; url: string }[] } }[],
  lines: [] as { channelId: string; team: string | null; email: string; number: string; name: string }[],
}));

vi.mock("../extfetch", () => ({
  TIMEOUT: 10_000,
  extFetch: async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === "POST") {
      h.posted.push(JSON.parse(init.body ?? "{}"));
      return { ok: true, status: 200, json: async () => ({ id: "999", status: "PENDING" }) };
    }
    return { ok: true, status: 200, json: async () => ({ data: [] }) };
  },
}));
vi.mock("../store", () => ({ insertLog: async () => {}, optoutSet: async () => new Set(), getSetting: async () => null, setSetting: async () => {} }));
vi.mock("../audience", () => ({ consentMissing: async () => new Set() }));
vi.mock("../supabase", () => ({ db: () => ({}) }));
vi.mock("../links", () => ({
  getTrackedUrls: async () => [], mintLinks: async () => [],
  setTemplateMeta: async (name: string, meta: never) => { h.meta.push({ name, meta }); },
  siteUrl: () => "https://x.example", trackingOrigin: () => "https://x.example",
}));
vi.mock("../leadsquared", () => ({ enqueueCrmSyncBatch: async () => {} }));
vi.mock("../sendgate", () => ({ sendBlockedReason: async () => null }));
vi.mock("../channels", () => ({ credsFor: async () => ({ token: "t", wabaId: "WABA1", phoneId: "p" }) }));
vi.mock("../templateguard", () => ({ adoptTemplates: async () => {} }));
vi.mock("../auth", () => ({ currentUser: async () => ({ email: "a@x.com", role: "admin" }), requireRoleAdmin: async () => true }));
vi.mock("../team", () => ({ logActivity: () => {} }));
vi.mock("../routescope", () => ({ scoped: <T,>(handler: T) => handler }));
vi.mock("../personallines", () => ({ loadPersonalLines: async () => h.lines }));

const { POST } = await import("../../app/api/admin/templates/route");
const { personalTarget } = await import("../personalchat");

const create = (buttons: unknown[], extra: Record<string, unknown> = {}) =>
  POST(new Request("https://x.example/api/admin/templates", {
    method: "POST", headers: { host: "x.example" },
    body: JSON.stringify({ name: "Talk_To_Us", language: "en", category: "UTILITY", bodyText: "Hi {{1}}", exampleValues: ["Asha"], buttons, ...extra }),
  }));

const metaButtons = () => ((h.posted[0]?.components as { type: string; buttons?: Record<string, unknown>[] }[] | undefined) ?? []).find(c => c.type === "BUTTONS")?.buttons;

beforeEach(() => {
  h.posted = []; h.meta = [];
  h.lines = [{ channelId: "ch-1", team: "sales", email: "asha@x.com", number: "919800000001", name: "Asha" }];
});

describe("a Personal chat button on a new template", () => {
  it("becomes a tracked link even with click tracking off, and keeps the message", async () => {
    const target = personalTarget("Hi, I'm {name}");
    const res = await create([
      { type: "QUICK_REPLY", text: "Not now" },
      { type: "URL", text: "Talk to us", url: target },
      { type: "URL", text: "Website", url: "https://customer.example" },
    ]);
    expect(res.status).toBe(200);
    const btns = metaButtons()!;
    expect(btns[1]).toMatchObject({ type: "URL", text: "Talk to us", url: "https://x.example/r/{{1}}", example: ["https://x.example/r/sample01"] });
    // an ordinary link is left alone while click tracking is off
    expect(btns[2]).toMatchObject({ type: "URL", url: "https://customer.example" });
    expect(h.meta).toEqual([{ name: "talk_to_us", meta: { clickTracking: true, trackedUrls: [{ index: 1, url: target }] } }]);
  });

  it("with click tracking on, both kinds are tracked", async () => {
    const target = personalTarget("Hi");
    await create([{ type: "URL", text: "Talk to us", url: target }, { type: "URL", text: "Website", url: "https://customer.example" }], { clickTracking: true });
    expect(h.meta[0].meta.trackedUrls).toEqual([{ index: 0, url: target }, { index: 1, url: "https://customer.example" }]);
  });

  it("is refused while no sales team member's line is linked", async () => {
    h.lines = [{ channelId: "ch-9", team: "ops", email: "ops@x.com", number: "919800000009", name: "Ops" }];
    const res = await create([{ type: "URL", text: "Talk to us", url: personalTarget("Hi") }]);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Settings → Numbers/);
    expect(h.posted).toEqual([]);
    expect(h.meta).toEqual([]);
  });

  it("refuses a message too long to type for someone", async () => {
    const res = await create([{ type: "URL", text: "Talk to us", url: personalTarget("x".repeat(501)) }]);
    expect(res.status).toBe(400);
    expect(h.posted).toEqual([]);
  });

  it("a template without one doesn't look at the lines at all", async () => {
    h.lines = [];
    const res = await create([{ type: "URL", text: "Website", url: "https://customer.example" }]);
    expect(res.status).toBe(200);
    expect(h.meta).toEqual([]);
  });
});

describe("editing a template", () => {
  it("can't add a Personal chat button, and says how to get one", async () => {
    const { PATCH } = await import("../../app/api/admin/templates/route");
    const res = await PATCH(new Request("https://x.example/api/admin/templates", {
      method: "PATCH",
      body: JSON.stringify({ id: "123", bodyText: "Hi {{1}}", buttons: [{ type: "URL", text: "Talk to us", url: personalTarget("Hi") }] }),
    }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/new template/);
    expect(h.posted).toEqual([]);
  });
});
