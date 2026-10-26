// The queue carries each recipient's own values to the sender.
//
// Every broadcast goes through wa_send_queue, so per-recipient variables are
// stored on the queue row (column `variables`, migration 0112) and read back
// for exactly the rows a drain has claimed. A row without them sends with the
// campaign's variables, as every existing broadcast does.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  vars: new Map<string, string[]>(),
  sentWith: [] as { phone: string; variables?: string[] }[],
}));

vi.mock("../store", () => ({
  getCampaign: async () => ({
    id: "c1", templateName: "t", languageCode: "en", variables: ["campaign-wide"],
    headerImageUrl: null, channelId: null, replyFlowId: null, status: "sending", sentAt: null,
  }),
  claimPending: async () => [
    { id: "q1", phone: "919876500001", fullName: "Asha" },
    { id: "q2", phone: "919876500002", fullName: "Rahul" },
  ],
  queueVariables: async (ids: string[]) => new Map([...h.vars].filter(([id]) => ids.includes(id))),
  phonesAlreadySent: async () => new Set<string>(),
  markQueue: async () => undefined,
  logCounts: async () => ({ sent: 2, failed: 0, delivered: 0, read: 0 }),
  countPending: async () => 0,
  countQueueTotal: async () => 2,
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
  sendCampaign: async (p: { recipients: { phone: string; variables?: string[] }[] }) => {
    h.sentWith.push(...p.recipients.map(r => ({ phone: r.phone, variables: r.variables })));
    return { sentCount: p.recipients.length, failedCount: 0, skippedCount: 0, errors: [], skipReasons: [] };
  },
}));
vi.mock("../channels", () => ({ credsFor: async () => null, explicitDefaultChannel: async () => ({}) }));
vi.mock("../quota", () => ({ getDailyCap: async () => 25_000 }));

import { drainQueue } from "../campaign";

beforeEach(() => { h.vars = new Map(); h.sentWith = []; });

describe("drainQueue", () => {
  it("passes each claimed row's own variables to the sender", async () => {
    h.vars = new Map([["q1", ["Asha", "19,080", "10001", "12 Oct 2026"]]]);
    await drainQueue("c1");
    expect(h.sentWith).toEqual([
      { phone: "919876500001", variables: ["Asha", "19,080", "10001", "12 Oct 2026"] },
      { phone: "919876500002", variables: undefined },   // → the campaign's, inside sendCampaign
    ]);
  });
});
