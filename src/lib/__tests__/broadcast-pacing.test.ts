// A broadcast sent a little each day (broadcastpacing.ts): at most so many a
// business day, only within set hours, and never to someone who has since done
// what it asks (registered for the session it announces).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({
  audience: null as unknown,
  claimLimit: -1,
  claimed: [] as { id: string; phone: string; fullName: string }[],
  sentTo: [] as string[],
  marked: [] as { ids: string[]; status: string }[],
  sentToday: 0,
  room: { room: 2000, reason: null as string | null },
  registered: new Set<string>(),
  updated: [] as Record<string, unknown>[],
}));

vi.mock("../store", () => ({
  getCampaign: async () => ({ id: "c1", templateName: "t", languageCode: "en", variables: [], headerImageUrl: null, channelId: null, replyFlowId: null, status: "sending", sentAt: null, audience: h.audience }),
  claimPending: async (_c: string, n: number) => { h.claimLimit = n; return h.claimed.slice(0, n); },
  queueVariables: async () => new Map<string, string[]>(),
  phonesAlreadySent: async () => new Set<string>(),
  markQueue: async (ids: string[], status: string) => { h.marked.push({ ids, status }); },
  logCounts: async () => ({ sent: h.sentTo.length, failed: 0, delivered: 0, read: 0 }),
  countPending: async () => 100,
  countQueueTotal: async () => 100,
  dailySentCount: async () => 0,
  updateCampaign: async (_id: string, p: Record<string, unknown>) => { h.updated.push(p); },
  enqueue: async () => 0, recipientsForAudience: async () => [], getDueScheduledSends: async () => [], markScheduled: async () => undefined, armFlow: async () => undefined,
}));
vi.mock("../whatsapp", () => ({
  getCreds: () => ({ token: "t", phoneId: "p" }),
  sendCampaign: async (p: { recipients: { phone: string }[] }) => { h.sentTo.push(...p.recipients.map(r => r.phone)); return { sentCount: p.recipients.length, failedCount: 0, skippedCount: 0, errors: [], skipReasons: [] }; },
}));
vi.mock("../channels", () => ({ credsFor: async () => null, explicitDefaultChannel: async () => ({}) }));
vi.mock("../quota", () => ({ getDailyCap: async () => 3000 }));
vi.mock("../automationreserve", () => ({ automationReserve: async () => 0 }));
vi.mock("../broadcastpacing", async (orig) => {
  const real = await orig<typeof import("../broadcastpacing")>();
  return { ...real, pacingRoom: () => h.room, campaignSentToday: async () => h.sentToday, phonesMatching: async () => h.registered };
});

import { drainQueue } from "../campaign";
import { pacingOf, skipWhenOf, pacingRoom, nextWindowStart } from "../broadcastpacing";
const real = await vi.importActual<typeof import("../broadcastpacing")>("../broadcastpacing");

const P = { pacing: { perDay: 2000, windowStartHour: 10, windowEndHour: 20 } };
beforeEach(() => {
  h.audience = { mode: "tag", tag: "masterclass", ...P };
  h.claimed = Array.from({ length: 80 }, (_, i) => ({ id: `q${i}`, phone: `9199990000${String(i).padStart(2, "0")}`, fullName: "x" }));
  h.claimLimit = -1; h.sentTo = []; h.marked = []; h.sentToday = 0; h.room = { room: 2000, reason: null }; h.registered = new Set(); h.updated = [];
});

describe("reading the settings", () => {
  it("a sound pacing is read; a broken one is ignored, never guessed", () => {
    expect(pacingOf(P)).toEqual({ perDay: 2000, windowStartHour: 10, windowEndHour: 20 });
    expect(pacingOf({ pacing: { perDay: 500 } })).toEqual({ perDay: 500, windowStartHour: 0, windowEndHour: 24 });
    for (const bad of [{ pacing: { perDay: 0 } }, { pacing: { perDay: 2.5 } }, { pacing: { perDay: 100, windowStartHour: 20, windowEndHour: 10 } }, { mode: "all" }, null])
      expect(pacingOf(bad)).toBeNull();
  });
  it("skipWhen needs a plain field name and a value", () => {
    expect(skipWhenOf({ skipWhen: { key: "mc_session", value: "W014", label: "registered for W014" } })).toEqual({ key: "mc_session", value: "W014", label: "registered for W014" });
    expect(skipWhenOf({ skipWhen: { key: "a->>b", value: "x" } })).toBeNull();
    expect(skipWhenOf({ skipWhen: { key: "mc_session", value: "" } })).toBeNull();
  });
});

