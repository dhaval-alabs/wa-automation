import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isOptOutWord, isRestartWord, isOptInReply, optLang, optReply, normalise } from "../optwords";

describe("stop words, in English, Arabic and Hindi", () => {
  it("English works as before", () => {
    for (const t of ["stop", "STOP", " Stop ", "unsubscribe", "cancel", "opt out", "Opt-Out", "optout", "stop."]) expect(isOptOutWord(t), t).toBe(true);
  });

  it("Arabic, however the hamza or vowels are written", () => {
    for (const t of ["إيقاف", "ايقاف", "أوقف", "توقف", "قف", "إلغاء", "الغاء", "إلغاء الاشتراك", "الغاء الاشتراك", "لا ترسل", "إيقافـ", "إيقاف!"]) {
      expect(isOptOutWord(t), t).toBe(true);
    }
  });

  it("Hindi in Devanagari and in Latin letters", () => {
    for (const t of ["बंद", "बन्द", "बंद करो", "बंद करें।", "रोको", "मत भेजो", "मैसेज मत भेजो", "सदस्यता रद्द करें", "band karo", "Bandh Karo", "mat bhejo", "message mat bhejo"]) {
      expect(isOptOutWord(t), t).toBe(true);
    }
  });

  it("never fires inside a sentence or on a question: an opted-out person is ignored", () => {
    for (const t of [
      "please stop calling me, I will come tomorrow", "how do I stop?", "stop?", "can I cancel my order", "band",
      "the bus stop", "لا ترسل لي السعر؟", "ما هو موعد التوقف", "दुकान कब बंद होती है", "band kab hoga", "",
    ]) expect(isOptOutWord(t), t).toBe(false);
  });
});

describe("starting again, and consent", () => {
  it("restart words undo a stop in all three languages", () => {
    for (const t of ["start", "START", "unstop", "subscribe", "opt in", "ابدأ", "ابدا", "استئناف", "शुरू", "शुरू करो", "shuru karo"]) {
      expect(isRestartWord(t), t).toBe(true);
    }
    expect(isRestartWord("start the course tomorrow")).toBe(false);
  });

  it("consent is narrow: an Opt-In tap or the same words, never start, yes or a question", () => {
    for (const t of ["Opt-In", "opt in", "Subscribe", "اشتراك", "اشترك", "सब्सक्राइब", "सदस्यता लें"]) expect(isOptInReply(t), t).toBe(true);
    for (const t of ["start", "ابدأ", "शुरू", "yes", "ok", "how do I opt in?", "opt in later"]) expect(isOptInReply(t), t).toBe(false);
  });
});

describe("answers in the language the person used", () => {
  it("picks the language from the script", () => {
    expect(optLang("إيقاف")).toBe("ar");
    expect(optLang("बंद करो")).toBe("hi");
    expect(optLang("band karo")).toBe("en");
    expect(optLang("STOP")).toBe("en");
  });

  it("each confirmation names a word that works to undo or redo it", () => {
    expect(optReply("stopped", "STOP")).toMatch(/Reply START/);
    expect(isRestartWord("ابدأ")).toBe(true);
    expect(optReply("stopped", "إيقاف")).toContain("ابدأ");
    expect(optReply("stopped", "बंद")).toContain("शुरू");
    expect(optReply("restarted", "ابدأ")).toContain("إيقاف");
    expect(isOptOutWord("إيقاف")).toBe(true);
    expect(optReply("optedIn", "सब्सक्राइब")).toContain("बंद");
  });

  it("normalise only cleans; it never strips a question mark", () => {
    expect(normalise("  STOP!! ")).toBe("stop");
    expect(normalise("stop?")).toBe("stop?");
  });
});

describe("every channel uses the shared list", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
  for (const ch of ["whatsapp", "instagram", "messenger"]) {
    it(ch, () => {
      const src = read(`src/app/api/webhooks/${ch}/route.ts`);
      expect(src).toMatch(/if \(isOptOutWord\(text\)\)/);
      expect(src).not.toMatch(/const OPTOUT_RE/);
    });
  }
  it("WhatsApp confirms in the person's language", () => {
    const src = read("src/app/api/webhooks/whatsapp/route.ts");
    for (const k of ["stopped", "restarted", "optedIn"]) expect(src).toContain(`optReply("${k}", text)`);
  });
});
