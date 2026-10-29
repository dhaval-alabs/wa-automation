// One event from a connected tool, acted on exactly once.
//
// Every tool retries. A retried order must not send its confirmation twice; a
// delivery that FAILED must be allowed to run again; an event without a phone
// must not block the later one that has it; an order must cancel the
// abandoned-cart reminder still waiting for that shopper.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  claimed: new Set<string>(),
  settled: [] as [string, string][],
  upserts: [] as unknown[],
  events: [] as unknown[],
  cancelled: [] as { ids: string[]; phone: string }[],
  rules: [{ rule: "Order confirmation", outcome: "scheduled" }] as { rule: string; outcome: string; detail?: string }[],
  activity: [] as unknown[],
}));

vi.mock("../integrations/store", () => ({
  claimEvent: async (_i: unknown, e: { externalId: string | null }) => {
    if (e.externalId && h.claimed.has(e.externalId)) return null;
    if (e.externalId) h.claimed.add(e.externalId);
    return `ev-${h.settled.length + h.claimed.size}`;
  },
  settleEvent: async (id: string, outcome: string) => { h.settled.push([id, outcome]); },
  noteActivity: async (_i: unknown, p: unknown) => { h.activity.push(p); },
}));
vi.mock("../store", () => ({
  upsertContacts: async (rows: unknown[]) => { h.upserts.push(...rows); return { inserted: 1, skipped: 0 }; },
  getContactByPhone: async () => ({ id: "c1", name: "Asha" }),
}));
vi.mock("../apirules", () => ({ processEvent: async (p: unknown) => { h.events.push(p); return h.rules; } }));
vi.mock("../autosend", () => ({ fireTrigger: async () => false }));
vi.mock("../supabase", () => ({
  db: () => ({
    from: (table: string) => {
      const chain = {
        _ids: [] as string[], _phone: "",
        select() { return chain; },
        update() { return chain; },
        in(_k: string, v: string[]) { if (table === "wa_rule_sends") chain._ids = v; return chain; },
        eq(k: string, v: string) { if (k === "phone") chain._phone = v; return chain; },
        then(res: (v: unknown) => unknown) {
          if (table === "wa_api_rules") return Promise.resolve({ data: [{ id: "r-checkout" }] }).then(res);
          h.cancelled.push({ ids: chain._ids, phone: chain._phone });
          return Promise.resolve({ data: [{ id: "s1" }] }).then(res);
        },
      };
      return chain;
    },
  }),
}));

const { ingestEvents } = await import("../integrations/ingest");
const integration = { id: "i1", tenantId: "t1", kind: "shopify", status: "connected" as const, config: {}, lastEventAt: null, lastEventKey: null, lastError: null, lastErrorAt: null, createdAt: "", createdBy: "" };
const order = { eventKey: "shopify.order_created", externalId: "wh-1", phone: "919876500001", name: "Asha", data: { order_name: "#1042" }, tags: ["Shopify customer"] };

beforeEach(() => {
  h.claimed.clear(); h.settled = []; h.upserts = []; h.events = []; h.cancelled = []; h.activity = [];
  h.rules = [{ rule: "Order confirmation", outcome: "scheduled" }];
});

describe("ingestEvents", () => {
  it("brings the person into Contacts and runs the automations for that event", async () => {
    const [r] = await ingestEvents(integration, [order]);
    expect(r).toMatchObject({ outcome: "processed", detail: "1 message scheduled." });
    expect(h.upserts).toEqual([expect.objectContaining({ phone: "919876500001", tags: ["Shopify customer"] })]);
    expect(h.events).toEqual([{ event: "shopify.order_created", phone: "919876500001", name: "Asha", payload: { order_name: "#1042" } }]);
  });

  it("acts on a retried delivery only once", async () => {
    await ingestEvents(integration, [order]);
    const [again] = await ingestEvents(integration, [order]);
    expect(again.outcome).toBe("duplicate");
    expect(h.events).toHaveLength(1);
  });

  it("logs an event with nobody to message without claiming its id", async () => {
    const [r] = await ingestEvents(integration, [{ ...order, eventKey: "shopify.checkout_started", externalId: "checkout:ck1", phone: "" }]);
    expect(r.outcome).toBe("ignored");
    // The update that carries the phone must still be processed.
    const [later] = await ingestEvents(integration, [{ ...order, eventKey: "shopify.checkout_started", externalId: "checkout:ck1" }]);
    expect(later.outcome).toBe("processed");
  });

  it("cancels the abandoned-cart reminder still waiting for someone who ordered", async () => {
    const [r] = await ingestEvents(integration, [{ ...order, cancels: ["shopify.checkout_started"] }]);
    expect(h.cancelled).toEqual([{ ids: ["r-checkout"], phone: "919876500001" }]);
    expect(r.detail).toMatch(/Cancelled 1 pending message/);
  });

  it("says plainly when no automation is set up yet", async () => {
    h.rules = [];
    const [r] = await ingestEvents(integration, [order]);
    expect(r.detail).toBe("Saved to Contacts. No automation is set up for this event yet.");
  });
});
