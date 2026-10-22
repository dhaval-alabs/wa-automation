import { describe, it, expect, vi, beforeEach } from "vitest";

// "Ask your data": a question in, an answer built only from the read-only
// tools out, with every count it used listed underneath.

const h = vi.hoisted(() => ({
  turns: [] as { functionCalls?: { name: string; args: Record<string, unknown> }[]; text?: string }[],
  requests: [] as unknown[],
  ran: [] as string[],
}));

vi.mock("../genai", () => ({
  genai: async () => ({
    models: {
      generateContent: async (req: unknown) => {
        h.requests.push(JSON.parse(JSON.stringify(req)));
        const t = h.turns.shift() ?? { text: "" };
        return { functionCalls: t.functionCalls, text: t.text ?? "" };
      },
    },
  }),
}));
vi.mock("../llm", () => ({ ASK_DATA_MODEL: "test-model" }));
vi.mock("../askdata-tools", () => ({
  ASK_TOOLS: [{ name: "count_leads", description: "", parameters: {} }],
  runTool: async (name: string) => {
    h.ran.push(name);
    return name === "count_leads"
      ? { ok: true, result: { count: 40 }, description: "Leads created on 2026-10-21: 40" }
      : { ok: false, error: `There is no tool called ${name}.` };
  },
}));

const { askData } = await import("../askdata");

beforeEach(() => { h.turns = []; h.requests = []; h.ran = []; });

describe("askData", () => {
  it("answers from a tool result and lists what it counted", async () => {
    h.turns = [
      { functionCalls: [{ name: "count_leads", args: { from: "2026-10-21", to: "2026-10-21" } }] },
      { text: "40 new leads came in yesterday." },
    ];
    const r = await askData("How many leads yesterday?", Date.parse("2026-10-22T06:00:00Z"));
    expect(r.answer).toBe("40 new leads came in yesterday.");
    expect(r.steps).toEqual([{ tool: "count_leads", description: "Leads created on 2026-10-21: 40" }]);
  });

  it("tells the model today's date in India, so 'yesterday' means the right day", async () => {
    h.turns = [{ text: "ok" }];
    // 20:00 UTC on 21 Oct is already 22 Oct in India.
    await askData("How many leads yesterday?", Date.parse("2026-10-21T20:00:00Z"));
    expect(JSON.stringify(h.requests[0])).toContain("2026-10-22");
  });

  it("hands a tool's error back to the model instead of failing", async () => {
    h.turns = [
      { functionCalls: [{ name: "made_up", args: {} }] },
      { text: "I can't count that, but I can count leads." },
    ];
    const r = await askData("Revenue?");
    expect(r.answer).toContain("can count leads");
    expect(r.steps[0].description).toMatch(/no tool called made_up/);
    // The model saw the error as the tool's response.
    expect(JSON.stringify(h.requests[1])).toContain("no tool called made_up");
  });

  it("stops after a bounded number of tool rounds", async () => {
    h.turns = Array.from({ length: 20 }, () => ({ functionCalls: [{ name: "count_leads", args: {} }] }));
    const r = await askData("Loop forever");
    expect(h.ran.length).toBeLessThanOrEqual(5);
    expect(r.answer).toMatch(/narrow/i);
  });

  it("refuses an empty or oversized question without calling the model", async () => {
    await expect(askData("   ")).rejects.toThrow();
    await expect(askData("x".repeat(600))).rejects.toThrow();
    expect(h.requests).toHaveLength(0);
  });
});
