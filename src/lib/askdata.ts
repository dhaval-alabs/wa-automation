// "Ask your data" — a manager types a question about the workspace, gets an
// answer in a sentence or two.
//
// The model only ever chooses among the read-only tools in askdata-tools.ts
// and fills in their arguments; it never sees or writes a query. Its answer is
// returned with every count it used ("How I counted"), so a reader can check
// the number rather than trust it.
//
// Goes through genai() like every other model call, so the AI budget and the
// model allowlist apply.

import type { Content, Part } from "@google/genai";
import { genai } from "./genai";
import { ASK_DATA_MODEL } from "./llm";
import { ASK_TOOLS, runTool } from "./askdata-tools";
import { partsIn } from "./businessclock";

const MAX_ROUNDS = 5;
const MAX_QUESTION = 500;
const ROUND_TIMEOUT_MS = 25_000;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export interface AskResult { answer: string; steps: { tool: string; description: string }[] }

function systemPrompt(now: number): string {
  const w = partsIn(new Date(now));
  const today = `${w.year}-${String(w.month).padStart(2, "0")}-${String(w.day).padStart(2, "0")}`;
  const weekday = WEEKDAYS[new Date(Date.UTC(w.year, w.month - 1, w.day)).getUTCDay()];
  return [
    "You answer questions about one business's WhatsApp, Instagram, Messenger and website-chat operations, using ONLY the tools provided.",
    `Today is ${weekday} ${today} in India. Dates are India business days, YYYY-MM-DD, and both ends of a range are included.`,
    "\"Yesterday\" is the day before today. \"Last week\" is the 7 days ending yesterday. \"This month\" is the 1st of this month to today.",
    "Every number in your answer must come from a tool result. Never estimate, extrapolate or invent one.",
    "If the tools cannot answer the question, say so plainly and say what you can count instead.",
    "When the question names a number or account you have not seen, call list_numbers to get its exact name.",
    "Answer in one to three short sentences with the figures. No tables, no markdown.",
  ].join("\n");
}

async function withTimeout<T>(p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  p.catch(() => {});   // swallow if it loses the race
  try {
    return await Promise.race([p, new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error("The AI took too long — try again.")), ROUND_TIMEOUT_MS); })]);
  } finally { clearTimeout(timer); }
}

export async function askData(question: string, now = Date.now()): Promise<AskResult> {
  const q = (question ?? "").trim();
  if (!q) throw new Error("Ask a question first.");
  if (q.length > MAX_QUESTION) throw new Error(`Keep the question under ${MAX_QUESTION} characters.`);

  const steps: AskResult["steps"] = [];
  const contents: Content[] = [{ role: "user", parts: [{ text: q }] }];
  const config = {
    systemInstruction: systemPrompt(now),
    tools: [{ functionDeclarations: ASK_TOOLS }],
    maxOutputTokens: 1024,
    thinkingConfig: { thinkingBudget: 512 },
  };

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const res = await withTimeout((await genai("askdata")).models.generateContent({ model: ASK_DATA_MODEL, contents, config }));
    const calls = res.functionCalls ?? [];
    if (!calls.length) {
      const answer = (res.text ?? "").trim();
      return { answer: answer || "I couldn't work that out — try asking it a different way.", steps };
    }
    contents.push({ role: "model", parts: calls.map(c => ({ functionCall: { id: c.id, name: c.name, args: c.args } })) });
    const responses: Part[] = [];
    for (const c of calls) {
      const name = c.name ?? "";
      const r = await runTool(name, (c.args ?? {}) as Record<string, unknown>);
      steps.push({ tool: name, description: r.ok ? r.description : `Could not count: ${r.error}` });
      responses.push({ functionResponse: { id: c.id, name, response: r.ok ? r.result : { error: r.error } } });
    }
    contents.push({ role: "user", parts: responses });
  }
  return { answer: "That needed more counting than I do for one question — try narrowing it down.", steps };
}
