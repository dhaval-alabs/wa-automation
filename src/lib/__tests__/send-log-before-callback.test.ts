// A message showed "Sent" in the portal and never arrived, with no reason
// given (7 Dec 2026 test broadcast, 2 of 6 people).
//
// sendCampaign kept every row in memory and saved the batch once, AFTER the
// last message. Each send takes about a second, so Meta's "failed" callback
// for an early recipient (131049, the marketing limit, arrives in ~1 s) found
// no row yet, updated nothing, and was gone for good: the row was then saved
// as "sent" and stayed that way. Across the previous 30 days 49.6% of the
// messages Meta accepted were still "sent" a day later.
//
// Now each row is saved the moment its send returns, and a "failed" callback
// that still finds no row is tried again a few seconds later.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";

const order: string[] = [];
const insertLog = vi.fn(async (rows: { phone: string }[]) => { order.push(`log:${rows.map(r => r.phone).join(",")}`); });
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

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  process.env.META_WA_ACCESS_TOKEN = "tok";
  process.env.META_WA_PHONE_NUMBER_ID = "pnid";
  process.env.META_WA_WABA_ID = "waba";
  let n = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: { body?: string }) => {
    if (String(url).includes("message_templates")) {
      return { ok: true, status: 200, json: async () => ({ data: [{ name: "offer", language: "en", category: "UTILITY", components: [{ type: "BODY", text: "Hi" }] }] }) } as unknown as Response;
    }
    const to = JSON.parse(init?.body ?? "{}").to;
    order.push(`send:${to}`);
    if (to === "919800000002") return { ok: false, status: 400, json: async () => ({ error: { message: "bad" } }) } as unknown as Response;
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: `wamid.${++n}` }] }) } as unknown as Response;
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("each send is on record before the next one goes out", () => {
  it("row saved straight after its own send, for sent and failed alike", async () => {
    const r = await sendCampaign({
      campaignId: "c1", templateName: "offer", languageCode: "en", variables: [],
      recipients: ["919800000001", "919800000002", "919800000003"].map(phone => ({ phone, fullName: "A" })),
    });
    expect(r.sentCount).toBe(2);
    expect(order).toEqual([
      "send:919800000001", "log:919800000001",
      "send:919800000002", "log:919800000002",
      "send:919800000003", "log:919800000003",
    ]);
  });
});

describe("wiring", () => {
  const store = readFileSync(`${process.cwd()}/src/lib/store.ts`, "utf8");
  const hook = readFileSync(`${process.cwd()}/src/app/api/webhooks/whatsapp/route.ts`, "utf8");
  const wa = readFileSync(`${process.cwd()}/src/lib/whatsapp.ts`, "utf8");
  it("the batch is no longer saved in one go at the end", () => {
    expect(wa).not.toContain("await insertLog(log).catch(() => undefined);");
  });
  it("a status update says whether it found the row", () => {
    expect(store).toMatch(/export async function updateLogByMessageId\([^)]*\): Promise<boolean>/);
  });
  it("a failed callback that found no row is tried again a few seconds later", () => {
    expect(hook).toContain('const matched = await updateLogByMessageId(id, "failed", at, String(reason));');
    expect(hook).toContain("if (!matched) after(async () => {");
    expect(hook).toContain("FAILED_RETRY_MS");
  });
});
