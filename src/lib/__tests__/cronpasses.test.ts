// How one cron tick is divided between tenants.
//
// The cron is the one entry point where the per-request pattern does not work.
// Every webhook belongs to exactly one tenant, resolved from the channel the
// event arrived on. A tick belongs to all of them: it drains queues, advances
// drip sequences and fires scheduled campaigns for every business at once. A
// single context would confine the whole tick to one tenant and silently stop
// sending for the rest.
//
// So the tick is split into per-tenant passes, and the split has two properties
// that are easy to get wrong and impossible to notice:
//
//   1. the ORDER must rotate. A fixed order plus a shared deadline starves the
//      tail — with enough work in front of it the last tenant's queue is never
//      reached on any tick, so its broadcasts never send, and nothing is logged
//      because every tick looks like it did its job.
//
//   2. it must FAIL OPEN. If the tenant register cannot be read, the tick must
//      still do the work it did before any of this existed rather than skip.
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Tenant } from "../tenant";

const A = "00000000-0000-0000-0000-000000000001";
const B = "22222222-2222-2222-2222-222222222222";
const C = "33333333-3333-3333-3333-333333333333";

let tenants: Tenant[] = [];
let listThrows = false;
let enforcement = true;
let cursor = 0;

const tenant = (id: string, status: Tenant["status"] = "active"): Tenant => ({
  id, name: id.slice(0, 4), slug: id.slice(0, 4), status,
  createdAt: "2026-01-01T00:00:00Z", plan: null, trialEndsAt: null,
  deletedAt: null, purgeAfter: null,
  renewsAt: null, graceUntil: null, gstin: null,
});

vi.mock("../tenant", async (orig) => ({
  ...(await orig<typeof import("../tenant")>()),
  listTenants: async () => {
    if (listThrows) throw new Error("register unreadable");
    return tenants;
  },
}));
vi.mock("../tenantcontext", () => ({ enforcementEnabled: () => enforcement }));
vi.mock("../platformsettings", () => ({
  getPlatformSetting: async (_k: string, fb: unknown) => cursor ?? fb,
  setPlatformSetting: async (_k: string, v: unknown) => { cursor = v as number; },
}));

beforeEach(() => { tenants = []; listThrows = false; enforcement = true; cursor = 0; });

