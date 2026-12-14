// GET /api/broadcast/status: where a broadcast sent through the API stands,
// per person, in plain words.
//
// Built for the fee sheet, which could only write "Sent to Mindbird" and so
// showed a run WhatsApp refused as sent (13 Dec 2026). The business is the
// KEY's, never the request's: a campaign id or series from another business
// simply is not there. Production runs with database enforcement off, so the
// tenant filter is applied by hand here rather than trusted to the client.
import { describe, it, expect, vi, beforeEach } from "vitest";

type Row = Record<string, unknown>;
const T = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  tenant: "t-own" as string | null,
}));

// A tiny in-memory PostgREST: eq / in / gte / order / limit / range really filter.
function builder(table: string) {
  const filters: ((r: Row) => boolean)[] = [];
  let lim = Infinity, from = 0, to = Infinity;
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => { filters.push(r => r[c] === v); return q; },
    in: (c: string, vs: unknown[]) => { filters.push(r => vs.includes(r[c])); return q; },
    gte: (c: string, v: string) => { filters.push(r => String(r[c]) >= v); return q; },
    is: (c: string, v: unknown) => { filters.push(r => (r[c] ?? null) === v); return q; },
    order: () => q,
    limit: (n: number) => { lim = n; return q; },
    range: (a: number, b: number) => { from = a; to = b; return q; },
    then: (res: (v: { data: Row[]; error: null }) => unknown) => {
      const rows = (T.tables[table] ?? []).filter(r => filters.every(f => f(r))).slice(from, Math.min(to + 1, from + lim));
      return Promise.resolve({ data: rows, error: null }).then(res);
    },
  };
  return q;
}
vi.mock("../supabase", () => ({ db: () => ({ from: (t: string) => builder(t) }) }));
vi.mock("../routescope", () => ({ keyScoped: (_s: string, fn: unknown) => fn }));
vi.mock("../apikeys", () => ({ resolveApiKey: async () => (T.tenant ? { tenantId: T.tenant, source: "key", scopes: ["broadcast"] } : null) }));

const NOW = Date.now();
const ago = (h: number) => new Date(NOW - h * 3600_000).toISOString();
const OWN_A = "11111111-1111-4111-8111-111111111111";
const OWN_OLD = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  T.tenant = "t-own";
  T.tables = {
    wa_campaigns: [
      { id: OWN_A, tenant_id: "t-own", name: "Run A", series: "fee-reminders", created_at: ago(2) },
      { id: OWN_OLD, tenant_id: "t-own", name: "Old run", series: "fee-reminders", created_at: ago(24 * 20) },
      { id: OTHER, tenant_id: "t-other", name: "Not yours", series: "fee-reminders", created_at: ago(1) },
    ],
    wa_send_log: [
      { campaign_id: OWN_A, tenant_id: "t-own", phone: "919000000001", recipient_name: "A", status: "read", error_detail: null, sent_at: ago(2), delivered_at: ago(2), read_at: ago(1), id: 1 },
      { campaign_id: OWN_A, tenant_id: "t-own", phone: "919000000002", recipient_name: "B", status: "failed", error_detail: "Authentication Error", sent_at: ago(2), delivered_at: null, read_at: null, id: 2 },
      { campaign_id: OTHER, tenant_id: "t-other", phone: "919000000009", recipient_name: "Z", status: "read", error_detail: null, sent_at: ago(1), delivered_at: ago(1), read_at: ago(1), id: 3 },
    ],
    wa_send_queue: [
      { campaign_id: OWN_A, tenant_id: "t-own", phone: "919000000003", recipient_name: "C", status: "pending", id: "q1" },
      { campaign_id: OWN_A, tenant_id: "t-own", phone: "919000000001", recipient_name: "A", status: "sent", id: "q2" },
    ],
  };
});

const get = async (qs: string) => {
  const { GET } = await import("../../app/api/broadcast/status/route");
  const res = await GET(new Request(`https://x.test/api/broadcast/status?${qs}`, { headers: { authorization: "Bearer k" } }));
  return { status: res.status, body: await res.json() };
};

