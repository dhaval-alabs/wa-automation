import { describe, it, expect, vi, beforeEach } from "vitest";

// Delivery receipts must only ever move FORWARD (sent → delivered → read), and
// a "failed" callback must never rewrite something already delivered or read.
// Meta re-sends and reorders status webhooks, so without that guard a late
// event silently shrinks the read count or invents failures.
const h = vi.hoisted(() => ({ updates: [] as { patch: Record<string, unknown>; id: string; allowedFrom: string[] }[] }));

vi.mock("../supabase", () => ({
  db: () => ({
    from: () => ({
      update(patch: Record<string, unknown>) {
        const call = { patch, id: "", allowedFrom: [] as string[] };
        const b = {
          eq(_k: string, v: string) { call.id = v; return b; },
          // updateLogByMessageId now chains .select("campaign_id") so a late
          // failure can be rolled up to the campaign, so this has to be both
          // awaitable AND selectable. Returning no rows keeps these tests about
          // the receipt rules; the roll-up itself is covered by
          // campaign-late-failure.test.ts.
          in(_k: string, v: string[]) {
            call.allowedFrom = v; h.updates.push(call);
            return {
              select: async () => ({ data: [], error: null }),
              then: (res: (v: { error: null }) => unknown) => Promise.resolve(res({ error: null })),
            };
          },
        };
        return b;
      },
      select: () => ({ in: () => Promise.resolve({ data: [], error: null }), eq: () => ({ order: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }),
    }),
  }),
}));

import { updateLogByMessageId, batchDeliveryStats, campaignFailureReasons } from "../store";

const AT = "2026-08-06T10:00:00.000Z";

describe("delivery receipts", () => {
  beforeEach(() => { h.updates = []; });

  it("a 'delivered' receipt only applies to a row still at 'sent'", async () => {
    await updateLogByMessageId("wamid.1", "delivered", AT);
    expect(h.updates[0].allowedFrom).toEqual(["sent"]);
    expect(h.updates[0].patch).toMatchObject({ status: "delivered", delivered_at: AT });
  });

  it("a 'read' receipt may upgrade from sent OR delivered, and backfills delivered_at", async () => {
    await updateLogByMessageId("wamid.2", "read", AT);
    expect(h.updates[0].allowedFrom).toEqual(["sent", "delivered"]);
    expect(h.updates[0].patch).toMatchObject({ status: "read", read_at: AT, delivered_at: AT });
  });

  it("a late 'failed' can NEVER overwrite a delivered or read message", async () => {
    await updateLogByMessageId("wamid.3", "failed", AT, "Number not on WhatsApp");
    expect(h.updates[0].allowedFrom).toEqual(["sent"]);   // not delivered/read
  });

  it("keeps the failure reason — a failure count with no 'why' isn't actionable", async () => {
    await updateLogByMessageId("wamid.4", "failed", AT, "Re-engagement message outside 24h window");
    expect(h.updates[0].patch.error_detail).toBe("Re-engagement message outside 24h window");
  });

  it("truncates an oversized reason rather than failing the write", async () => {
    await updateLogByMessageId("wamid.5", "failed", AT, "x".repeat(900));
    expect((h.updates[0].patch.error_detail as string).length).toBe(500);
  });

  it("records no reason when Meta didn't give one", async () => {
    await updateLogByMessageId("wamid.6", "failed", AT);
    expect(h.updates[0].patch).not.toHaveProperty("error_detail");
  });
});

describe("batch analytics degrade before migration 0069", () => {
  it("returns an empty map rather than throwing when the view is missing", async () => {
    expect(await batchDeliveryStats(["c1"])).toEqual(new Map());
  });

  it("skips the query entirely for an empty batch list", async () => {
    expect(await batchDeliveryStats([])).toEqual(new Map());
  });

  it("returns no failure reasons rather than throwing", async () => {
    expect(await campaignFailureReasons("c1")).toEqual([]);
  });
});
