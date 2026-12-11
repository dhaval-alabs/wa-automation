// Settings → AI, under the credits meter.
//
// 11 Dec 2026: MindBird.in saved its own Gemini key and still saw "0.1 AI
// credits used", with a line saying knowledge-base search and voice notes
// still use credits on your own key. Not true with a Gemini key: genai.ts runs
// every call, search and voice notes included, on the business's own Google
// key ("own"), and only Mindbird's key ("platform") is counted
// (ai_spend_record, 0129). The 0.1 was knowledge-base indexing from before the
// key was saved. That line is only true for an Anthropic or OpenAI key, where
// search and voice notes still need Gemini.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const page = readFileSync("src/app/admin/page.tsx", "utf8");

describe("what the credits meter says on your own key", () => {
  it("with your own Gemini key, says nothing uses credits and where any shown came from", () => {
    expect(page).toContain("info.keys.gemini");
    expect(page).toContain("Everything runs on your own Google key, so nothing uses credits.");
    expect(page).toContain("were used while you were on Mindbird AI");
  });

  it("keeps the search-and-voice-notes line for an Anthropic or OpenAI key only", () => {
    const i = page.indexOf("only knowledge-base search and voice notes use credits");
    expect(i).toBeGreaterThan(-1);
    // the Gemini-key sentence is chosen before it
    expect(page.lastIndexOf("info.keys.gemini", i)).toBeGreaterThan(page.lastIndexOf("onCredits ?", i));
  });

  it("the SQL still counts only Mindbird's own key", () => {
    const sql = readFileSync("supabase/migrations/0129_ai_credits.sql", "utf8");
    expect(sql).toMatch(/if p_key_source = 'platform' then\s+insert into wa_ai_usage/);
  });
});