describe("how many may go now (IST)", () => {
  const p = { perDay: 2000, windowStartHour: 10, windowEndHour: 20 };
  const at = (ist: string) => new Date(`2026-11-28T${ist}:00+05:30`);
  it("none before 10 AM or from 8 PM, and it says when it resumes", () => {
    expect(real.pacingRoom(p, 0, at("09:59"))).toEqual({ room: 0, reason: "Sends between 10:00–20:00 IST only — resumes at 10:00 today." });
    expect(real.pacingRoom(p, 0, at("20:00"))).toEqual({ room: 0, reason: "Sends between 10:00–20:00 IST only — resumes at 10:00 tomorrow." });
  });
  it("in hours: what is left of today's 2,000", () => {
    expect(real.pacingRoom(p, 0, at("10:00"))).toEqual({ room: 2000, reason: null });
    expect(real.pacingRoom(p, 1950, at("15:00"))).toEqual({ room: 50, reason: null });
    expect(real.pacingRoom(p, 2000, at("15:00"))).toEqual({ room: 0, reason: "Today's 2,000 sent — resumes at 10:00 tomorrow." });
  });
  it("the next start is today's 10 AM before it, tomorrow's after", () => {
    expect(nextWindowStart(p, at("08:00")).toISOString()).toBe("2026-11-28T04:30:00.000Z");
    expect(nextWindowStart(p, at("12:00")).toISOString()).toBe("2026-11-29T04:30:00.000Z");
  });
  it("pacingRoom is the real one outside the drain tests", () => { expect(typeof pacingRoom).toBe("function"); });
});

describe("the drain keeps to it", () => {
  it("takes no more than what is left today", async () => {
    h.room = { room: 30, reason: null };
    await drainQueue("c1");
    expect(h.claimLimit).toBe(30);
    expect(h.sentTo).toHaveLength(30);
  });
  it("outside hours or with today's share sent: nothing is claimed, and the campaign says why", async () => {
    h.room = { room: 0, reason: "Today's 2,000 sent — resumes at 10:00 tomorrow." };
    const r = await drainQueue("c1");
    expect(h.claimLimit).toBe(-1);
    expect(h.sentTo).toEqual([]);
    expect(r.reason).toBe("Today's 2,000 sent — resumes at 10:00 tomorrow.");
    expect(h.updated.at(-1)?.errorSummary).toBe("100 queued. Today's 2,000 sent — resumes at 10:00 tomorrow.");
  });
  it("a broadcast without pacing sends as before", async () => {
    h.audience = { mode: "tag", tag: "masterclass" };
    h.room = { room: 0, reason: "should not be consulted" };
    await drainQueue("c1");
    expect(h.claimLimit).toBe(80);
  });
  it("someone who registered since it was queued is skipped, not sent to", async () => {
    h.audience = { ...(h.audience as object), skipWhen: { key: "mc_session", value: "W014", label: "registered for W014" } };
    h.claimed = h.claimed.slice(0, 3);
    h.registered = new Set([h.claimed[1].phone.slice(-10)]);
    const r = await drainQueue("c1");
    expect(h.sentTo).toEqual([h.claimed[0].phone, h.claimed[2].phone]);
    expect(h.marked).toContainEqual({ ids: ["q1"], status: "skipped" });
    expect(r.skippedNow).toBe(1);
  });
});

describe("wiring", () => {
  it("every read is the business's own", () => {
    const src = readFileSync(`${process.cwd()}/src/lib/broadcastpacing.ts`, "utf8");
    expect(src).toContain('ownRows(db().from("wa_send_log")');
    expect(src).toContain('ownRows(db().from("contacts")');
  });
  it("Meta's portfolio limit is read where the cap and the limits screen get the tier", () => {
    for (const f of ["src/lib/quota.ts", "src/app/api/admin/broadcast/limits/route.ts"]) {
      const src = readFileSync(`${process.cwd()}/${f}`, "utf8");
      expect(src).toContain("whatsapp_business_manager_messaging_limit");
    }
  });
});
