// Deleting a number lets go of its WhatsApp account at Meta, and a number that
// is not connected can be reconnected onto the SAME entry (15 Dec 2026).
//
// Pooja's and Devaki's WhatsApp accounts piled up in the business portfolio:
// Delete only removed Mindbird's row, so Meta kept the account AND kept sending
// its messages to Mindbird, and the only way back for a dropped number was
// "Connect existing app number", which made a second entry and split the chats.
//
// Meta has no API that deletes a WhatsApp account, and Embedded Signup ignores
// a WhatsApp account id passed in advance (pre-filled data docs), so what
// Mindbird can do is: unsubscribe itself from the account, never while another
// number still uses it, and say which account to delete in Meta.
//
// What this pins:
//   • disconnectWaba: unsubscribes with the number's own key; never when the
//     account is shared; says in plain words what happened and which account
//     (name + ID) to delete in Meta;
//   • DELETE /api/admin/channels: checks "is this account used elsewhere?"
//     BEFORE deleting, and if it can't tell, deletes nothing (fail closed);
//   • reconnect (POST /api/admin/onboarding/whatsapp with reconnectId): only
//     this business's own number, never onto a phone another entry has, never
//     a different phone when the old one can still be read, keeps the entry's
//     settings, skips the plan limit, and lets go of the OLD account when Meta
//     hands back a different one;
//   • the Numbers screen offers Reconnect in the drawer of a number that is not
//     connected, and shows what happened at Meta after a delete.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

const H = vi.hoisted(() => ({
  role: "admin" as string | null,
  channels: {} as Record<string, Record<string, unknown>>,
  stillUsed: false as boolean | "throw",
  deleted: [] as string[],
  saved: [] as Record<string, unknown>[],
  claimPrior: null as Record<string, unknown> | null,
  oldDisplay: null as string | null,
  newDisplay: "+91 92173 99714" as string | null,
  exchanged: 0,
  subscribed: [] as string[],
  registered: [] as string[],
  gateCalls: 0,
  activity: [] as string[],
  fetches: [] as { url: string; method: string; auth: string | null }[],
  forgot: [] as string[],
  meta: {} as Record<string, { status: number; body: unknown }>,
}));

vi.mock("@/lib/auth", () => ({
  currentUser: async () => (H.role ? { email: "a@b.test", name: "A", role: H.role } : null),
  requireRoleAdmin: async () => H.role === "admin",
}));
vi.mock("@/lib/routescope", () => ({ scoped: <T,>(h: T) => h }));
vi.mock("@/lib/team", () => ({ logActivity: (_u: unknown, action: string, detail: string) => { H.activity.push(`${action}: ${detail}`); } }));
vi.mock("@/lib/featuregate", () => ({
  countGate: async () => { H.gateCalls++; return null; },
  tenantRowCount: async () => 0,
}));
vi.mock("@/lib/channels", () => ({
  getChannel: async (id: string) => (H.channels[id] as unknown) ?? null,
  deleteChannel: async (id: string) => { H.deleted.push(id); },
  wabaStillUsed: async () => { if (H.stillUsed === "throw") throw new Error("db down"); return H.stillUsed; },
  claimForConnect: async () => ({ ok: true, prior: H.claimPrior }),
  saveChannel: async (input: Record<string, unknown>) => { H.saved.push(input); return { id: input.id ?? "new", coex: input.coex ?? false, mode: "manual", ...input }; },
  displayNumberFor: async () => H.oldDisplay,
  verifyWhatsappPhoneId: async () => (H.newDisplay ? { ok: true, displayPhone: H.newDisplay } : { ok: false }),
  listChannels: async () => [],
  saveInstagramChannel: async () => ({}),
}));
vi.mock("@/lib/numberstatus", () => ({ forgetNumberStatus: (id: string) => { H.forgot.push(id); } }));
vi.mock("@/lib/embeddedsignup", () => ({
  exchangeSignupCode: async () => { H.exchanged++; return { ok: true, token: "EAA-NEW" }; },
  subscribeWaba: async (waba: string) => { H.subscribed.push(waba); return { ok: true }; },
  registerPhone: async (phone: string) => { H.registered.push(phone); return { ok: true }; },
}));

function fakeFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = String(input);
  const method = (init?.method ?? "GET").toUpperCase();
  const headers = new Headers(init?.headers);
  H.fetches.push({ url, method, auth: headers.get("authorization") });
  const key = `${method} ${url.replace(/^https:\/\/graph\.facebook\.com\/v[\d.]+\//, "").split("?")[0]}`;
  const hit = H.meta[key] ?? { status: 404, body: { error: { code: 100, message: "Unsupported get request. Object does not exist" } } };
  return Promise.resolve(new Response(JSON.stringify(hit.body), { status: hit.status, headers: { "Content-Type": "application/json" } }));
}

