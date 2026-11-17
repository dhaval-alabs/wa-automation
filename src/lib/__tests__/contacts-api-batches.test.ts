// POST /api/contacts — batches by name, an import mode that fires no
// automation, and the welcome only for contacts this request created.
//
// Built for the masterclass site, which pushes every registration with the
// batches it belongs in ("Masterclass", "Masterclass · 22 Nov") and loads its
// past registrations once with skipAutomations, so thousands of old leads are
// not welcomed in one go.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  afterFns: [] as (() => unknown)[],
  ensured: [] as string[][],
  members: [] as { batchId: string; ids: string[] }[],
  fired: [] as string[],
  inserted: [] as string[],
}));

vi.mock("next/server", async (orig) => {
  const real = await orig<typeof import("next/server")>();
  return { ...real, after: (fn: () => unknown) => { h.afterFns.push(fn); } };
});

vi.mock("../../lib/store", () => ({
  upsertContacts: async (rows: { phone: string }[]) => ({ inserted: h.inserted.length, updated: rows.length - h.inserted.length, skipped: 0, insertedPhones: h.inserted }),
  getContactByPhone: async (phone: string) => ({ id: `c_${phone}`, phone, name: "", source: "api" }),
  contactIdsForPhones: async (phones: string[]) => new Map(phones.map(p => [p, `c_${p}`])),
}));
vi.mock("../../lib/audience", () => ({
  ensureBatchIds: async (names: string[]) => {
    h.ensured.push(names);
    return new Map(names.map(n => [n.trim().toLowerCase(), `b_${n.trim().toLowerCase()}`]));
  },
  addBatchMembers: async (batchId: string, ids: string[]) => { h.members.push({ batchId, ids }); return ids.length; },
}));
vi.mock("../../lib/autosend", () => ({ fireTrigger: async (p: { phone: string }) => { h.fired.push(p.phone); return true; } }));
vi.mock("../../lib/routescope", () => ({
  keyScoped: (_scope: string, handler: (req: Request) => Promise<Response>) => handler,
}));

beforeEach(() => { h.afterFns = []; h.ensured = []; h.members = []; h.fired = []; h.inserted = []; });

const post = async (body: unknown) => {
  const { POST } = await import("../../app/api/contacts/route");
  return POST(new Request("https://x.test/api/contacts", { method: "POST", headers: { authorization: "Bearer k" }, body: JSON.stringify(body) }));
};
const runAfter = async () => { for (const f of h.afterFns) await f(); };

describe("batches by name", () => {
  it("adds each contact to the batches it names, creating them once", async () => {
    const res = await post({ contacts: [
      { phone: "919000000001", batches: ["Masterclass", "Masterclass · 22 Nov"] },
      { phone: "919000000002", batches: ["masterclass"] },
    ] });
    expect(res.status).toBe(200);
    expect(h.ensured).toHaveLength(1);
    expect(h.ensured[0].map(n => n.toLowerCase()).sort()).toEqual(["masterclass", "masterclass · 22 nov"]);
    const all = h.members.find(m => m.batchId === "b_masterclass");
    expect(all?.ids.sort()).toEqual(["c_919000000001", "c_919000000002"]);
    expect(h.members.find(m => m.batchId === "b_masterclass · 22 nov")?.ids).toEqual(["c_919000000001"]);
    expect((await res.json()).batched).toBe(3);
  });

  it("refuses more than 5 batch names on one contact", async () => {
    const res = await post({ contacts: [{ phone: "919000000001", batches: ["a", "b", "c", "d", "e", "f"] }] });
    expect(res.status).toBe(400);
    expect(h.ensured).toEqual([]);
  });

  it("refuses a batch name over 80 characters", async () => {
    const res = await post({ contacts: [{ phone: "919000000001", batches: ["x".repeat(81)] }] });
    expect(res.status).toBe(400);
  });

  it("does not touch batches when none are named", async () => {
    await post({ contacts: [{ phone: "919000000001" }] });
    expect(h.ensured).toEqual([]);
    expect(h.members).toEqual([]);
  });
});

describe("automations", () => {
  it("skipAutomations: true fires no contact_added", async () => {
    h.inserted = ["919000000001"];
    await post({ contacts: [{ phone: "919000000001" }], skipAutomations: true });
    await runAfter();
    expect(h.fired).toEqual([]);
  });

  it("fires contact_added only for phones the upsert inserted", async () => {
    h.inserted = ["919000000001"];
    await post({ contacts: [{ phone: "919000000001" }, { phone: "919000000002" }] });
    await runAfter();
    expect(h.fired).toEqual(["919000000001"]);
  });
});