describe("by series", () => {
  it("returns the business's own runs from the last N days, each person in words", async () => {
    const { status, body } = await get("series=fee-reminders&days=7");
    expect(status).toBe(200);
    expect(body.campaigns.map((c: { campaignId: string }) => c.campaignId)).toEqual([OWN_A]);   // not the 20-day-old run, not another business's
    const people = body.campaigns[0].recipients as { phone: string; status: string; meaning: string }[];
    const by = Object.fromEntries(people.map(p => [p.phone, p]));
    expect(by["919000000001"].status).toBe("Read");
    expect(by["919000000002"].status).toBe("Failed");
    expect(by["919000000002"].meaning).toMatch(/couldn't connect/i);
    expect(by["919000000003"].status).toBe("Waiting");   // still in the queue
    expect(people).toHaveLength(3);                       // the queue's finished row is not a second entry
  });
});

describe("by campaign id", () => {
  it("another business's campaign is simply not there", async () => {
    const { status, body } = await get(`campaignId=${OWN_A}&campaignId=${OTHER}`);
    expect(status).toBe(200);
    expect(body.campaigns.map((c: { campaignId: string }) => c.campaignId)).toEqual([OWN_A]);
    expect(JSON.stringify(body)).not.toContain("919000000009");
  });

  it("an old run asked for by id is still answered", async () => {
    const { body } = await get(`campaignId=${OWN_OLD}`);
    expect(body.campaigns).toHaveLength(1);
  });
});

describe("a retry counts toward the run it retried", () => {
  // "Retry failed" (and a resend of 14 Dec 2026) sends a NEW run named
  // "<run> · retry" in the same series. The fee sheet points at the original
  // run, so it must see the retry's result there, as History does.
  const RETRY = "44444444-4444-4444-8444-444444444444";
  const FOREIGN = "55555555-5555-4555-8555-555555555555";
  beforeEach(() => {
    T.tables.wa_campaigns.push(
      { id: RETRY, tenant_id: "t-own", name: "Run A · retry", series: "fee-reminders", created_at: ago(1) },
      { id: FOREIGN, tenant_id: "t-other", name: "Run A · retry", series: "fee-reminders", created_at: ago(1) },
    );
    T.tables.wa_send_log.push(
      { campaign_id: RETRY, tenant_id: "t-own", phone: "919000000002", recipient_name: "B", status: "delivered", error_detail: null, sent_at: ago(1), delivered_at: ago(1), read_at: null, id: 10 },
      { campaign_id: FOREIGN, tenant_id: "t-other", phone: "919000000077", recipient_name: "Q", status: "read", error_detail: null, sent_at: ago(1), delivered_at: ago(1), read_at: ago(1), id: 11 },
    );
  });
  it("the person who failed and was then delivered by the retry shows Delivered on the original", async () => {
    const { body } = await get(`campaignId=${OWN_A}`);
    const by = Object.fromEntries(body.campaigns[0].recipients.map((p: { phone: string; status: string }) => [p.phone, p.status]));
    expect(by["919000000002"]).toBe("Delivered");
    expect(by["919000000001"]).toBe("Read");
    expect(by["919000000077"]).toBeUndefined();   // another business's "retry" with the same name is not folded in
  });
});

describe("refuses what it cannot answer", () => {
  it("no key business: refused, nothing read", async () => {
    T.tenant = null;
    expect((await get(`campaignId=${OWN_A}`)).status).toBe(401);
  });
  it("neither a campaign nor a series", async () => {
    const { status, body } = await get("");
    expect(status).toBe(400);
    expect(body.error).toMatch(/campaignId or series/);
  });
  it("a campaign id that isn't an id", async () => {
    expect((await get("campaignId=abc")).status).toBe(400);
  });
  it("too many ids at once", async () => {
    const ids = Array.from({ length: 51 }, (_, i) => `campaignId=${OWN_A.slice(0, -2)}${String(i).padStart(2, "0")}`).join("&");
    expect((await get(ids)).status).toBe(400);
  });
  it("days outside 1 to 30", async () => {
    expect((await get("series=fee-reminders&days=0")).status).toBe(400);
    expect((await get("series=fee-reminders&days=31")).status).toBe(400);
  });
});
