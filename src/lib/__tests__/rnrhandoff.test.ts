// Carrying out a tap: stop the drip, opt out if asked, raise the task.
//
// The ordering is the part that matters. Every CRM call in here can fail, and
// none of those failures may prevent the drip stopping — continuing to message
// somebody who just answered is the thing this exists to prevent.
import { describe, it, expect, vi, beforeEach } from "vitest";

let stopped = 0;
let stopThrows = false;
let optoutThrows = false;
let leadId: string | null = "L1";
let taskOk = true;
const calls: string[] = [];

vi.mock("@/lib/sequences", () => ({
  stopAllEnrollments: async (phone: string) => {
    calls.push(`stop:${phone}`);
    if (stopThrows) throw new Error("db down");
    return stopped;
  },
}));
vi.mock("@/lib/store", () => ({
  addOptout: async (phone: string) => {
    calls.push(`optout:${phone}`);
    if (optoutThrows) throw new Error("db down");
  },
}));
let fieldOk = true;
vi.mock("@/lib/leadsquared", () => ({
  ensureLead: async () => { calls.push("ensureLead"); return leadId; },
  setLeadField: async (_id: string, attr: string, value: string) => {
    calls.push(`field:${attr}=${value.slice(0, 40)}`); return fieldOk;
  },
  createLeadTask: async (_id: string, p: { name: string; dueDate?: string }) => {
    calls.push(`task:${p.name}`); return taskOk;
  },
  pushWaActivity: async () => { calls.push("activity"); },
}));

import { handleLeadResponse } from "@/lib/rnrhandoff";

beforeEach(() => {
  calls.length = 0;
  stopped = 2; stopThrows = false; optoutThrows = false; leadId = "L1"; taskOk = true; fieldOk = true;
  delete process.env.LSQ_RNR_RESPONSE_FIELD;
});

describe("stopping comes first", () => {
  it("stops the drip before touching the CRM", async () => {
    await handleLeadResponse("919000000001", "Yes, call me now");
    expect(calls[0]).toBe("stop:919000000001");
    expect(calls.indexOf("stop:919000000001")).toBeLessThan(calls.indexOf("ensureLead"));
  });

  it("reports how many journeys were stopped", async () => {
    stopped = 3;
    expect((await handleLeadResponse("91900", "Call me")).stopped).toBe(3);
  });

  it("a CRM failure does not undo the stop", async () => {
    leadId = null;                                   // CRM cannot find the lead
    const r = await handleLeadResponse("91900", "Yes, call me now");
    expect(r.stopped).toBe(2);
    expect(r.taskCreated).toBe(false);
  });

  it("a stop failure is swallowed, not thrown — a retry would redeliver", async () => {
    stopThrows = true;
    const r = await handleLeadResponse("91900", "Yes, call me now");
    expect(r.stopped).toBe(0);
    // and the handoff still tried the rest
    expect(calls).toContain("ensureLead");
  });
});

describe("Close my enquiry", () => {
  it("opts the lead out", async () => {
    const r = await handleLeadResponse("919000000002", "Close my enquiry");
    expect(r.optedOut).toBe(true);
    expect(calls).toContain("optout:919000000002");
  });

  it("raises no task — there is nothing for a human to chase", async () => {
    await handleLeadResponse("91900", "Close my enquiry");
    expect(calls.some(c => c.startsWith("task:"))).toBe(false);
  });

  it("an opt-out write failure is reported, not thrown", async () => {
    optoutThrows = true;
    const r = await handleLeadResponse("91900", "Close my enquiry");
    expect(r.optedOut).toBe(false);
  });
});

describe("tasks reach a counsellor", () => {
  it("'Yes, call me now' raises a call-now task", async () => {
    await handleLeadResponse("91900", "Yes, call me now");
    expect(calls.some(c => c.startsWith("task:Call now"))).toBe(true);
  });

  it("a typed question raises a callback task too", async () => {
    await handleLeadResponse("91900", "what are the fees?");
    expect(calls.some(c => c.includes("WhatsApp reply"))).toBe(true);
  });

  it("a slot tap names the slot in the task", async () => {
    await handleLeadResponse("91900", "Call me tomorrow");
    expect(calls.some(c => c.includes("tomorrow"))).toBe(true);
  });

  it("no task is attempted when the CRM has no lead id", async () => {
    leadId = null;
    await handleLeadResponse("91900", "Yes, call me now");
    expect(calls.some(c => c.startsWith("task:"))).toBe(false);
  });
});

describe("the timeline is always written", () => {
  it("for a tap", async () => {
    await handleLeadResponse("91900", "Just exploring");
    expect(calls).toContain("activity");
  });

  it("for an opt-out, where there is no task", async () => {
    await handleLeadResponse("91900", "Close my enquiry");
    expect(calls).toContain("activity");
  });
});

