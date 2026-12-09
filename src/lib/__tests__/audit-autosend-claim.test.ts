// Backend audit, 9 Dec 2026 (WABA-004).
//
// Auto-sends were read as "pending", sent, and only then marked. The cron is
// pinged every minute and a run can last five, so two runs routinely overlap,
// and both sent the same reminder. Now a run claims its rows first (a
// conditional update only one run can win) and sends only what it won.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({
  due: [] as { id: string; campaignId: string; phone: string; recipientName: string }[],
  won: [] as string[],
  sentTo: [] as string[],
  marks: [] as { id: string; status: string }[],
  released: [] as string[][],
  sendResult: null as Record<string, unknown> | null,
}));

vi.mock("../store", () => ({
  getCampaign: async (id: string) => ({ id, templateName: "t", languageCode: "en", variables: [], headerImageUrl: null, channelId: null, replyFlowId: null }),
  getDueScheduledSends: async () => h.due,
  claimScheduledSends: async (ids: string[]) => h.due.filter(d => ids.includes(d.id) && h.won.includes(d.id)),
  releaseScheduled: async (ids: string[]) => { h.released.push(ids); },
  markScheduled: async (id: string, status: string) => { h.marks.push({ id, status }); },
  armFlow: async () => undefined,
  updateCampaign: async () => undefined, enqueue: async () => 0, claimPending: async () => [], queueVariables: async () => new Map(),
  markQueue: async () => undefined, releaseQueue: async () => undefined, countPending: async () => 0, countQueueTotal: async () => 0,
  logCounts: async () => null, dailySentCount: async () => 0, recipientsForAudience: async () => [], phonesAlreadySent: async () => new Set(),
}));
vi.mock("../whatsapp", () => ({
  getCreds: () => ({ token: "t", phoneId: "p" }),
  sendCampaign: async (p: { recipients: { phone: string }[] }) => {
    h.sentTo.push(...p.recipients.map(r => r.phone));
    return h.sendResult ?? { sentCount: p.recipients.length, failedCount: 0, skippedCount: 0, errors: [], skipReasons: [], attempted: p.recipients.length };
  },
}));
vi.mock("../channels", () => ({ credsFor: async () => null, explicitDefaultChannel: async () => ({}) }));

import { drainAutoSends } from "../campaign";

beforeEach(() => {
  h.due = [
    { id: "s1", campaignId: "c1", phone: "911", recipientName: "A" },
    { id: "s2", campaignId: "c1", phone: "912", recipientName: "B" },
    { id: "s3", campaignId: "c1", phone: "913", recipientName: "C" },
  ];
  h.won = ["s1", "s2", "s3"];
  h.sentTo = []; h.marks = []; h.released = []; h.sendResult = null;
});

describe("auto-sends are claimed before they are sent", () => {
  it("sends only the rows this run won", async () => {
    h.won = ["s1", "s3"];   // another run already holds s2
    await drainAutoSends();
    expect(h.sentTo).toEqual(["911", "913"]);
    expect(h.marks.map(m => m.id)).not.toContain("s2");
  });

  it("sends nothing when another run holds them all", async () => {
    h.won = [];
    const r = await drainAutoSends();
    expect(h.sentTo).toEqual([]);
    expect(r).toEqual({ sent: 0, failed: 0 });
  });

  it("an early stop puts the untried rows back instead of marking them sent", async () => {
    h.sendResult = { sentCount: 1, failedCount: 0, skippedCount: 0, errors: ["Stopped"], skipReasons: [], attempted: 1, stopped: "Stopped" };
    await drainAutoSends();
    expect(h.marks).toEqual([{ id: "s1", status: "sent" }]);
    expect(h.released).toEqual([["s2", "s3"]]);
  });
});

describe("the claim is a conditional update", () => {
  const store = readFileSync(`${process.cwd()}/src/lib/store.ts`, "utf8");
  const fn = store.slice(store.indexOf("export async function claimScheduledSends"), store.indexOf("export async function releaseScheduled"));
  it("only flips rows still pending and not already held", () => {
    expect(fn).toMatch(/\.update\(\{ processed_at:/);
    expect(fn).toMatch(/\.eq\("status", "pending"\)/);
    expect(fn).toMatch(/processed_at\.is\.null/);
    expect(fn).toMatch(/\.select\(/);
  });
});
