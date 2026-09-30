// Two reasons not to start a journey, both of which the RNR brief asks for
// and neither of which stop_on_reply can catch.
//
//   "One active sequence per lead."
//   "Tapped A or B but still RNR → skip the sequence. Counsellor chats instead."
//
// The second is the subtle one. stop_on_reply compares an inbound against the
// enrolment's own updated_at, so a reply that happened BEFORE the journey
// began is invisible to it — and under the agreed plan that is exactly when
// it happens: the counsellor messages from their own line on day 1 and 2, and
// only then does the stage move to Not Reachable.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  seq: {} as Record<string, unknown>,
  otherActive: null as { sequence_id: string } | null,
  priorStatus: null as string | null,
  lastInboundAt: null as string | null,
  upserted: 0,
}));

const STEPS = [{ id: "st1", step_index: 0, delay_minutes: 0, action: { type: "text", text: "hi" }, audience: null }];

vi.mock("../supabase", () => {
  const chain = (table: string) => {
    // `.neq` is used by exactly one query — "is this lead on another
    // journey" — so it tells the two enrolment reads apart.
    let other = false;
    const rows = () => {
      if (table === "wa_sequence_steps") return STEPS;
      if (table === "wa_sequence_enrollments") {
        if (other) return h.otherActive ? [h.otherActive] : [];
        return h.priorStatus ? [{ status: h.priorStatus }] : [];
      }
      return [];
    };
    const o: Record<string, unknown> = {
      select: () => o, eq: () => o, order: () => o, limit: () => o,
      neq: () => { other = true; return o; },
      update: () => o,
      upsert: async () => { h.upserted++; return { data: null, error: null }; },
      single: async () => ({ data: h.seq, error: null }),
      maybeSingle: async () => ({ data: h.seq, error: null }),
      then: (res: (v: unknown) => unknown) =>
        Promise.resolve({ data: rows(), error: null, count: rows().length }).then(res),
    };
    return o;
  };
  return { db: () => ({ from: (t: string) => chain(t) }) };
});

vi.mock("../store", () => ({
  getConversationByPhone: async () => ({ id: "c1", lastInboundAt: h.lastInboundAt, botEnabled: true, status: "active" }),
  getOrCreateConversation: async () => ({ id: "c1" }),
  getContactByPhoneLoose: async () => null,
  countAutomatedSends: async () => 0,
  markNumberNotOnWhatsApp: async () => true,
  appendConvMessage: async () => ({ id: "m1", createdAt: "" }),
}));
vi.mock("../leadsquared", () => ({ pushWaActivity: async () => undefined }));
vi.mock("../lanes", () => ({
  leadLane: async () => "sales", laneAllows: () => true,
  isLane: () => false, isAidaStage: () => false,
}));

import { enroll } from "../sequences";

const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60_000).toISOString();

beforeEach(() => {
  h.seq = { id: "s1", name: "RNR nurture", platform: "whatsapp", skip_if_recent_reply_days: null, max_per_day: null };
  h.otherActive = null;
  h.priorStatus = null;
  h.lastInboundAt = null;
  h.upserted = 0;
});

describe("one journey at a time", () => {
  it("refuses a lead who is already on a different active journey", async () => {
    h.otherActive = { sequence_id: "s2" };

    const r = await enroll("s1", { phone: "919000000001" });

    expect(r.enrolled).toBe(false);
    expect(r.reason).toMatch(/one journey at a time/);
    expect(h.upserted).toBe(0);
  });

  it("enrols when the lead is on nothing else", async () => {
    const r = await enroll("s1", { phone: "919000000001" });
    expect(r.enrolled).toBe(true);
    expect(h.upserted).toBe(1);
  });

  it("allowConcurrent overrides it, for a genuinely parallel series", async () => {
    h.otherActive = { sequence_id: "s2" };

    const r = await enroll("s1", { phone: "919000000001", allowConcurrent: true });

    expect(r.enrolled).toBe(true);
  });

  it("names the journey the lead is already on, so the refusal is actionable", async () => {
    h.otherActive = { sequence_id: "s2" };
    const r = await enroll("s1", { phone: "919000000001" });
    expect(r.reason).toContain("RNR nurture");
  });
});

describe("do not drip at somebody mid-conversation", () => {
  it("refuses when the lead wrote to us inside the window", async () => {
    h.seq = { ...h.seq, skip_if_recent_reply_days: 3 };
    h.lastInboundAt = daysAgo(1);

    const r = await enroll("s1", { phone: "919000000001" });

    expect(r.enrolled).toBe(false);
    expect(r.reason).toMatch(/within the last 3 days/);
    expect(h.upserted).toBe(0);
  });

  it("enrols when the last reply is older than the window", async () => {
    // An enquiry four months ago is not a live conversation. The rule is
    // days precisely so that "has this lead ever written" is not the test.
    h.seq = { ...h.seq, skip_if_recent_reply_days: 3 };
    h.lastInboundAt = daysAgo(120);

    expect((await enroll("s1", { phone: "919000000001" })).enrolled).toBe(true);
  });

  it("enrols a lead who has never written at all — the audience this exists for", async () => {
    h.seq = { ...h.seq, skip_if_recent_reply_days: 3 };
    h.lastInboundAt = null;

    expect((await enroll("s1", { phone: "919000000001" })).enrolled).toBe(true);
  });

  it("is OFF unless the sequence asks for it", async () => {
    // Null means every sequence that existed before 0103 behaves identically.
    h.seq = { ...h.seq, skip_if_recent_reply_days: null };
    h.lastInboundAt = daysAgo(0);

    expect((await enroll("s1", { phone: "919000000001" })).enrolled).toBe(true);
  });

  it("counts days, not calendar dates — 3 days means 72 hours", async () => {
    h.seq = { ...h.seq, skip_if_recent_reply_days: 3 };
    h.lastInboundAt = daysAgo(2.9);
    expect((await enroll("s1", { phone: "919000000001" })).enrolled).toBe(false);

    h.lastInboundAt = daysAgo(3.1);
    expect((await enroll("s1", { phone: "919000000001" })).enrolled).toBe(true);
  });

  it("says days in the singular when it is one", async () => {
    h.seq = { ...h.seq, skip_if_recent_reply_days: 1 };
    h.lastInboundAt = daysAgo(0.5);
    expect((await enroll("s1", { phone: "919000000001" })).reason).toMatch(/last 1 day —/);
  });
});
