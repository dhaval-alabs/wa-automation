import { describe, it, expect, vi, beforeEach } from "vitest";

// drainQueue's own guard, one level above claimPending. Even with an exclusive
// claim there is a window the claim cannot cover: a drain slow enough to outlive
// its CLAIM_TTL_MS, whose rows are handed to a second drain while the first is
// still talking to Meta. Checking the send log before sending closes it, so a
// duplicate becomes structurally impossible rather than merely unlikely.

const h = vi.hoisted(() => ({
  claimed: [] as { id: string; phone: string; fullName: string }[],
  alreadySent: new Set<string>(),
  sentTo: [] as string[],
  marked: [] as { ids: string[]; status: string }[],
  sendResult: null as { sentCount: number; failedCount: number; skippedCount: number; errors: string[]; skipReasons: string[] } | null,
}));

vi.mock("../store", () => ({
  getCampaign: async () => ({
    id: "c1", templateName: "t", languageCode: "en_US", variables: [],
    headerImageUrl: null, channelId: null, replyFlowId: null,
    status: "sending", sentAt: null,
  }),
  claimPending: async () => h.claimed,
  queueVariables: async () => new Map<string, string[]>(),   // ordinary broadcast: no per-recipient values
  phonesAlreadySent: async () => h.alreadySent,
  markQueue: async (ids: string[], status: string) => { h.marked.push({ ids, status }); },
  logCounts: async () => ({ sent: h.sendResult?.sentCount ?? h.sentTo.length, failed: h.sendResult?.failedCount ?? 0, delivered: 0, read: 0 }),
  countPending: async () => 0,
  countQueueTotal: async () => h.claimed.length,
  dailySentCount: async () => 0,
  updateCampaign: async () => undefined,
  enqueue: async () => 0,
  recipientsForAudience: async () => [],
  getDueScheduledSends: async () => [],
  markScheduled: async () => undefined,
  armFlow: async () => undefined,
}));
vi.mock("../whatsapp", () => ({
  getCreds: () => ({ token: "t", phoneId: "p" }),
  sendCampaign: async (p: { recipients: { phone: string }[] }) => {
    h.sentTo.push(...p.recipients.map(r => r.phone));
    return h.sendResult ?? { sentCount: p.recipients.length, failedCount: 0, skippedCount: 0, errors: [], skipReasons: [] };
  },
}));
vi.mock("../channels", () => ({ credsFor: async () => null, explicitDefaultChannel: async () => ({}) }));
vi.mock("../quota", () => ({ getDailyCap: async () => 25_000 }));

import { drainQueue } from "../campaign";

beforeEach(() => {
  h.claimed = [
    { id: "q1", phone: "919999000001", fullName: "A" },
    { id: "q2", phone: "919999000002", fullName: "B" },
    { id: "q3", phone: "919999000003", fullName: "C" },
  ];
  h.alreadySent = new Set();
  h.sentTo = [];
  h.marked = [];
  h.sendResult = null;
});

describe("drainQueue never re-sends to someone already logged", () => {
  it("sends to every claimed recipient when none has been sent to yet", async () => {
    await drainQueue("c1");
    expect(h.sentTo).toEqual(["919999000001", "919999000002", "919999000003"]);
  });

  it("drops an already-sent recipient from the chunk handed to Meta", async () => {
    h.alreadySent = new Set(["919999000002"]);
    await drainQueue("c1");
    expect(h.sentTo).toEqual(["919999000001", "919999000003"]);
  });

  it("retires the skipped rows from the queue so they stop being re-claimed", async () => {
    h.alreadySent = new Set(["919999000002"]);
    await drainQueue("c1");
    expect(h.marked).toEqual(expect.arrayContaining([{ ids: ["q2"], status: "sent" }]));
  });

  it("calls Meta not at all when the whole chunk was already sent", async () => {
    h.alreadySent = new Set(["919999000001", "919999000002", "919999000003"]);
    await drainQueue("c1");
    expect(h.sentTo).toEqual([]);
    expect(h.marked).toEqual([{ ids: ["q1", "q2", "q3"], status: "sent" }]);
  });
});

// ── The drain must hand back WHY, not just how many ──────────────────────────
describe("drainQueue explains a send that went nowhere", () => {
  it("reports the Meta rejection when every recipient failed", async () => {
    h.sendResult = { sentCount: 0, failedCount: 3, skippedCount: 0, errors: ["(#132001) Template name does not exist in the translation"], skipReasons: [] };
    const r = await drainQueue("c1");
    expect(r.sentNow).toBe(0);
    expect(r.reason).toContain("#132001");
  });

  it("reports an opt-in shortfall, which produces no Meta error at all", async () => {
    h.sendResult = { sentCount: 0, failedCount: 0, skippedCount: 3, errors: [], skipReasons: ["3 no opt-in on record"] };
    const r = await drainQueue("c1");
    expect(r.reason).toBe("Skipped 3 no opt-in on record.");
  });

  it("groups mixed skip reasons so the shortfall is legible", async () => {
    h.sendResult = { sentCount: 0, failedCount: 0, skippedCount: 5, errors: [], skipReasons: ["2 opted out", "3 no opt-in on record"] };
    expect((await drainQueue("c1")).reason).toBe("Skipped 2 opted out, 3 no opt-in on record.");
  });

  it("prefers the hard failure over the skips — a Meta rejection is more actionable", async () => {
    h.sendResult = { sentCount: 0, failedCount: 2, skippedCount: 1, errors: ["(#141006) payment method"], skipReasons: ["1 opted out"] };
    expect((await drainQueue("c1")).reason).toContain("141006");
  });

  it("gives no reason when everything sent", async () => {
    h.sendResult = { sentCount: 3, failedCount: 0, skippedCount: 0, errors: [], skipReasons: [] };
    const r = await drainQueue("c1");
    expect(r).toMatchObject({ sentNow: 3, failedNow: 0, skippedNow: 0, reason: null });
  });
});
