// A bare ten-digit number must not become an enrolment key.
//
// What happened on 1 October: "8368872108" was typed into the test-enrol box,
// and the journey half-worked in the worst possible way. WhatsApp accepted
// the sends so messages genuinely arrived, but every lookup keyed on the
// phone missed the contact stored as "918368872108" — the drip log wrote
// nowhere, nothing reached Live Chat, and the contact record showed no trace
// of five messages that had just gone out. No error was raised anywhere.
//
// Normalising in the eleven callers means normalising in ten of them, so it
// happens inside enroll() and these tests pin it there.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  seq: {} as Record<string, unknown>,
  upserted: [] as Record<string, unknown>[],
  queriedPhones: [] as string[],
}));

const STEPS = [{ id: "st1", step_index: 0, delay_minutes: 0, action: { type: "text", text: "hi" }, audience: null }];

vi.mock("../supabase", () => {
  const chain = (table: string) => {
    const o: Record<string, unknown> = {
      select: () => o, order: () => o, limit: () => o, neq: () => o, update: () => o,
      eq: (col: string, val: unknown) => { if (col === "phone") h.queriedPhones.push(String(val)); return o; },
      upsert: async (row: Record<string, unknown>) => { h.upserted.push(row); return { data: null, error: null }; },
      single: async () => ({ data: h.seq, error: null }),
      maybeSingle: async () => ({ data: h.seq, error: null }),
      then: (res: (v: unknown) => unknown) =>
        Promise.resolve({ data: table === "wa_sequence_steps" ? STEPS : [], error: null }).then(res),
    };
    return o;
  };
  return { db: () => ({ from: (t: string) => chain(t) }) };
});

vi.mock("../store", () => ({
  getConversationByPhone: async () => null,
  getOrCreateConversation: async () => ({ id: "c1" }),
  getContactByPhoneLoose: async () => null,
  countAutomatedSends: async () => 0,
  markNumberNotOnWhatsApp: async () => true,
  appendConvMessage: async () => ({ id: "m1", createdAt: "" }),
}));
vi.mock("../leadsquared", () => ({ pushWaActivity: async () => undefined }));
vi.mock("../lanes", () => ({
  leadLane: async () => "sales", laneAllows: () => true, isLane: () => false, isAidaStage: () => false,
}));

import { enroll } from "../sequences";

const phoneOf = () => String(h.upserted[0]?.phone ?? "");

beforeEach(() => {
  h.seq = { id: "s1", name: "RNR nurture", platform: "whatsapp", skip_if_recent_reply_days: null, max_per_day: null };
  h.upserted = [];
  h.queriedPhones = [];
});

describe("the number a journey is keyed on", () => {
  it("gains the country code when a bare ten-digit is passed", async () => {
    const r = await enroll("s1", { phone: "8368872108" });
    expect(r.enrolled).toBe(true);
    expect(phoneOf()).toBe("918368872108");
  });

  it("leaves an already-prefixed number alone", async () => {
    await enroll("s1", { phone: "918368872108" });
    expect(phoneOf()).toBe("918368872108");
  });

  it("strips the punctuation LeadSquared sends", async () => {
    await enroll("s1", { phone: "+91-8368872108" });
    expect(phoneOf()).toBe("918368872108");
  });

  it("drops a trunk zero rather than treating it as part of the number", async () => {
    await enroll("s1", { phone: "08368872108" });
    expect(phoneOf()).toBe("918368872108");
  });

  it("refuses a number with nothing in it instead of enrolling an empty key", async () => {
    const r = await enroll("s1", { phone: "   " });
    expect(r.enrolled).toBe(false);
    expect(r.reason).toMatch(/no usable number/);
    expect(h.upserted).toHaveLength(0);
  });

  it("leaves an Instagram id completely alone — it is not a phone", async () => {
    // A ten-digit IGSID prefixed with 91 would address nobody.
    h.seq = { ...h.seq, platform: "instagram" };
    await enroll("s1", { phone: "1784512390", platform: "instagram" });
    expect(phoneOf()).toBe("1784512390");
  });

  it("uses the normalised number for the GUARD lookups too, not just the write", async () => {
    // The point of the fix: if the duplicate-journey and prior-enrolment
    // checks ran on the raw number they would miss the lead's real rows and
    // happily enrol them a second time.
    await enroll("s1", { phone: "8368872108" });
    expect(h.queriedPhones.length).toBeGreaterThan(0);
    expect(h.queriedPhones.every(p => p === "918368872108")).toBe(true);
  });
});
