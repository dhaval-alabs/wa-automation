// Backend audit, 9 Dec 2026 (WABA-003, WABA-005, WABA-010).
//
// sendCampaign used to stop after five failures in a row and say nothing about
// the people it never reached, so the drain marked the whole chunk "sent" and
// they were lost. It also read an unreadable opt-out list as "nobody opted
// out", and kept spending recipients on a dead token or a rate limit.
//
// Now it says how many it got through (`attempted`) and why it stopped
// (`stopped`), stops at once on a whole-account error without blaming the
// person it was on, and holds everyone back when it cannot read the opt-outs.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const logged: { phone: string; status: string; errorDetail?: string }[] = [];
const insertLog = vi.fn(async (rows: { phone: string; status: string; errorDetail?: string }[]) => { logged.push(...rows); });
const optoutSet = vi.fn(async () => new Set<string>());
const fakeDb = {
  from() {
    return {
      select() { return { eq() { return { maybeSingle: async () => ({ data: { category: "UTILITY" }, error: null }) }; } }; },
      upsert() { return { then: (ok: () => void) => { ok(); } }; },
    };
  },
};
vi.mock("../store", () => ({ insertLog, optoutSet }));
vi.mock("../audience", () => ({ consentMissing: async () => new Set<string>() }));
vi.mock("../supabase", () => ({ db: () => fakeDb }));
vi.mock("../links", () => ({ getTrackedUrls: async () => [], mintLinks: async () => [] }));
vi.mock("../leadsquared", () => ({ enqueueCrmSyncBatch: async () => undefined }));

const { sendCampaign } = await import("../whatsapp");

// What Meta answers for each recipient, by phone. Unlisted = accepted.
let answer: Record<string, { status: number; body: unknown }> = {};
const sentTo: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  logged.length = 0;
  sentTo.length = 0;
  answer = {};
  optoutSet.mockImplementation(async () => new Set<string>());
  process.env.META_WA_ACCESS_TOKEN = "tok";
  process.env.META_WA_PHONE_NUMBER_ID = "pnid";
  process.env.META_WA_WABA_ID = "waba";
  let n = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: { body?: string }) => {
    if (String(url).includes("message_templates")) {
      return { ok: true, status: 200, json: async () => ({ data: [{ name: "offer", language: "en", category: "UTILITY", components: [{ type: "BODY", text: "Hi" }] }] }) } as unknown as Response;
    }
    const to = JSON.parse(init?.body ?? "{}").to as string;
    sentTo.push(to);
    const a = answer[to];
    if (a) return { ok: a.status < 400, status: a.status, json: async () => a.body } as unknown as Response;
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: `wamid.${++n}` }] }) } as unknown as Response;
  }));
});
afterEach(() => vi.unstubAllGlobals());

const people = (n: number) => Array.from({ length: n }, (_, i) => ({ phone: `9198000000${String(i + 1).padStart(2, "0")}`, fullName: "A" }));
const send = (n: number) => sendCampaign({ campaignId: "c1", templateName: "offer", languageCode: "en", variables: [], recipients: people(n) });

describe("five failures in a row: the rest are reported as not attempted", () => {
  it("attempted counts only the people it actually reached", async () => {
    for (const p of people(5)) answer[p.phone] = { status: 400, body: { error: { message: "bad", code: 132000 } } };
    const r = await send(8);
    expect(sentTo).toHaveLength(5);
    expect(r.attempted).toBe(5);
    expect(r.stopped).toMatch(/5 failures in a row/i);
    expect(logged).toHaveLength(5);
  });

  it("a full run reports every recipient as attempted", async () => {
    const r = await send(3);
    expect(r.attempted).toBe(3);
    expect(r.stopped).toBeUndefined();
  });
});

describe("whole-account errors stop at once (WABA-010)", () => {
  for (const [code, label] of [[190, "token"], [130429, "rate limit"], [80007, "rate limit"], [4, "app rate limit"]] as const) {
    it(`Meta ${code} (${label}) stops on the first one and does not blame that person`, async () => {
      answer[people(3)[1].phone] = { status: 400, body: { error: { message: `err ${code}`, code } } };
      const r = await send(5);
      expect(sentTo).toHaveLength(2);
      // Person 1 went out; person 2 hit the account-wide error and is not theirs to carry.
      expect(r.attempted).toBe(1);
      expect(r.failedCount).toBe(0);
      expect(logged.map(l => l.status)).toEqual(["sent"]);
      expect(r.stopped).toBeTruthy();
    });
  }
});

describe("unreadable opt-out list holds everyone back (WABA-005)", () => {
  it("skips every recipient with the reason and sends nothing", async () => {
    optoutSet.mockImplementation(async () => { throw new Error("db down"); });
    const r = await send(3);
    expect(sentTo).toHaveLength(0);
    expect(r.skippedCount).toBe(3);
    expect(r.attempted).toBe(3);
    expect(logged.every(l => l.status === "skipped" && /opt-out check failed/.test(l.errorDetail ?? ""))).toBe(true);
  });
});
