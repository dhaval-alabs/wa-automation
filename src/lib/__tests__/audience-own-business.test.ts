// A company broadcast "to all" / to a tag / to a dynamic batch used to read
// contacts with no business filter. The company's client is not confined to its
// own rows, so it would have reached every business's matching contacts.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ calls: [] as { table: string; filters: unknown[][] }[] }));
vi.mock("../supabase", () => ({
  db: () => ({ from: (table: string) => {
    const call = { table, filters: [] as unknown[][] };
    h.calls.push(call);
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "contains", "order", "in", "is", "not", "or", "ilike", "neq"]) q[m] = (...a: unknown[]) => { call.filters.push([m, ...a]); return q; };
    q.range = async () => ({ data: [], error: null });
    q.maybeSingle = async () => ({ data: null, error: null });
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
    return q;
  } }),
  serviceDb: () => ({}),
}));
vi.mock("../tenantfilter", () => ({
  ownRows: (q: { eq: (c: string, v: string) => unknown }) => q.eq("tenant_id", "biz-1"),
  contextTenantId: () => "biz-1",
}));

beforeEach(() => { h.calls = []; });

describe("audiences are the caller's own contacts", () => {
  it.each(["all", "tag", "attribute"] as const)("mode %s filters contacts by business", async (mode) => {
    const { recipientsForAudience } = await import("../store");
    await recipientsForAudience({ mode, tag: "masterclass", key: "k", value: "v" });
    const contacts = h.calls.filter(c => c.table === "contacts");
    expect(contacts.length).toBeGreaterThan(0);
    for (const c of contacts) expect(c.filters).toContainEqual(["eq", "tenant_id", "biz-1"]);
  });
  it("a batch is looked up within the caller's business", async () => {
    const { getBatch } = await import("../audience");
    await getBatch("some-batch");
    expect(h.calls.find(c => c.table === "wa_batches")!.filters).toContainEqual(["eq", "tenant_id", "biz-1"]);
  });
});
