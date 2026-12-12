// A business's own Claude or GPT key behind the Gemini-shaped interface every
// AI feature already uses (aiproviders.ts, genai.ts).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  fromGemini, toJsonSchema, anthropicRequest, fromAnthropic, openaiRequest, fromOpenAI,
  cleanChoice, modelFor, asGeminiResponse,
} from "../aiproviders";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

const replyParams = {
  model: "gemini-3.5-flash",
  contents: [
    { role: "model", parts: [{ text: "Welcome! How can I help?" }] },
    { role: "user", parts: [{ inlineData: { mimeType: "image/jpeg", data: "AAAA" } }, { text: "What is this?" }] },
  ],
  config: {
    systemInstruction: "You are the business's assistant.",
    maxOutputTokens: 2048,
    temperature: 0.4,
    tools: [{ functionDeclarations: [{ name: "remember_customer", description: "Save details", parameters: { type: "OBJECT", properties: { name: { type: "STRING", nullable: true } }, required: ["name"] } }] }],
  },
};

describe("Gemini request → neutral", () => {
  it("keeps the system prompt, the turns in order, attachments and tools", () => {
    const n = fromGemini(replyParams);
    expect(n.system).toBe("You are the business's assistant.");
    expect(n.turns.map(t => t.role)).toEqual(["assistant", "user"]);
    expect(n.turns[1].parts[0]).toEqual({ kind: "media", mime: "image/jpeg", data: "AAAA" });
    expect(n.tools[0]).toMatchObject({ name: "remember_customer", schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } });
    expect(n.maxTokens).toBe(2048);
  });

  it("a plain string is one user turn; a JSON-mode request is marked", () => {
    const n = fromGemini({ contents: "hello", config: { responseMimeType: "application/json" } });
    expect(n.turns).toEqual([{ role: "user", parts: [{ kind: "text", text: "hello" }] }]);
    expect(n.json).toBe(true);
  });

  it("pairs a tool result with its call by id, and by name when a caller sent none", () => {
    const n = fromGemini({ contents: [
      { role: "user", parts: [{ text: "I'm Asha" }] },
      { role: "model", parts: [{ functionCall: { id: "abc", name: "remember_customer", args: { name: "Asha" } } }, { functionCall: { name: "lookup", args: {} } }] },
      { role: "user", parts: [{ functionResponse: { id: "abc", name: "remember_customer", response: { status: "saved" } } }, { functionResponse: { name: "lookup", response: { ok: 1 } } }] },
    ] });
    const calls = n.turns[1].parts as { kind: string; id: string }[];
    const results = n.turns[2].parts as { kind: string; id: string }[];
    expect(results.map(r => r.id)).toEqual(calls.map(c => c.id));
    expect(calls[0].id).toBe("abc");
  });

  it("turns Gemini schema types into JSON Schema, recursively", () => {
    expect(toJsonSchema({ type: "OBJECT", properties: { tags: { type: "ARRAY", items: { type: "STRING" } } } }))
      .toEqual({ type: "object", properties: { tags: { type: "array", items: { type: "string" } } } });
    expect(toJsonSchema(undefined)).toEqual({ type: "object", properties: {} });
  });
});