const WA = (over: Record<string, unknown> = {}) => ({
  id: "ch-pooja", kind: "whatsapp", name: "Pooja R", phoneId: "1388712034329741", wabaId: "1788736698876279",
  token: "EAA-OLD", appId: "app-1", agentId: "agent-1", isDefault: false, active: true, coex: true, mode: "manual", team: "ops", ...over,
});

beforeEach(() => {
  H.role = "admin"; H.channels = { "ch-pooja": WA() }; H.stillUsed = false; H.deleted = []; H.saved = [];
  H.claimPrior = null; H.oldDisplay = null; H.newDisplay = "+91 92173 99714"; H.exchanged = 0; H.subscribed = [];
  H.registered = []; H.gateCalls = 0; H.activity = []; H.fetches = []; H.forgot = [];
  H.meta = {
    "GET 1788736698876279": { status: 200, body: { id: "1788736698876279", name: "AnalytixLabs - AnalytixLabs LLP" } },
    "DELETE 1788736698876279/subscribed_apps": { status: 200, body: { success: true } },
  };
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
});
afterEach(() => { vi.unstubAllGlobals(); });

const metaDeletes = () => H.fetches.filter(f => f.method === "DELETE");

// ── 1. Letting go of a WhatsApp account ─────────────────────────────────────
describe("disconnectWaba", () => {
  it("unsubscribes with the number's own key and names the account to delete in Meta", async () => {
    const { disconnectWaba } = await import("../wabarelease");
    const r = await disconnectWaba("1788736698876279", "EAA-OLD", { shared: false });
    expect(r).toMatchObject({ id: "1788736698876279", name: "AnalytixLabs - AnalytixLabs LLP", disconnected: true });
    expect(metaDeletes()).toEqual([expect.objectContaining({ url: expect.stringContaining("/1788736698876279/subscribed_apps"), auth: "Bearer EAA-OLD" })]);
    expect(r.note).toContain("1788736698876279");
    expect(r.note).toContain("AnalytixLabs - AnalytixLabs LLP");
    expect(r.note).toMatch(/no longer sends its messages to Mindbird/);
    expect(r.note).toMatch(/Settings → Accounts → WhatsApp accounts/);
    expect(r.note).not.toMatch(/EAA-/);
  });

  it("never unsubscribes an account another number still uses", async () => {
    const { disconnectWaba } = await import("../wabarelease");
    const r = await disconnectWaba("1788736698876279", "EAA-OLD", { shared: true });
    expect(r).toMatchObject({ disconnected: false, reason: "shared" });
    expect(metaDeletes()).toEqual([]);
    expect(r.note).toMatch(/another number in Mindbird uses it/);
    expect(r.note).toMatch(/Nothing was changed at Meta/);
  });

  it("an account Meta no longer lets Mindbird reach: nothing to disconnect, said plainly", async () => {
    const { disconnectWaba } = await import("../wabarelease");
    const r = await disconnectWaba("2731161667234834", "EAA-OLD", { shared: false });
    expect(r).toMatchObject({ id: "2731161667234834", name: null, disconnected: false, reason: "no_access" });
    expect(r.note).toContain("2731161667234834");
    expect(r.note).toMatch(/nothing to disconnect/);
  });

  it("Meta refusing for another reason is reported, with Meta's reason", async () => {
    H.meta["DELETE 1788736698876279/subscribed_apps"] = { status: 400, body: { error: { code: 2, message: "Service temporarily unavailable" } } };
    const { disconnectWaba } = await import("../wabarelease");
    const r = await disconnectWaba("1788736698876279", "EAA-OLD", { shared: false });
    expect(r).toMatchObject({ disconnected: false, reason: "meta_refused" });
    expect(r.note).toMatch(/Service temporarily unavailable/);
  });

  it("no readable key: asks Meta nothing", async () => {
    const { disconnectWaba } = await import("../wabarelease");
    const r = await disconnectWaba("1788736698876279", "", { shared: false });
    expect(r).toMatchObject({ disconnected: false, reason: "no_key" });
    expect(H.fetches).toEqual([]);
  });
});

// ── 2. Delete ───────────────────────────────────────────────────────────────
const del = async (id: string) => {
  const { DELETE } = await import("../../app/api/admin/channels/route");
  return DELETE(new Request("https://x/api/admin/channels", { method: "DELETE", body: JSON.stringify({ id }) }));
};

