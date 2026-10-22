import { describe, it, expect, vi, beforeEach } from "vitest";

// Turning a follow-up into a question that stands on its own.
//
// retrievalQuery() spots follow-ups with English patterns ("and the duration?",
// "fees?"), so a Hinglish follow-up — "iski fees kitni hai?" — fell through and
// was searched as written: fees, of no course in particular. The same raw
// message keyed the shared answer cache, so one lead's "fees?" could be served
// another course's fee answer.
//
// standaloneQuestion() asks a cheap model to fill in the subject from the
// earlier turns, and falls back to retrievalQuery() whenever it does not run or
// does not come back with something usable.

vi.mock("@/lib/supabase", () => ({ db: () => { throw new Error("db() should not be called"); } }));
const gen = vi.fn();
vi.mock("@/lib/genai", () => ({ genai: async () => ({ models: { generateContent: gen } }) }));
const retrieve = vi.fn();
vi.mock("@/lib/kb", async (orig) => ({ ...(await orig<typeof import("@/lib/kb")>()), retrieve: (...args: unknown[]) => retrieve(...args) }));

const { standaloneQuestion, retrievalQuery, retrieveForReply } = await import("@/lib/llm");

const u = (body: string) => ({ role: "user" as const, body });
const a = (body: string) => ({ role: "assistant" as const, body });
const replies = (text: string) => gen.mockResolvedValue({ text });

beforeEach(() => { gen.mockReset(); retrieve.mockReset(); });

describe("standaloneQuestion", () => {
  it("fills in the subject of a Hinglish follow-up", async () => {
    replies("What are the fees for the Data Science course?");
    const h = [u("Tell me about the Data Science course"), a("Sure…"), u("iski fees kitni hai?")];
    expect(await standaloneQuestion(h)).toBe("What are the fees for the Data Science course?");
    // The model must see the earlier turn it is resolving against.
    expect(JSON.stringify(gen.mock.calls[0][0])).toContain("Data Science course");
  });

  it("does not call the model for a first message", async () => {
    expect(await standaloneQuestion([u("fees?")])).toBe("fees?");
    expect(gen).not.toHaveBeenCalled();
  });

  it("does not call the model for a long message that carries its own subject", async () => {
    const h = [u("hi"), a("Hello!"), u("What is the duration of the Generative AI course and is it online?")];
    expect(await standaloneQuestion(h)).toBe("What is the duration of the Generative AI course and is it online?");
    expect(gen).not.toHaveBeenCalled();
  });

  it("never rewrites an acknowledgement into a question nobody asked", async () => {
    // A model asked to "complete" "ok thanks" can invent "What are the fees…?",
    // which the cache would then answer.
    replies("What are the fees for the Data Science course?");
    for (const msg of ["ok thanks", "thank you", "hi", "??"]) {
      const h = [u("Tell me about the Data Science course"), a("Sure…"), u(msg)];
      await standaloneQuestion(h);
    }
    expect(gen).not.toHaveBeenCalled();
  });

  it("falls back to the pattern-based query when the model fails", async () => {
    gen.mockRejectedValue(new Error("429"));
    const h = [u("data science course details"), a("…"), u("and the duration?")];
    expect(await standaloneQuestion(h)).toBe(retrievalQuery(h));
  });

  it("falls back when the model returns nothing usable", async () => {
    const h = [u("data science course details"), a("…"), u("and the duration?")];
    for (const junk of ["", "   ", "line one\nline two", "x".repeat(400)]) {
      replies(junk);
      expect(await standaloneQuestion(h)).toBe(retrievalQuery(h));
    }
  });
});

// ── Corrective retry ─────────────────────────────────────────────────────────
//
// A rewrite can be wrong — a subject guessed from the wrong earlier turn. When
// what it retrieves is weak, the pattern query is tried as well and the better
// evidence wins, so a rewrite can only ever ADD a good answer, never cost one.
describe("retrieveForReply", () => {
  it("searches with the standalone question", async () => {
    retrieve.mockResolvedValue([{ content: "fees", similarity: 0.8 }]);
    await retrieveForReply([u("x")], null, "What are the fees for the Data Science course?");
    expect(retrieve).toHaveBeenCalledTimes(1);
    expect(retrieve.mock.calls[0][0]).toBe("What are the fees for the Data Science course?");
  });

  it("keeps the pattern query's results when the rewrite retrieved worse", async () => {
    const h = [u("data science course details"), a("…"), u("and the duration?")];
    retrieve.mockImplementation(async (q: string) =>
      q === retrievalQuery(h) ? [{ content: "6 months", similarity: 0.7 }] : [{ content: "noise", similarity: 0.4 }]);
    const chunks = await retrieveForReply(h, null, "Something unrelated?");
    expect(chunks[0].content).toBe("6 months");
  });

  it("does not search twice when the first search was strong", async () => {
    const h = [u("data science course details"), a("…"), u("and the duration?")];
    retrieve.mockResolvedValue([{ content: "6 months", similarity: 0.8 }]);
    await retrieveForReply(h, null, "What is the duration of the data science course?");
    expect(retrieve).toHaveBeenCalledTimes(1);
  });
});