describe("Claude request", () => {
  it("starts with the customer, carries the image, and never sends temperature or a thinking budget", () => {
    const req = anthropicRequest(fromGemini(replyParams), "claude-opus-5-5", false) as unknown as Record<string, unknown>;
    const messages = req.messages as { role: string; content: { type: string }[] | string }[];
    expect(messages[0].role).toBe("user");
    expect(messages.map(m => m.role)).toEqual(["user", "assistant", "user"]);
    expect((messages[2].content as { type: string }[]).map(b => b.type)).toEqual(["image", "text"]);
    expect(req).not.toHaveProperty("temperature");
    expect(req).not.toHaveProperty("thinking");
    expect(req.output_config).toEqual({ effort: "medium" });
    expect(req.cache_control).toEqual({ type: "ephemeral" });
    expect((req.tools as { input_schema: unknown }[])[0].input_schema).toMatchObject({ type: "object" });
  });

  it("leaves room for thinking: a tiny Gemini cap is raised", () => {
    const small = anthropicRequest(fromGemini({ contents: "x", config: { maxOutputTokens: 80 } }), "claude-haiku-5-5", true);
    expect(small.max_tokens).toBe(2048);
    expect((small as unknown as { output_config: unknown }).output_config).toEqual({ effort: "low" });
  });

  it("asks for Anthropic's refusal fallback on Opus and Sonnet, not on Haiku (which has none)", () => {
    const n = fromGemini({ contents: "x" });
    expect(anthropicRequest(n, "claude-opus-5-5", false)).toMatchObject({ betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
    expect(anthropicRequest(n, "claude-sonnet-5-5", false)).toMatchObject({ fallbacks: "default" });
    expect(anthropicRequest(n, "claude-haiku-5-5", false)).not.toHaveProperty("fallbacks");
  });

  it("replays Claude's own turn (thinking included) when the tool result goes back", () => {
    const raw = [{ type: "thinking", thinking: "", signature: "sig" }, { type: "tool_use", id: "toolu_1", name: "remember_customer", input: { name: "Asha" } }];
    const first = fromAnthropic({ content: raw, stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 5 } } as never);
    expect(first.functionCalls).toEqual([{ id: "toolu_1", name: "remember_customer", args: { name: "Asha" } }]);
    const next = anthropicRequest(fromGemini({ contents: [
      { role: "user", parts: [{ text: "I'm Asha" }] },
      { role: "model", parts: [{ functionCall: { id: "toolu_1", name: "remember_customer", args: { name: "Asha" } } }] },
      { role: "user", parts: [{ functionResponse: { id: "toolu_1", name: "remember_customer", response: { status: "saved" } } }] },
    ] }), "claude-opus-5-5", false);
    expect(next.messages[1]).toEqual({ role: "assistant", content: raw });
    expect(next.messages[2].content).toEqual([{ type: "tool_result", tool_use_id: "toolu_1", content: '{"status":"saved"}' }]);
  });

  it("reads usage with the cache counted as input, and a refusal as an empty answer", () => {
    const r = fromAnthropic({ content: [{ type: "text", text: "Hi" }], stop_reason: "end_turn", usage: { input_tokens: 100, cache_read_input_tokens: 2000, cache_creation_input_tokens: 50, output_tokens: 30 } } as never);
    expect(r.usage).toEqual({ inputTokens: 2150, cachedTokens: 2000, outputTokens: 30 });
    expect(r.text).toBe("Hi");
    const no = fromAnthropic({ content: [{ type: "text", text: "partial" }], stop_reason: "refusal", usage: { input_tokens: 1, output_tokens: 1 } } as never);
    expect(no).toMatchObject({ text: "", functionCalls: [], refused: true });
  });
});

describe("GPT request", () => {
  it("system first, tool calls on the assistant, each result as its own tool message", () => {
    const req = openaiRequest(fromGemini({ contents: [
      { role: "user", parts: [{ text: "hi" }] },
      { role: "model", parts: [{ functionCall: { id: "call_9", name: "lookup", args: { q: 1 } } }] },
      { role: "user", parts: [{ functionResponse: { id: "call_9", name: "lookup", response: { ok: true } } }] },
    ], config: { systemInstruction: "sys", responseMimeType: "application/json" } }), "gpt-5-mini");
    const m = req.messages as Record<string, unknown>[];
    expect(m.map(x => x.role)).toEqual(["system", "user", "assistant", "tool"]);
    expect(m[2].tool_calls).toEqual([{ id: "call_9", type: "function", function: { name: "lookup", arguments: '{"q":1}' } }]);
    expect(m[3]).toEqual({ role: "tool", tool_call_id: "call_9", content: '{"ok":true}' });
    expect(req.response_format).toEqual({ type: "json_object" });
    expect(String(m[0].content)).toMatch(/json/i);   // OpenAI requires the word in the prompt for JSON mode
    expect(req).not.toHaveProperty("temperature");
  });

  it("parses tool calls and usage; malformed arguments do not throw", () => {
    const r = fromOpenAI({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", function: { name: "f", arguments: "{bad" } }] } }], usage: { prompt_tokens: 900, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 500 } } });
    expect(r.functionCalls).toEqual([{ id: "c1", name: "f", args: {} }]);
    expect(r.usage).toEqual({ inputTokens: 900, cachedTokens: 500, outputTokens: 40 });
  });

  it("comes back Gemini-shaped for the existing callers", () => {
    const g = asGeminiResponse({ text: "ok", functionCalls: [], usage: { inputTokens: 1, cachedTokens: 0, outputTokens: 2 } }) as unknown as Record<string, unknown>;
    expect(g.text).toBe("ok");
    expect(g.functionCalls).toBeUndefined();
    expect(g.usageMetadata).toEqual({ promptTokenCount: 1, cachedContentTokenCount: 0, candidatesTokenCount: 2 });
  });
});

describe("the stored choice", () => {
  it("only listed providers and models; anything else falls back, never passes through", () => {
    expect(cleanChoice({ provider: "anthropic", model: "claude-sonnet-5-5" })).toEqual({ provider: "anthropic", model: "claude-sonnet-5-5" });
    expect(cleanChoice({ provider: "anthropic", model: "claude-fable-5-2" })).toEqual({ provider: "anthropic", model: "claude-opus-5-5" });
    expect(cleanChoice({ provider: "mistral", model: "x" })).toEqual({ provider: "gemini", model: null });
    expect(cleanChoice(null)).toEqual({ provider: "gemini", model: null });
  });
  it("small calls use the provider's light model", () => {
    expect(modelFor("anthropic", "claude-opus-5-5", true)).toBe("claude-haiku-5-5");
    expect(modelFor("openai", "gpt-5.1", false)).toBe("gpt-5.1");
  });
});

// ── Routing in genai() ──────────────────────────────────────────────────────

const ACME = "22222222-2222-2222-2222-222222222222";
const h = vi.hoisted(() => ({
  choice: null as unknown, secrets: {} as Record<string, string>, rpc: [] as { fn: string; args: Record<string, unknown> }[],
  settings: [] as [string, unknown][], gemini: 0,
}));
vi.mock("../tenantstore", () => ({ currentTenantId: () => ACME, callerTenantId: () => ACME }));
vi.mock("../tenantsecrets", () => ({
  tenantSecret: async (k: string) => h.secrets[k] ?? "",
  readTenantSecret: async (k: string) => ({ value: h.secrets[k] ?? "", unreadable: false }),
  UnreadableSecretError: class extends Error {},
}));
vi.mock("../planlimits", () => ({ aiCreditsFor: async () => 1000 }));
vi.mock("../store", () => ({
  getSetting: async (k: string, d: unknown) => (k === "ai_provider" ? h.choice ?? d : d),
  setSetting: async (k: string, v: unknown) => { h.settings.push([k, v]); },
}));
vi.mock("../supabase", () => ({
  serviceDb: () => ({ rpc: async (fn: string, args: Record<string, unknown>) => { h.rpc.push({ fn, args }); return { data: fn === "ai_meter_check" ? [{ allowed: true, used_micros: 0 }] : null, error: null }; } }),
  db: () => ({}),
}));
vi.mock("@google/genai", () => ({
  GoogleGenAI: class { models = { generateContent: async () => { h.gemini++; return { text: "gemini" }; }, embedContent: async () => { h.gemini++; return { embeddings: [] }; } }; },
}));

describe("genai() sends a business's text calls to the provider it chose", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    h.choice = null; h.secrets = {}; h.rpc = []; h.settings = []; h.gemini = 0;
    process.env.GEMINI_API_KEY = "company-key";
    // A business's Gemini calls run on the managed key, never the company's.
    process.env.MANAGED_GEMINI_API_KEY = "managed-key";
    vi.resetModules();
    fetchSpy = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "from gpt" } }], usage: { prompt_tokens: 100, completion_tokens: 10 } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("GPT with a saved key: answered by OpenAI, recorded as their own key, never checked against our credits", async () => {
    h.choice = { provider: "openai", model: "gpt-5.1" };
    h.secrets = { AI_OPENAI_API_KEY: "sk-test" };
    const { genai } = await import("../genai");
    const g = await genai("reply");
    const r = await g.models.generateContent({ model: "gemini-3.5-flash", contents: "hi" });
    expect(r.text).toBe("from gpt");
    expect(String(fetchSpy.mock.calls[0][0])).toBe("https://api.openai.com/v1/chat/completions");
    expect(JSON.parse(String((fetchSpy.mock.calls[0][1] as RequestInit).body)).model).toBe("gpt-5.1");
    expect(h.rpc.filter(c => c.fn === "ai_meter_check")).toHaveLength(0);
    expect(h.rpc.find(c => c.fn === "ai_spend_record")?.args).toMatchObject({ p_provider: "openai", p_model: "gpt-5.1", p_key_source: "own", p_purpose: "reply", p_input: 100, p_output: 10 });
    expect(h.gemini).toBe(0);
  });

  it("knowledge-base search and voice notes stay on Gemini whatever was chosen", async () => {
    h.choice = { provider: "openai", model: "gpt-5.1" };
    h.secrets = { AI_OPENAI_API_KEY: "sk-test" };
    const { genai } = await import("../genai");
    await (await genai("embed")).models.embedContent({ model: "gemini-embedding-001", contents: ["q"] });
    expect(h.gemini).toBe(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("a chosen provider with no key saved falls back to Gemini rather than going silent", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    h.choice = { provider: "anthropic", model: "claude-opus-5-5" };
    const { genai } = await import("../genai");
    const g = await genai("reply");
    expect(g.keySource).toBe("platform");
  });

  it("a rejected key is noted for Settings > AI, and the error still reaches the caller", async () => {
    h.choice = { provider: "openai", model: "gpt-5-mini" };
    h.secrets = { AI_OPENAI_API_KEY: "sk-bad" };
    fetchSpy.mockImplementation(async () => new Response(JSON.stringify({ error: { message: "Incorrect API key" } }), { status: 401 }));
    const { genai } = await import("../genai");
    await expect((await genai("reply")).models.generateContent({ model: "gemini-3.5-flash", contents: "hi" })).rejects.toThrow(/OpenAI 401/);
    await new Promise(r => setTimeout(r, 0));
    expect(h.settings.find(([k]) => k === "ai_provider_error")?.[1]).toMatchObject({ provider: "openai", status: 401 });
  });
});

describe("wiring", () => {
  it("tool-call ids travel through the reply loop and Ask your data", () => {
    for (const f of ["src/lib/llm.ts", "src/lib/askdata.ts"]) {
      const src = read(f);
      expect(src, f).toContain("functionCall: { id: c.id, name: c.name, args: c.args }");
      expect(src, f).toMatch(/functionResponse: \{ id: c\.id, name/);
    }
  });
  it("Settings > AI never switches to a provider without a saved key, and takes the business from the session", () => {
    const route = read("src/app/api/admin/ai/route.ts");
    expect(route).toContain("const saved = await readTenantSecret(PROVIDER_SECRET[provider]);");
    expect(route).toContain("if (!saved.value.trim()) {");
    // A saved key the server can't read is refused too, with its own words.
    expect(route).toContain("if (saved.unreadable) return NextResponse.json({ error: unreadableSecretMessage(PROVIDER_SECRET[provider]) }, { status: 400 });");
    // From the session, and never "the company" when there is none (fail closed).
    expect(route).toContain("const t = (await currentUser())?.tenantId;");
    expect(route).toContain('if (!t) throw new Error("No signed-in business on this request.");');
    expect(route).not.toContain("?? COMPANY_TENANT_ID");
    expect(route).toContain("if (!(await requireRoleAdmin()))");
    expect(read("src/app/admin/page.tsx")).toContain('{section === "ai" && isAdmin && <AiSettingsCard />}');
  });
});
