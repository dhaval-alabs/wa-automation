import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const h = vi.hoisted(() => ({
  setting: undefined as unknown,
  columnReady: true,
  priorBot: false,
  saved: [] as Record<string, unknown>[],
}));

vi.mock("../store", () => ({
  getSetting: async (_k: string, fallback: unknown) => h.setting ?? fallback,
  setSetting: async (_k: string, v: unknown) => { h.setting = v; },
  appendConvMessage: async (row: Record<string, unknown>) => { h.saved.push(row); return { id: "m1", createdAt: "2026-12-17T00:00:00.000Z" }; },
}));
vi.mock("../crmlookup", () => ({ crmLookupsReady: async () => h.columnReady }));
vi.mock("../supabase", () => ({
  db: () => ({ from: () => ({ select: () => {
    const q = { eq: () => q, limit: async () => ({ data: h.priorBot ? [{ id: "x" }] : [], error: null }) };
    return q;
  } }) }),
}));

const mod = await import("../aidisclosure");
const { parseAiDisclosure, validateAiDisclosure, disclosureLine, discloseBeforeFirstAnswer, DISCLOSURE_LINES } = mod;

beforeEach(() => { h.setting = undefined; h.columnReady = true; h.priorBot = false; h.saved = []; });

describe("the setting", () => {
  it("is on by default; only an explicit false turns it off", () => {
    expect(parseAiDisclosure(undefined)).toEqual({ enabled: true, text: null });
    expect(parseAiDisclosure({ enabled: "no" }).enabled).toBe(true);
    expect(parseAiDisclosure({ enabled: false }).enabled).toBe(false);
  });

  it("own wording must still say it's an AI, and stay short", () => {
    expect(validateAiDisclosure({ enabled: true, text: "Hi there! How can we help?" }).ok).toBe(false);
    expect(validateAiDisclosure({ enabled: true, text: "x".repeat(201) + " AI" }).ok).toBe(false);
    expect(validateAiDisclosure({ enabled: true, text: "This is our AI assistant." })).toEqual({ ok: true, value: { enabled: true, text: "This is our AI assistant." } });
    expect(validateAiDisclosure({ enabled: true, text: "مرحباً، هذا مساعد ذكاء اصطناعي" }).ok).toBe(true);
    expect(validateAiDisclosure({ enabled: false, text: "" })).toEqual({ ok: true, value: { enabled: false, text: null } });
    expect(validateAiDisclosure({ text: "AI" }).ok).toBe(false);
  });

  it("the default line is in the customer's language; own wording is sent as written", () => {
    const d = { enabled: true, text: null };
    expect(disclosureLine(d, "what are your timings?")).toBe(DISCLOSURE_LINES.en);
    expect(disclosureLine(d, "كم السعر؟")).toBe(DISCLOSURE_LINES.ar);
    expect(disclosureLine(d, "फीस कितनी है?")).toBe(DISCLOSURE_LINES.hi);
    expect(disclosureLine({ enabled: true, text: "Our AI here." }, "كم السعر؟")).toBe("Our AI here.");
    for (const l of Object.values(DISCLOSURE_LINES)) expect(l.length).toBeLessThan(200);
  });
});

describe("before the first answer", () => {
  const send = vi.fn(async () => ({ ok: true, id: "wamid.1" }));
  beforeEach(() => send.mockClear());

  it("sends the line once and keeps it in the chat", async () => {
    const r = await discloseBeforeFirstAnswer({ id: "c1", lastAiReplyAt: null, channelId: "ch" }, "hello", send);
    expect(send).toHaveBeenCalledWith(DISCLOSURE_LINES.en);
    expect(r?.body).toBe(DISCLOSURE_LINES.en);
    expect(h.saved[0]).toMatchObject({ conversationId: "c1", role: "assistant", source: "bot", body: DISCLOSURE_LINES.en, metaId: "wamid.1" });
  });

  it("never again once the AI has replied in that chat", async () => {
    expect(await discloseBeforeFirstAnswer({ id: "c1", lastAiReplyAt: "2026-12-17T00:00:00.000Z", channelId: null }, "hi", send)).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("before migration 0138: any earlier automatic message means already said — never repeated", async () => {
    h.columnReady = false;
    // The "is 0138 applied?" answer is kept for 10 minutes; step past it.
    const later = Date.now() + 11 * 60_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    h.priorBot = true;
    expect(await discloseBeforeFirstAnswer({ id: "c1", lastAiReplyAt: null, channelId: null }, "hi", send)).toBeNull();
    h.priorBot = false;
    expect(await discloseBeforeFirstAnswer({ id: "c1", lastAiReplyAt: null, channelId: null }, "hi", send)).not.toBeNull();
    clock.mockRestore();
  });

  it("off means off, and a failed send saves nothing and never throws", async () => {
    h.setting = { enabled: false, text: null };
    expect(await discloseBeforeFirstAnswer({ id: "c1", lastAiReplyAt: null, channelId: null }, "hi", send)).toBeNull();
    h.setting = undefined;
    const bad = vi.fn(async () => ({ ok: false }));
    expect(await discloseBeforeFirstAnswer({ id: "c1", lastAiReplyAt: null, channelId: null }, "hi", bad)).toBeNull();
    expect(h.saved).toHaveLength(0);
    const boom = vi.fn(async () => { throw new Error("network"); });
    await expect(discloseBeforeFirstAnswer({ id: "c1", lastAiReplyAt: null, channelId: null }, "hi", boom)).resolves.toBeNull();
  });
});

describe("every AI answer path says it first", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
  it("WhatsApp: before the cached/router answer and before the generated answer", () => {
    const src = read("src/lib/assistant.ts");
    expect(src.match(/await discloseFirst\(\);\n\s+const sent = await sendSmart\(/g)?.length).toBe(2);
  });
  for (const p of ["src/app/api/webhooks/instagram/route.ts", "src/app/api/webhooks/messenger/route.ts"]) {
    it(p, () => {
      const src = read(p);
      expect(src.indexOf("if (!commentId) await discloseBeforeFirstAnswer(")).toBeGreaterThan(-1);
      expect(src.indexOf("if (!commentId) await discloseBeforeFirstAnswer(")).toBeLessThan(src.indexOf("if (!(await deliver(r.reply))) return;"));
    });
  }
  it("web chat and the backstop", () => {
    expect(read("src/app/api/widget/message/route.ts")).toMatch(/const disclosed = await discloseBeforeFirstAnswer\(/);
    const b = read("src/lib/replybackstop.ts");
    expect(b.indexOf("await discloseBeforeFirstAnswer(")).toBeLessThan(b.indexOf("if (!(await deliver(platform, channel, conv, r.reply)))"));
  });
});
