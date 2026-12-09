// Backend audit, 9 Dec 2026 (WABA-003, WABA-006).
//
// A chunk that stopped early used to be marked "sent" for every row in it, so
// the people after the stop were never tried and never retried. And a daily
// count that could not be read came back as 0, which is a full day's
// allowance.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  claimed: [] as { id: string; phone: string; fullName: string }[],
  marked: [] as { ids: string[]; status: string }[],
  released: [] as string[][],
  claimAsked: [] as number[],
  sendResult: null as Record<string, unknown> | null,
  dailyFails: false,
  updates: [] as Record<string, unknown>[],
}));

vi.mock("../store", () => ({
  getCampaign: async () => ({
    id: "c1", templateName: "t", languageCode: "en_US", variables: [],
    headerImageUrl: null, channelId: null, replyFlowId: null,
    status: "sending", sentAt: null,
  }),
  claimPending: async (_c: string, n: number) => { h.claimAsked.push(n); return h.claimed; },
  queueVariables: async () => new Map<string, string[]>(),
  phonesAlreadySent: async () => new Set<string>(),
  markQueue: async (ids: string[], status: string) => { h.marked.push({ ids, status }); },
  releaseQueue: async (ids: string[]) => { h.released.push(ids); },
  logCounts: async () => ({ sent: 1, failed: 0, delivered: 0, read: 0 }),
  countPending: async () => 2,
  countQueueTotal: async () => 3,
  dailySentCount: async () => { if (h.dailyFails) throw new Error("db down"); return 0; },
  updateCampaign: async (_id: string, patch: Record<string, unknown>) => { h.updates.push(patch); },
  enqueue: async () => 0,
  recipientsForAudience: async () => [],
  getDueScheduledSends: async () => [],
  markScheduled: async () => undefined,
  armFlow: async () => undefined,
}));
vi.mock("../whatsapp", () => ({
  getCreds: () => ({ token: "t", phoneId: "p" }),
  sendCampaign: async (p: { recipients: { phone: string }[] }) =>
    h.sendResult ?? { sentCount: p.recipients.length, failedCount: 0, skippedCount: 0, errors: [], skipReasons: [], attempted: p.recipients.length },
}));
vi.mock("../channels", () => ({ credsFor: async () => null, explicitDefaultChannel: async () => ({}) }));
vi.mock("../quota", () => ({ getDailyCap: async () => 25_000 }));
vi.mock("../automationreserve", () => ({ automationReserve: async () => 0 }));

import { drainQueue } from "../campaign";

beforeEach(() => {
  h.claimed = [
    { id: "q1", phone: "919999000001", fullName: "A" },
    { id: "q2", phone: "919999000002", fullName: "B" },
    { id: "q3", phone: "919999000003", fullName: "C" },
  ];
  h.marked = []; h.released = []; h.claimAsked = []; h.updates = [];
  h.sendResult = null; h.dailyFails = false;
});

describe("an early stop keeps the untried people queued (WABA-003)", () => {
  it("marks only the attempted rows done and releases the rest", async () => {
    h.sendResult = { sentCount: 1, failedCount: 0, skippedCount: 0, errors: ["Stopped: token"], skipReasons: [], attempted: 1, stopped: "Stopped: token" };
    await drainQueue("c1");
    expect(h.marked).toContainEqual({ ids: ["q1"], status: "sent" });
    expect(h.marked.flatMap(m => m.ids)).not.toContain("q2");
    expect(h.released).toEqual([["q2", "q3"]]);
  });

  it("says why it stopped on the campaign", async () => {
    h.sendResult = { sentCount: 0, failedCount: 0, skippedCount: 0, errors: ["Stopped: token"], skipReasons: [], attempted: 0, stopped: "Stopped: token" };
    await drainQueue("c1");
    expect(String(h.updates.at(-1)?.errorSummary)).toContain("Stopped: token");
  });

  it("a full run releases nothing", async () => {
    await drainQueue("c1");
    expect(h.released).toEqual([]);
    expect(h.marked).toContainEqual({ ids: ["q1", "q2", "q3"], status: "sent" });
  });
});

describe("an unreadable daily count sends nothing (WABA-006)", () => {
  it("claims no rows when today's count cannot be read", async () => {
    h.dailyFails = true;
    const r = await drainQueue("c1");
    expect(h.claimAsked).toEqual([]);
    expect(r.sentNow).toBe(0);
  });
});