describe("DELETE /api/admin/channels lets go of the number's WhatsApp account", () => {
  it("deletes the number, then disconnects Mindbird from its account and says which account to delete", async () => {
    const res = await del("ch-pooja");
    const d = await res.json();
    expect(res.status).toBe(200);
    expect(H.deleted).toEqual(["ch-pooja"]);
    expect(metaDeletes()).toHaveLength(1);
    expect(d.whatsappAccount).toMatchObject({ id: "1788736698876279", disconnected: true });
    expect(d.whatsappAccount.note).toMatch(/Settings → Accounts → WhatsApp accounts/);
    expect(JSON.stringify(d)).not.toMatch(/EAA-/);
  });

  it("can't tell whether another number uses the account: deletes nothing and asks Meta nothing", async () => {
    H.stillUsed = "throw";
    const res = await del("ch-pooja");
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/nothing was removed/);
    expect(H.deleted).toEqual([]);
    expect(H.fetches).toEqual([]);
  });

  it("an account another number still uses stays connected", async () => {
    H.stillUsed = true;
    const d = await (await del("ch-pooja")).json();
    expect(H.deleted).toEqual(["ch-pooja"]);
    expect(metaDeletes()).toEqual([]);
    expect(d.whatsappAccount).toMatchObject({ disconnected: false, reason: "shared" });
  });

  it("refuses anyone but an admin, and another business's number is not found, before Meta is asked anything", async () => {
    H.role = "member";
    expect((await del("ch-pooja")).status).toBe(403);
    H.role = "admin";
    expect((await del("ch-someone-else")).status).toBe(404);
    expect(H.deleted).toEqual([]);
    expect(H.fetches).toEqual([]);
  });

  it("an Instagram or Facebook channel is just removed; there is no WhatsApp account to let go", async () => {
    H.channels["ch-ig"] = { id: "ch-ig", kind: "instagram", name: "IG", phoneId: "", wabaId: "", token: "EAA-IG" };
    const d = await (await del("ch-ig")).json();
    expect(H.deleted).toEqual(["ch-ig"]);
    expect(H.fetches).toEqual([]);
    expect(d.whatsappAccount).toBeUndefined();
  });
});

// ── 3. Reconnect ────────────────────────────────────────────────────────────
const reconnect = async (body: Record<string, unknown>) => {
  const { POST } = await import("../../app/api/admin/onboarding/whatsapp/route");
  return POST(new Request("https://x/api/admin/onboarding/whatsapp", { method: "POST", body: JSON.stringify({ code: "c", coex: true, ...body }) }));
};

