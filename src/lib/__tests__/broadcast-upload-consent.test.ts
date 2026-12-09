// 9 Dec 2026: a CSV uploaded on the Broadcast screen reached 103 of 4,942 —
// nobody had an opt-in on record, the screen never said so, and only Contacts →
// Import could record one. The upload now warns, and an admin can record the
// opt-in on the spot, with how it was given.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({
  upserts: [] as { phone: string; name?: string }[][],
  granted: [] as { phones: string[]; p: Record<string, unknown> }[],
  stored: [] as { id: string; phone: string }[],
  admin: true,
  signedIn: true,
}));

vi.mock("../store", () => ({
  upsertContacts: async (rows: { phone: string; name?: string }[]) => { h.upserts.push(rows); return { inserted: rows.length, updated: 0, skipped: 0, insertedPhones: [] }; },
}));
vi.mock("../audience", () => ({
  grantConsentBulk: async (phones: string[], p: Record<string, unknown>) => { h.granted.push({ phones, p }); return phones.length; },
  consentMissing: async (phones: string[]) => new Set(phones.slice(1).map(p => p.replace(/\D/g, "").slice(-10))),
}));
vi.mock("../supabase", () => {
  const q: Record<string, unknown> = {};
  let ors: string[] = [];
  q.from = () => q; q.select = () => q;
  q.or = (expr: string) => { ors = expr.split(",").map(t => t.replace("phone.like.*", "")); return q; };
  q.then = (r: (v: unknown) => void) => r({ data: h.stored.filter(s => ors.some(k => s.phone.endsWith(k))), error: null });
  return { db: () => q, serviceDb: () => q };
});
vi.mock("@/lib/auth", () => ({
  requireAdmin: async () => h.signedIn,
  requireRoleAdmin: async () => h.admin,
  currentUser: async () => ({ email: "a@x.com", name: "Asha", role: h.admin ? "admin" : "member", tenantId: "t" }),
}));
vi.mock("@/lib/routescope", () => ({ scoped: <T,>(f: T) => f }));
vi.mock("@/lib/team", () => ({ logActivity: () => {} }));

beforeEach(() => { h.upserts = []; h.granted = []; h.stored = []; h.admin = true; h.signedIn = true; });

describe("recordUploadConsent", () => {
  it("saves the people as contacts in chunks small enough to de-duplicate, then records opt-in for the STORED numbers", async () => {
    const { recordUploadConsent } = await import("../uploadconsent");
    const recipients = Array.from({ length: 650 }, (_, i) => ({ phone: `98${String(i).padStart(8, "0")}`, name: `P${i}` }));
    // Stored with the country code, as the import keeps the longest variant.
    h.stored = recipients.map((r, i) => ({ id: `c${i}`, phone: `91${r.phone}` }));
    const out = await recordUploadConsent(recipients, { reason: "Ticked WhatsApp consent on the enquiry form", evidence: "", actor: "Asha" });
    expect(h.upserts.every(c => c.length <= 300)).toBe(true);
    expect(h.upserts.flat()).toHaveLength(650);
    expect(h.granted).toHaveLength(1);
    expect(h.granted[0].phones).toHaveLength(650);
    expect(h.granted[0].phones.every(p => p.startsWith("91"))).toBe(true);
    expect(h.granted[0].p).toMatchObject({ source: "broadcast_upload", method: "Ticked WhatsApp consent on the enquiry form", onlyMissing: true, actor: "Asha" });
    expect(out).toEqual({ people: 650, recorded: 650 });
  });
});

describe("POST /api/admin/broadcast/optin", () => {
  const call = async (body: unknown) => {
    const { POST } = await import("../../app/api/admin/broadcast/optin/route");
    const res = await POST(new Request("https://x.test/api/admin/broadcast/optin", { method: "POST", body: JSON.stringify(body) }));
    return { status: res.status, json: await res.json() as Record<string, unknown> };
  };

  it("check: says how many have no opt-in, for any signed-in sender", async () => {
    h.admin = false;
    const r = await call({ action: "check", phones: ["919800000001", "919800000002", "919800000003"] });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ total: 3, noConsent: 2 });
  });

  it("record: only an admin can record opt-ins", async () => {
    h.admin = false;
    const r = await call({ action: "record", recipients: [{ phone: "919800000001" }], reason: "Ticked consent on the form" });
    expect(r.status).toBe(403);
    expect(h.granted).toHaveLength(0);
  });

  it("record: needs a real reason (at least 10 characters)", async () => {
    const r = await call({ action: "record", recipients: [{ phone: "919800000001" }], reason: "yes" });
    expect(r.status).toBe(400);
    expect(h.granted).toHaveLength(0);
  });

  it("record: refuses an empty or oversized list", async () => {
    expect((await call({ action: "record", recipients: [], reason: "Ticked consent on the form" })).status).toBe(400);
    const big = Array.from({ length: 20001 }, (_, i) => ({ phone: `9198${String(i).padStart(8, "0")}` }));
    expect((await call({ action: "record", recipients: big, reason: "Ticked consent on the form" })).status).toBe(400);
  });

  it("record: an admin with a reason records it", async () => {
    h.stored = [{ id: "c1", phone: "919800000001" }];
    const r = await call({ action: "record", recipients: [{ phone: "919800000001", name: "Asha" }], reason: "Ticked consent on the form" });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ success: true, recorded: 1 });
  });

  it("refuses someone not signed in", async () => {
    h.signedIn = false;
    expect((await call({ action: "check", phones: ["919800000001"] })).status).toBe(401);
  });
});

describe("the Broadcast screen", () => {
  const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
  it("checks an uploaded list's opt-ins and warns before sending", () => {
    expect(page).toMatch(/fetch\("\/api\/admin\/broadcast\/optin"[\s\S]{0,300}action: "check"/);
    expect(page).toMatch(/These people agreed to get promotional messages from us/);
  });
  it("records the opt-in before the broadcast goes, and stops if that fails", () => {
    expect(page).toMatch(/action: "record"/);
    expect(page).toMatch(/uploadConsentOn && audMode === "recipients"/);
  });
});
