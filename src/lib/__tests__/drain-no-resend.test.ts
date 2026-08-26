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
}));

vi.mock("../store", () => ({
  getCampaign: async () => ({
    id: "c1", templateName: "t", languageCode: "en_US", variables: [],
    headerImageUrl: null, channelId: null, replyFlowId: null,
    status: "sending", sentAt: null,
  }),
  claimPending: async () => h.claimed,
  phonesAlreadySent: async () => h.alreadySent,
  markQueue: async (ids: string[], status: string) => { h.marked.push({ ids, status }); },
  logCounts: async () => ({ sent: h.sentTo.length, failed: 0, delivered: 0, read: 0 }),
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
    return { sentCount: p.recipients.length, failedCount: 0, skippedCount: 0, errors: [] };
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