describe("Reconnect puts the number back on the SAME entry", () => {
  it("same phone, same WhatsApp account: updates this entry in place, keeps its settings, skips the plan limit", async () => {
    H.oldDisplay = "+91 92173 99714";
    const res = await reconnect({ reconnectId: "ch-pooja", wabaId: "1788736698876279", phoneNumberId: "1388712034329741" });
    const d = await res.json();
    expect(res.status).toBe(200);
    expect(H.saved).toHaveLength(1);
    expect(H.saved[0]).toMatchObject({
      id: "ch-pooja", name: "Pooja R", phoneId: "1388712034329741", wabaId: "1788736698876279", token: "EAA-NEW",
      agentId: "agent-1", isDefault: false, active: true, appId: "app-1", coex: true,
    });
    expect(H.gateCalls).toBe(0);
    expect(H.subscribed).toEqual(["1788736698876279"]);
    expect(metaDeletes()).toEqual([]);
    expect(d.reconnect).toMatchObject({ sameAccount: true });
    expect(d.reconnect.note).toMatch(/same WhatsApp account/);
    expect(H.activity.some(a => a.startsWith("channel.reconnect"))).toBe(true);
    // The Numbers list must not keep showing "Not connected" for 5 minutes.
    expect(H.forgot).toContain("1388712034329741");
  });

  it("Meta hands back a different WhatsApp account: keeps the entry, lets go of the OLD account with the OLD key, and names it", async () => {
    H.meta["GET 2731161667234834"] = { status: 200, body: { id: "2731161667234834", name: "Old Pooja account" } };
    H.meta["DELETE 2731161667234834/subscribed_apps"] = { status: 200, body: { success: true } };
    H.channels["ch-pooja"] = WA({ wabaId: "2731161667234834" });
    const d = await (await reconnect({ reconnectId: "ch-pooja", wabaId: "1788736698876279", phoneNumberId: "1388712034329741" })).json();
    expect(H.saved[0]).toMatchObject({ id: "ch-pooja", wabaId: "1788736698876279" });
    expect(metaDeletes()).toEqual([expect.objectContaining({ url: expect.stringContaining("/2731161667234834/subscribed_apps"), auth: "Bearer EAA-OLD" })]);
    expect(d.reconnect.sameAccount).toBe(false);
    expect(d.reconnect.oldAccount).toMatchObject({ id: "2731161667234834", disconnected: true });
    expect(d.reconnect.note).toContain("2731161667234834");
  });

  it("the old account is still used by another number: it stays connected", async () => {
    H.channels["ch-pooja"] = WA({ wabaId: "2731161667234834" });
    H.stillUsed = true;
    const d = await (await reconnect({ reconnectId: "ch-pooja", wabaId: "1788736698876279", phoneNumberId: "1388712034329741" })).json();
    expect(metaDeletes()).toEqual([]);
    expect(d.reconnect.oldAccount).toMatchObject({ disconnected: false, reason: "shared" });
  });

  it("can't tell whether the old account is used elsewhere: the number is reconnected, the old account is left alone", async () => {
    H.channels["ch-pooja"] = WA({ wabaId: "2731161667234834" });
    H.stillUsed = "throw";
    const res = await reconnect({ reconnectId: "ch-pooja", wabaId: "1788736698876279", phoneNumberId: "1388712034329741" });
    const d = await res.json();
    expect(res.status).toBe(200);
    expect(metaDeletes()).toEqual([]);
    expect(d.reconnect.oldAccount).toMatchObject({ disconnected: false, reason: "check_failed" });
  });

  it("a different phone than this entry's: refused, nothing subscribed or saved", async () => {
    H.oldDisplay = "+91 92173 99714";
    H.newDisplay = "+91 98100 11111";
    const res = await reconnect({ reconnectId: "ch-pooja", wabaId: "999", phoneNumberId: "555" });
    const d = await res.json();
    expect(res.status).toBe(409);
    expect(d.error).toMatch(/…1111/);
    expect(d.error).toMatch(/…9714/);
    expect(d.error).toMatch(/Nothing was changed/);
    expect(H.subscribed).toEqual([]);
    expect(H.saved).toEqual([]);
  });

  it("the old number can no longer be read from Meta: reconnects, and says which phone is now on the entry", async () => {
    H.oldDisplay = null;
    const d = await (await reconnect({ reconnectId: "ch-pooja", wabaId: "1788736698876279", phoneNumberId: "1388712034329741" })).json();
    expect(H.saved).toHaveLength(1);
    expect(d.reconnect.phone).toBe("+91 92173 99714");
    expect(d.reconnect.note).toMatch(/\+91 92173 99714/);
  });

  it("a phone that is already on another entry here: refused before the one-time code is spent", async () => {
    H.claimPrior = { id: "ch-other", name: "Someone else", phoneId: "555" };
    const res = await reconnect({ reconnectId: "ch-pooja", wabaId: "999", phoneNumberId: "555" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/Someone else/);
    expect(H.exchanged).toBe(0);
    expect(H.saved).toEqual([]);
  });

  it("only this business's own WhatsApp number, and only for admins, before the code is spent", async () => {
    expect((await reconnect({ reconnectId: "ch-someone-else", wabaId: "1", phoneNumberId: "2" })).status).toBe(404);
    H.channels["ch-ig"] = { id: "ch-ig", kind: "instagram", name: "IG", phoneId: "", wabaId: "", token: "EAA-IG" };
    expect((await reconnect({ reconnectId: "ch-ig", wabaId: "1", phoneNumberId: "2" })).status).toBe(404);
    H.role = "member";
    expect((await reconnect({ reconnectId: "ch-pooja", wabaId: "1", phoneNumberId: "2" })).status).toBe(403);
    expect(H.exchanged).toBe(0);
    expect(H.saved).toEqual([]);
  });
});

// ── 4. The Numbers screen ───────────────────────────────────────────────────
describe("the Numbers screen", () => {
  const page = read("src/app/admin/page.tsx");
  it("offers Reconnect inside the drawer of a number that is not connected, and posts which entry it is for", () => {
    expect(page).toMatch(/numStatus\[form\.id\]\?\.state === "not_connected"[\s\S]{0,1600}Reconnect this number/);
    expect(page).toMatch(/reconnectId/);
  });
  it("shows what happened at Meta after a delete, and keeps it on screen until dismissed", () => {
    expect(page).toMatch(/whatsappAccount/);
    expect(page).toMatch(/setMetaNote/);
  });
});
