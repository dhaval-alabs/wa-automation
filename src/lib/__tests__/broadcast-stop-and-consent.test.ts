// Stopping a broadcast (broadcaststop.ts) and recording opt-ins in bulk
// (grantConsentBulk), each confined to the caller's business.
import { describe, it, expect, vi, beforeEach } from "vitest";

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  campaign: null as Row | null,
  queue: [] as Row[],
  contacts: [] as Row[],
  log: [] as Row[],
  updates: [] as { table: string; patch: Row; filters: unknown[][] }[],
  counts: { sent: 0, failed: 0, delivered: 0, read: 0 },
}));

function builder(table: string) {
  const filters: unknown[][] = [];
  let patch: Row | null = null;
  const match = (r: Row) => filters.every(([m, c, v]) =>
    m === "eq" ? r[c as string] === v : m === "in" ? (v as unknown[]).includes(r[c as string]) : m === "is" ? r[c as string] === v : m === "neq" ? r[c as string] !== v : true);
  const rows = () => (table === "wa_send_queue" ? h.queue : table === "contacts" ? h.contacts : h.campaign ? [h.campaign] : []);
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "is", "neq", "order"]) q[m] = (...a: unknown[]) => { if (m !== "select" && m !== "order") filters.push([m, ...a]); return q; };
  q.update = (p: Row) => { patch = p; return q; };
  q.insert = async (r: Row[] | Row) => { h.log.push(...(Array.isArray(r) ? r : [r])); return { error: null }; };
  q.maybeSingle = async () => ({ data: rows().filter(match)[0] ?? null, error: null });
  q.then = (ok: (v: unknown) => unknown) => {
    const hit = rows().filter(match);
    if (patch) { h.updates.push({ table, patch, filters: [...filters] }); hit.forEach(r => Object.assign(r, patch)); }
    return Promise.resolve({ data: hit.map(r => ({ ...r })), error: null }).then(ok);
  };
  return q;
}
vi.mock("../supabase", () => ({ db: () => ({ from: (t: string) => builder(t) }), serviceDb: () => ({ from: (t: string) => builder(t) }) }));
vi.mock("../tenantfilter", () => ({ ownRows: (q: { eq: (c: string, v: string) => unknown }) => q.eq("tenant_id", "biz-1"), contextTenantId: () => "biz-1" }));
vi.mock("../store", () => ({ logCounts: async () => h.counts }));

const { stopBroadcast } = await import("../broadcaststop");
const { grantConsentBulk } = await import("../audience");

beforeEach(() => {
  h.campaign = null; h.queue = []; h.contacts = []; h.log = []; h.updates = []; h.counts = { sent: 0, failed: 0, delivered: 0, read: 0 };
});

describe("stopping a broadcast", () => {
  it("a scheduled one never starts, and says who stopped it", async () => {
    h.campaign = { id: "c1", tenant_id: "biz-1", status: "scheduled", scheduled_for: "2026-11-28T04:30:00Z" };
    const r = await stopBroadcast("c1", "Priya", new Date("2026-11-27T15:00:00Z"));
    expect(r).toMatchObject({ ok: true, status: "draft" });
    expect(h.campaign).toMatchObject({ status: "draft", scheduled_for: null });
    expect(String(h.campaign!.error_summary)).toMatch(/^Stopped by Priya on .* IST, before it started\.$/);
  });
  it("a sending one: everyone still waiting is cancelled, the sent stay sent", async () => {
    h.campaign = { id: "c1", tenant_id: "biz-1", status: "sending" };
    h.queue = [
      { id: "q1", campaign_id: "c1", tenant_id: "biz-1", status: "sent" },
      { id: "q2", campaign_id: "c1", tenant_id: "biz-1", status: "pending" },
      { id: "q3", campaign_id: "c1", tenant_id: "biz-1", status: "pending" },
    ];
    h.counts = { sent: 1, failed: 0, delivered: 1, read: 0 };
    const r = await stopBroadcast("c1", "Priya");
    expect(r).toMatchObject({ ok: true, cancelled: 2, status: "sent" });
    expect(h.queue.map(q => q.status)).toEqual(["sent", "cancelled", "cancelled"]);
    expect(String(h.campaign!.error_summary)).toMatch(/2 not sent\.$/);
  });
  it("another business's broadcast is not found; a finished one cannot be stopped", async () => {
    h.campaign = { id: "c1", tenant_id: "biz-2", status: "sending" };
    expect(await stopBroadcast("c1", "x")).toMatchObject({ ok: false, status: 404 });
    h.campaign = { id: "c1", tenant_id: "biz-1", status: "sent" };
    expect(await stopBroadcast("c1", "x")).toMatchObject({ ok: false, status: 409 });
  });
});

describe("recording opt-ins in bulk", () => {
  const people = () => [
    { id: "a", tenant_id: "biz-1", phone: "919000000001", status: "active", optin_at: null },
    { id: "b", tenant_id: "biz-1", phone: "919000000002", status: "active", optin_at: "2026-01-01T00:00:00Z", optin_source: "inbound_message" },
    { id: "c", tenant_id: "biz-1", phone: "919000000003", status: "optedout", optin_at: null },
    { id: "d", tenant_id: "biz-2", phone: "919000000001", status: "active", optin_at: null },   // same number, other business
  ];
  it("for a batch: only this business's people with no opt-in, never someone who opted out", async () => {
    h.contacts = people();
    const n = await grantConsentBulk(["919000000001", "919000000002", "919000000003"], { source: "batch_declaration", method: "Signed up on the website", actor: "Priya", onlyMissing: true });
    expect(n).toBe(1);
    expect(h.contacts.find(c => c.id === "a")).toMatchObject({ optin_source: "batch_declaration" });
    expect(h.contacts.find(c => c.id === "b")).toMatchObject({ optin_source: "inbound_message" });   // own record kept
    expect(h.contacts.find(c => c.id === "c")!.optin_at).toBeNull();
    expect(h.contacts.find(c => c.id === "d")!.optin_at).toBeNull();                               // other business untouched
    expect(h.log).toEqual([expect.objectContaining({ tenant_id: "biz-1", contact_id: "a", event: "granted", source: "batch_declaration", actor: "Priya" })]);
  });
  it("an import still records over an older opt-in, but only within the business", async () => {
    h.contacts = people();
    const n = await grantConsentBulk(["919000000001", "919000000002"], { source: "import", method: "form" });
    expect(n).toBe(2);
    expect(h.contacts.find(c => c.id === "d")!.optin_at).toBeNull();
  });
});