describe("sendingTenants", () => {
  // 9 Dec 2026: the one unscoped pass ran every business's queues, drips and
  // AI follow-ups in a single context with no business named, so nothing kept
  // one business's work and data apart from another's. With the switch off,
  // db() now confines each business by its recorded caller (scopedclient.ts),
  // which needs one pass per business, exactly as with the switch on.
  it("runs one pass PER BUSINESS while enforcement is off, never an unscoped one", async () => {
    enforcement = false;
    tenants = [tenant(A), tenant(B)];
    const { sendingTenants } = await import("../cronpasses");
    const got = await sendingTenants();
    expect(got).not.toContain(null);
    expect([...got].sort()).toEqual([A, B].sort());
  });

  it("runs one scoped pass for a single tenant", async () => {
    tenants = [tenant(A)];
    const { sendingTenants } = await import("../cronpasses");
    expect(await sendingTenants()).toEqual([A]);
  });

  it("skips tenants that may not send, and keeps the ones that may", async () => {
    tenants = [
      tenant(A, "active"), tenant(B, "suspended"), tenant(C, "grace"),
      tenant("44444444-4444-4444-4444-444444444444", "cancelled"),
      tenant("55555555-5555-5555-5555-555555555555", "trialing"),
    ];
    const { sendingTenants } = await import("../cronpasses");
    const got = await sendingTenants();
    expect(got).toContain(A);
    expect(got).toContain(C);
    expect(got).toContain("55555555-5555-5555-5555-555555555555");
    expect(got).not.toContain(B);
    expect(got).not.toContain("44444444-4444-4444-4444-444444444444");
  });

  it("returns no passes when nobody may send", async () => {
    tenants = [tenant(A, "suspended"), tenant(B, "cancelled")];
    const { sendingTenants } = await import("../cronpasses");
    expect(await sendingTenants()).toEqual([]);
  });

  // A register that cannot be read must not stop the company sending, nor turn
  // into one pass over every business's work with no business named. So it
  // falls back to the company alone: other businesses wait a tick, nobody's
  // work runs in anybody else's context.
  it("falls back to the COMPANY'S pass alone when the register cannot be read", async () => {
    listThrows = true;
    const { sendingTenants } = await import("../cronpasses");
    expect(await sendingTenants()).toEqual([A]);
  });

  it("rotates, so no tenant is permanently last", async () => {
    tenants = [tenant(A), tenant(B), tenant(C)];
    const { sendingTenants } = await import("../cronpasses");
    const ticks = [await sendingTenants(), await sendingTenants(), await sendingTenants()];

    // Every tick serves everybody...
    for (const t of ticks) expect([...t].sort()).toEqual([A, B, C].sort());
    // ...and each tenant leads exactly one of the three ticks.
    expect(new Set(ticks.map(t => t[0])).size).toBe(3);
  });

  it("every tenant leads within N ticks, for N up to 6", async () => {
    // The starvation property stated generally rather than for one arity.
    const ids = [A, B, C, "44444444-4444-4444-4444-444444444444",
                 "55555555-5555-5555-5555-555555555555", "66666666-6666-6666-6666-666666666666"];
    const { sendingTenants } = await import("../cronpasses");
    for (let n = 2; n <= 6; n++) {
      tenants = ids.slice(0, n).map(i => tenant(i));
      cursor = 0;
      const leaders = new Set<string | null>();
      for (let t = 0; t < n; t++) leaders.add((await sendingTenants())[0]);
      expect(leaders.size, `${n} tenants should each lead once in ${n} ticks`).toBe(n);
    }
  });

  it("survives a cursor that is out of range or negative", async () => {
    // The cursor is persisted state; a tenant removed between ticks leaves it
    // pointing past the end, and it must not produce an undefined pass.
    tenants = [tenant(A), tenant(B)];
    const { sendingTenants } = await import("../cronpasses");
    for (const c of [99, -1, -7, 0]) {
      cursor = c;
      const got = await sendingTenants();
      expect([...got].sort(), `cursor ${c}`).toEqual([A, B].sort());
      expect(got.every(x => typeof x === "string"), `cursor ${c}`).toBe(true);
    }
  });
});

describe("mergePasses", () => {
  it("leaves a single pass exactly as it was", async () => {
    // With one tenant the cron response must keep the shape it has always had.
    const { mergePasses } = await import("../cronpasses");
    const one = { sent: 3, autoSends: { sent: 1, failed: 0 }, health: { checked: true, alerts: 0 } };
    expect([one].reduce(mergePasses, {})).toEqual(one);
  });

  it("adds counters and recurses into nested ones", async () => {
    const { mergePasses } = await import("../cronpasses");
    expect(mergePasses(
      { sent: 3, autoSends: { sent: 1, failed: 2 } },
      { sent: 4, autoSends: { sent: 5, failed: 0 } },
    )).toEqual({ sent: 7, autoSends: { sent: 6, failed: 2 } });
  });

  it("ORs booleans, so a throttled sweep that ran for anyone reads as ran", async () => {
    const { mergePasses } = await import("../cronpasses");
    expect(mergePasses({ adsArchive: { ran: false, stored: 0 } },
                       { adsArchive: { ran: true, stored: 9 } }))
      .toEqual({ adsArchive: { ran: true, stored: 9 } });
    expect(mergePasses({ adsArchive: { ran: true, stored: 9 } },
                       { adsArchive: { ran: false, stored: 0 } }))
      .toEqual({ adsArchive: { ran: true, stored: 9 } });
  });

  it("does not add a number to a boolean or merge an array elementwise", async () => {
    const { mergePasses } = await import("../cronpasses");
    expect(mergePasses({ x: 1 }, { x: true })).toEqual({ x: true });
    expect(mergePasses({ xs: [1, 2] }, { xs: [3] })).toEqual({ xs: [3] });
  });

  it("keeps a key that only one pass has", async () => {
    const { mergePasses } = await import("../cronpasses");
    expect(mergePasses({ a: 1 }, { b: 2 })).toEqual({ a: 1, b: 2 });
  });
});
