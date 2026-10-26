// Pushing a contact's details through POST /api/contacts.
//
// The fee-reminder sheet script records each student in Contacts with their
// fee details as attributes (amount, Installment ID, due date). Those change
// when the team edits the sheet, so the caller can ask for its values to win
// (`overwriteAttributes`). Without that flag an existing contact keeps the
// attributes it already has — the long-standing rule for CSV imports.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  existing: [] as { id: string; phone: string; name: string | null; email: string | null; tags: string[] | null; attributes: Record<string, string> | null }[],
  updates: [] as Record<string, unknown>[],
}));

vi.mock("../supabase", () => ({
  db: () => ({
    from: () => ({
      select: () => ({ or: async () => ({ data: h.existing, error: null }) }),
      update: (patch: Record<string, unknown>) => ({ eq: async () => { h.updates.push(patch); return { error: null }; } }),
      upsert: (rows: unknown[]) => ({ select: async () => ({ data: rows.map((_r, i) => ({ id: `n${i}` })), error: null }) }),
    }),
  }),
  serviceDb: () => ({}),
}));

const { upsertContacts } = await import("../store");

beforeEach(() => {
  h.existing = [{ id: "c1", phone: "919876500001", name: "Asha Verma", email: null, tags: ["Fee Defaulter"],
    attributes: { fee_amount: "19,080", city: "Delhi" } }];
  h.updates = [];
});

describe("upsertContacts attributes", () => {
  it("keeps existing attributes by default — the CSV import rule", async () => {
    await upsertContacts([{ phone: "919876500001", attributes: { fee_amount: "18,000" } }], "api");
    expect(h.updates[0].attributes).toEqual({ fee_amount: "19,080", city: "Delhi" });
  });

  it("lets the caller's values win when asked, keeping the attributes it did not send", async () => {
    await upsertContacts([{ phone: "919876500001", attributes: { fee_amount: "18,000" } }], "api", undefined, { overwriteAttributes: true });
    expect(h.updates[0].attributes).toEqual({ fee_amount: "18,000", city: "Delhi" });
  });
});

describe("POST /api/contacts attribute checks", () => {
  it("refuses attributes that are not short text, before writing anything", async () => {
    vi.doMock("@/lib/routescope", () => ({ keyScoped: (_s: string, fn: unknown) => fn }));
    vi.doMock("@/lib/autosend", () => ({ fireTrigger: async () => undefined }));
    const { POST } = await import("../../app/api/contacts/route");
    const call = (attributes: unknown) => POST(new Request("https://portal.test/api/contacts", {
      method: "POST", body: JSON.stringify({ contacts: [{ phone: "919876500001", attributes }] }),
    }));
    for (const bad of ["x", [1], { a: 5 }, Object.fromEntries(Array.from({ length: 31 }, (_v, i) => [`k${i}`, "v"])), { a: "x".repeat(501) }]) {
      expect((await call(bad)).status, JSON.stringify(bad).slice(0, 40)).toBe(400);
    }
    expect(h.updates).toEqual([]);
  });
});
