// Deleting campaigns from History.
//
// History had no delete, so test sends sat between the real broadcasts. A
// delete hides the campaign (deleted_at, 0114) and keeps its send log, which
// is the record of what was sent. Only an admin may do it, and never to a
// campaign that still has recipients waiting in the queue.
import { describe, it, expect, vi, beforeEach } from "vitest";

type Row = { id: string; name: string | null; template_name: string; status: string; auto_send_enabled: boolean; deleted_at: string | null };

const h = vi.hoisted(() => ({
  rows: [] as Row[],
  hasDeletedAt: true,
  afterRead: null as null | ((rows: Row[]) => void),
  role: "admin" as "admin" | "member",
  logged: [] as string[],
}));

// Just enough of the Supabase builder for deleteCampaigns: the column probe,
// the read, and the guarded UPDATE with its filters applied for real.
vi.mock("../supabase", () => {
  const builder = () => {
    const st = { op: "select" as "select" | "update", cols: "", patch: {} as Partial<Row>, filters: [] as ((r: Row) => boolean)[], probe: false };
    const b = {
      select(cols?: string) { if (st.op === "select") st.cols = cols ?? "*"; return b; },
      update(patch: Partial<Row>) { st.op = "update"; st.patch = patch; return b; },
      limit(n: number) { if (n === 0) st.probe = true; return b; },
      in(col: keyof Row, vals: string[]) { st.filters.push(r => vals.includes(String(r[col]))); return b; },
      is(col: keyof Row, v: null) { st.filters.push(r => r[col] === v); return b; },
      eq(col: keyof Row, v: unknown) { st.filters.push(r => r[col] === v); return b; },
      not(col: keyof Row, _op: "in", list: string) { const vals = list.replace(/[()]/g, "").split(","); st.filters.push(r => !vals.includes(String(r[col]))); return b; },
      then(resolve: (v: unknown) => void) {
        if (st.probe) return resolve(st.cols === "deleted_at" && !h.hasDeletedAt ? { error: { message: "column wa_campaigns.deleted_at does not exist" } } : { error: null, data: [] });
        const hit = h.rows.filter(r => st.filters.every(f => f(r)));
        if (st.op === "select") { const data = hit.map(r => ({ ...r })); h.afterRead?.(h.rows); return resolve({ data, error: null }); }
        for (const r of hit) Object.assign(r, st.patch);
        return resolve({ data: hit.map(r => ({ id: r.id })), error: null });
      },
    };
    return b;
  };
  return { db: () => ({ from: () => builder() }), serviceDb: () => ({ from: () => builder() }) };
});
vi.mock("../auth", () => ({
  currentUser: async () => ({ email: "admin@x.com", name: "Admin", role: h.role }),
  requireRoleAdmin: async () => h.role === "admin",
}));
vi.mock("../routescope", () => ({ scoped: (handler: (req: Request) => Promise<Response>) => handler }));
vi.mock("../team", () => ({ logActivity: (_a: unknown, action: string, detail: string) => { h.logged.push(`${action}: ${detail}`); } }));

const { deleteCampaigns } = await import("../store");
const { DELETE } = await import("../../app/api/admin/campaigns/route");

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const row = (n: number, over: Partial<Row> = {}): Row => ({
  id: id(n), name: null, template_name: `test_${n}`, status: "sent", auto_send_enabled: false, deleted_at: null, ...over,
});

beforeEach(() => {
  h.rows = [row(1), row(2), row(3, { status: "sending" }), row(4, { status: "scheduled" }), row(5, { auto_send_enabled: true }), row(6, { status: "failed" })];
  h.hasDeletedAt = true; h.afterRead = null; h.role = "admin"; h.logged = [];
});

describe("deleteCampaigns", () => {
  it("hides finished broadcasts and keeps the rows", async () => {
    const r = await deleteCampaigns([id(1), id(6)]);
    expect(r.deleted.map(d => d.id)).toEqual([id(1), id(6)]);
    expect(r.refused).toEqual([]);
    expect(h.rows.filter(x => x.deleted_at).map(x => x.id)).toEqual([id(1), id(6)]);
    expect(h.rows).toHaveLength(6);   // nothing erased
  });

  it("refuses a send still going out, an automation and an unknown id, saying why", async () => {
    const r = await deleteCampaigns([id(2), id(3), id(4), id(5), id(99)]);
    expect(r.deleted.map(d => d.id)).toEqual([id(2)]);
    expect(Object.fromEntries(r.refused.map(x => [x.id, x.reason]))).toEqual({
      [id(3)]: "still sending — wait until it finishes",
      [id(4)]: "still scheduled — wait until it finishes",
      [id(5)]: "an automation, not a broadcast",
      [id(99)]: "not found",
    });
    expect(h.rows.find(x => x.id === id(3))!.deleted_at).toBeNull();
    expect(h.rows.find(x => x.id === id(4))!.deleted_at).toBeNull();
  });

  it("does not hide a scheduled send that starts between the read and the write", async () => {
    h.rows[0].status = "draft";
    h.afterRead = rows => { rows[0].status = "sending"; };
    const r = await deleteCampaigns([id(1)]);
    expect(r.deleted).toEqual([]);
    expect(r.refused).toEqual([{ id: id(1), reason: "started sending — wait until it finishes" }]);
    expect(h.rows[0].deleted_at).toBeNull();
  });

  it("treats deleting twice as done, not as an error", async () => {
    await deleteCampaigns([id(1)]);
    const again = await deleteCampaigns([id(1)]);
    expect(again.deleted.map(d => d.id)).toEqual([id(1)]);
    expect(again.refused).toEqual([]);
  });

  it("says which migration it needs before 0114, and changes nothing", async () => {
    h.hasDeletedAt = false;
    // A fresh store: the one above has already seen the column, and remembers.
    vi.resetModules();
    const fresh = await import("../store");
    await expect(fresh.deleteCampaigns([id(1)])).rejects.toThrow(/0114_campaign_soft_delete/);
    expect(h.rows.every(x => x.deleted_at === null)).toBe(true);
  });
});

describe("DELETE /api/admin/campaigns", () => {
  const del = (body: unknown) => DELETE(new Request("http://x/api/admin/campaigns", {
    method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }));

  it("is for admins only", async () => {
    h.role = "member";
    const res = await del({ ids: [id(1)] });
    expect(res.status).toBe(403);
    expect(h.rows[0].deleted_at).toBeNull();
  });

  it("refuses ids that are not campaign ids, or too many at once", async () => {
    for (const ids of [[], ["1; drop table"], [5], Array.from({ length: 101 }, (_, i) => id(i)), "x"]) {
      expect((await del({ ids })).status).toBe(400);
    }
    expect(h.rows.every(x => x.deleted_at === null)).toBe(true);
  });

  it("deletes, reports what it refused, and logs who did it", async () => {
    const res = await del({ ids: [id(1), id(1), id(3)] });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.deleted.map((d: { id: string }) => d.id)).toEqual([id(1)]);
    expect(body.refused.map((x: { id: string }) => x.id)).toEqual([id(3)]);
    expect(h.logged).toEqual(["campaigns.delete: 1 from History: test_1"]);
  });
});