// ── The wiring ──────────────────────────────────────────────────────────────
//
// The helper being correct is worth nothing if the webhook never calls it, or
// calls it in the wrong place. Source-level because driving the whole webhook
// would need Meta signatures, a channel and a database.
describe("the inbound webhook calls it, in the right order", () => {
  const RAW = require("fs").readFileSync(
    require("path").join(process.cwd(), "src/app/api/webhooks/whatsapp/route.ts"), "utf-8",
  ) as string;
  // Import lines are stripped before any ordering check. Without that, an
  // `import { matchKeywordSequence }` at the top of the file counts as the
  // keyword router "running" on line 16 and every ordering assertion passes
  // or fails for the wrong reason — which is exactly what happened first.
  const SRC = RAW.split("\n").filter(l => !/^\s*import\b/.test(l)).join("\n");

  it("calls handleLeadResponse", () => {
    expect(SRC).toContain("handleLeadResponse(from, text, { channel })");
  });

  it("awaits it — a floating promise in a lambda may never run", () => {
    expect(SRC).toMatch(/await handleLeadResponse\(/);
  });

  it("runs AFTER the opt-out gate, so STOP is still handled as STOP", () => {
    const optout = SRC.indexOf("OPTOUT_RE.test(text)");
    const handoff = SRC.indexOf("handleLeadResponse(from, text, { channel })");
    expect(optout).toBeGreaterThan(-1);
    expect(handoff).toBeGreaterThan(optout);
  });

  it("runs BEFORE the lead is handed to the bot or a flow", () => {
    // A person who answered a nurture belongs to a human, not to the bot
    // replying over the top of them.
    const handoff = SRC.indexOf("handleLeadResponse(from, text, { channel })");
    for (const later of ["matchKeywordSequence(", "runFlow(", "assistantReply("]) {
      const i = SRC.indexOf(later);
      if (i > -1) expect(handoff, `${later} should come after the handoff`).toBeLessThan(i);
    }
  });
});


// ── The dedicated LeadSquared response field ────────────────────────────────
//
// Agreed 29 September: drip responses go in their own field, kept apart from
// the ordinary WhatsApp chat log, so a workflow can fire on it alone. The
// schema name comes from their instance, so it is configured rather than
// hardcoded — and a wrong attribute returns HTTP 200 with nothing changed,
// which is why an unset field skips the write instead of guessing one.
describe("the drip-response field", () => {
  it("is not written when no field is configured", async () => {
    const r = await handleLeadResponse("91900", "Yes, call me now");
    expect(r.fieldWritten).toBe(false);
    expect(calls.some(c => c.startsWith("field:"))).toBe(false);
  });

  it("is written when configured", async () => {
    process.env.LSQ_RNR_RESPONSE_FIELD = "mx_RNR_Response";
    const r = await handleLeadResponse("91900", "Yes, call me now");
    expect(r.fieldWritten).toBe(true);
    expect(calls.some(c => c.startsWith("field:mx_RNR_Response="))).toBe(true);
  });

  it("carries what the lead actually asked for", async () => {
    process.env.LSQ_RNR_RESPONSE_FIELD = "mx_RNR_Response";
    await handleLeadResponse("91900", "Call me tomorrow");
    expect(calls.find(c => c.startsWith("field:"))).toMatch(/tomorrow/);
  });

  it("is written for a TYPED reply too, not only a tap", async () => {
    process.env.LSQ_RNR_RESPONSE_FIELD = "mx_RNR_Response";
    await handleLeadResponse("91900", "what are the fees?");
    expect(calls.find(c => c.startsWith("field:"))).toMatch(/fees/);
  });

  it("is written BEFORE the task — the workflow keys off the field", async () => {
    process.env.LSQ_RNR_RESPONSE_FIELD = "mx_RNR_Response";
    await handleLeadResponse("91900", "Yes, call me now");
    const f = calls.findIndex(c => c.startsWith("field:"));
    const t = calls.findIndex(c => c.startsWith("task:"));
    expect(f).toBeGreaterThan(-1);
    expect(t).toBeGreaterThan(-1);
    expect(f).toBeLessThan(t);
  });

  it("is still written for Close my enquiry, which raises no task", async () => {
    process.env.LSQ_RNR_RESPONSE_FIELD = "mx_RNR_Response";
    const r = await handleLeadResponse("91900", "Close my enquiry");
    expect(r.fieldWritten).toBe(true);
    expect(calls.some(c => c.startsWith("task:"))).toBe(false);
  });

  it("a failed field write does not stop the task being raised", async () => {
    process.env.LSQ_RNR_RESPONSE_FIELD = "mx_RNR_Response";
    fieldOk = false;
    const r = await handleLeadResponse("91900", "Yes, call me now");
    expect(r.fieldWritten).toBe(false);
    expect(r.taskCreated).toBe(true);
  });
});
