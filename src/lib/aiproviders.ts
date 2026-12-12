// A business's own Claude or GPT key, behind the same interface as Gemini.
//
// ── Why an adapter, not a second code path ──────────────────────────────────
//
// Every AI feature in the app builds a Gemini request (llm.ts, askdata.ts,
// voice.ts, guard/audit.ts) and reads a Gemini-shaped answer: .text,
// .functionCalls, .usageMetadata. Rewriting each of them per provider would be
// a dozen places to get wrong. Instead genai.ts hands out the same client, and
// for a business that chose Claude or GPT its generateContent translates the
// request here and the answer back. Every feature works on every provider on
// the day it is written, and the meter sees every call.
//
// ── What stays on Gemini ────────────────────────────────────────────────────
//
// Knowledge-base search (embeddings): the stored vectors are Gemini's, so
// another provider's would be meaningless against them. Voice-note
// transcription: audio in. Both go through Mindbird AI (or the business's own
// Gemini key) whatever provider is chosen here; they cost very little.
//
// ── Tool calls ──────────────────────────────────────────────────────────────
//
// Claude and GPT need an id on every tool call and its result, and Claude also
// needs its own assistant turn (with its thinking) sent back unchanged while a
// tool loop is in flight. The callers pass the id Gemini-style
// (functionCall.id / functionResponse.id); the raw assistant turn is kept here
// for a few minutes, keyed by those ids, and replayed when the result arrives.

import Anthropic from "@anthropic-ai/sdk";
import type { GenerateContentResponse } from "@google/genai";
import { OWN_KEY_MODELS, isOwnKeyModel, type OwnKeyProvider } from "./model-allowlist";

export type { OwnKeyProvider };

export const PROVIDER_SECRET: Record<OwnKeyProvider, string> = {
  anthropic: "AI_ANTHROPIC_API_KEY",
  openai: "AI_OPENAI_API_KEY",
};

export const PROVIDER_LABEL: Record<OwnKeyProvider | "gemini", string> = {
  gemini: "Gemini",
  anthropic: "Claude (Anthropic)",
  openai: "GPT (OpenAI)",
};

/** What a business chose in Settings > AI. Stored as the wa_settings row "ai_provider". */
export interface ProviderChoice { provider: "gemini" | OwnKeyProvider; model: string | null }

export const DEFAULT_CHOICE: ProviderChoice = { provider: "gemini", model: null };

/** A stored value made safe: an unknown provider or model falls back, never passes through. */
export function cleanChoice(raw: unknown): ProviderChoice {
  if (!raw || typeof raw !== "object") return DEFAULT_CHOICE;
  const r = raw as { provider?: unknown; model?: unknown };
  if (r.provider === "anthropic" || r.provider === "openai") {
    const p = r.provider;
    return { provider: p, model: isOwnKeyModel(p, r.model as string) ? String(r.model) : OWN_KEY_MODELS[p].models[0] };
  }
  return DEFAULT_CHOICE;
}

/** What answers this business's customers right now, after genai.ts's fallbacks. */
export type AiRunning = "mindbird" | "own-gemini" | "company" | "anthropic" | "openai" | "key-unreadable";
type PerProvider = Record<OwnKeyProvider | "gemini", boolean>;

/**
 * Mirrors genai(): the chosen provider when its key is saved, else Gemini.
 * A saved key the server can't read (tenantsecrets) stops the AI rather than
 * switching keys, so it is "key-unreadable", never "on your own key".
 */
export function runningAi(o: { choice: ProviderChoice; keys: PerProvider; unreadable: PerProvider; company: boolean }): AiRunning {
  const p = o.choice.provider;
  if (p !== "gemini") {
    if (o.keys[p]) return p;
    if (o.unreadable[p]) return "key-unreadable";
  }
  if (o.unreadable.gemini) return "key-unreadable";
  return o.company ? "company" : o.keys.gemini ? "own-gemini" : "mindbird";
}

/** Which model a call runs on: the business's choice, or its provider's light model for small calls. */
export function modelFor(provider: OwnKeyProvider, chosen: string | null, light: boolean): string {
  if (light) return OWN_KEY_MODELS[provider].light;
  return isOwnKeyModel(provider, chosen) ? String(chosen) : OWN_KEY_MODELS[provider].models[0];
}

// ── A provider-neutral request ──────────────────────────────────────────────

type Part =
  | { kind: "text"; text: string }
  | { kind: "media"; mime: string; data: string }
  | { kind: "call"; id: string; name: string; args: Record<string, unknown> }
  | { kind: "result"; id: string; name: string; response: unknown };

export interface Neutral {
  system: string;
  turns: { role: "user" | "assistant"; parts: Part[] }[];
  tools: { name: string; description: string; schema: Record<string, unknown> }[];
  maxTokens: number;
  json: boolean;
}

/** Gemini's schema (Type.OBJECT = "OBJECT") as JSON Schema ("object"). */
export function toJsonSchema(s: unknown): Record<string, unknown> {
  if (!s || typeof s !== "object") return { type: "object", properties: {} };
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== "object") return v;
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (k === "type" && typeof val === "string") out.type = val.toLowerCase();
      else if (k === "nullable" || k === "propertyOrdering") continue;
      else out[k] = walk(val);
    }
    return out;
  };
  const o = walk(s) as Record<string, unknown>;
  if (!o.type) o.type = "object";
  if (o.type === "object" && !o.properties) o.properties = {};
  return o;
}

function textOf(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(textOf).join("\n");
  if (v && typeof v === "object") {
    const o = v as { text?: unknown; parts?: unknown };
    if (typeof o.text === "string") return o.text;
    if (o.parts) return textOf(o.parts);
  }
  return "";
}

/** Gemini generateContent params → a neutral request. */
export function fromGemini(params: { contents?: unknown; config?: Record<string, unknown> }): Neutral {
  const cfg = (params.config ?? {}) as Record<string, unknown>;
  const raw = params.contents;
  // contents may be a string, one Content, an array of Contents, or an array of parts/strings.
  const list: unknown[] = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  const contents = list.every(c => c && typeof c === "object" && "role" in (c as object))
    ? list as { role?: string; parts?: unknown[] }[]
    : [{ role: "user", parts: list.map(c => (typeof c === "string" ? { text: c } : c)) }];

  let n = 0;
  const pendingIds = new Map<string, string[]>();   // name → ids, for results that came back without one
  const turns: Neutral["turns"] = [];
  for (const c of contents) {
    const role: "user" | "assistant" = c.role === "model" ? "assistant" : "user";
    const parts: Part[] = [];
    for (const p of (c.parts ?? []) as Record<string, unknown>[]) {
      if (typeof p === "string") { parts.push({ kind: "text", text: p }); continue; }
      if (typeof p.text === "string") { if (p.text) parts.push({ kind: "text", text: p.text }); continue; }
      const inline = p.inlineData as { mimeType?: string; data?: string } | undefined;
      if (inline?.data) { parts.push({ kind: "media", mime: inline.mimeType ?? "application/octet-stream", data: inline.data }); continue; }
      const fc = p.functionCall as { id?: string; name?: string; args?: Record<string, unknown> } | undefined;
      if (fc?.name) {
        const id = fc.id || `call_${fc.name}_${n++}`;
        pendingIds.set(fc.name, [...(pendingIds.get(fc.name) ?? []), id]);
        parts.push({ kind: "call", id, name: fc.name, args: fc.args ?? {} });
        continue;
      }
      const fr = p.functionResponse as { id?: string; name?: string; response?: unknown } | undefined;
      if (fr?.name) {
        const queue = pendingIds.get(fr.name) ?? [];
        const id = fr.id || queue.shift() || `call_${fr.name}_${n++}`;
        if (fr.id) pendingIds.set(fr.name, queue.filter(x => x !== fr.id));
        parts.push({ kind: "result", id, name: fr.name, response: fr.response ?? {} });
      }
    }
    if (parts.length) turns.push({ role, parts });
  }

  const tools = ((cfg.tools as { functionDeclarations?: { name: string; description?: string; parameters?: unknown }[] }[] | undefined) ?? [])
    .flatMap(t => t.functionDeclarations ?? [])
    .map(d => ({ name: d.name, description: d.description ?? "", schema: toJsonSchema(d.parameters) }));

  return {
    system: textOf(cfg.systemInstruction),
    turns,
    tools,
    maxTokens: Number(cfg.maxOutputTokens) || 1024,
    json: cfg.responseMimeType === "application/json",
  };
}

const JSON_RULE = "Respond with a single JSON object and nothing else: no code fences, no commentary.";

function unfence(s: string): string {
  const m = s.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return m ? m[1] : s.trim();
}

const UNREADABLE = (mime: string) => `(The customer attached a ${mime.split("/")[0] || "file"} this assistant cannot open.)`;

// ── Claude's own assistant turns, kept while a tool loop is in flight ───────

const RAW_TTL_MS = 10 * 60_000;
const rawTurns = new Map<string, { at: number; content: unknown[] }>();
function keepRaw(ids: string[], content: unknown[]) {
  const now = Date.now();
  if (rawTurns.size > 2000) for (const [k, v] of rawTurns) if (now - v.at > RAW_TTL_MS) rawTurns.delete(k);
  for (const id of ids) rawTurns.set(id, { at: now, content });
}

export interface AdapterResult {
  text: string;
  functionCalls: { id: string; name: string; args: Record<string, unknown> }[];
  usage: { inputTokens: number; cachedTokens: number; outputTokens: number };
  refused?: boolean;
}

/** A Gemini-shaped response the existing callers can read unchanged. */
export function asGeminiResponse(r: AdapterResult): GenerateContentResponse {
  return {
    text: r.text,
    functionCalls: r.functionCalls.length ? r.functionCalls : undefined,
    usageMetadata: {
      promptTokenCount: r.usage.inputTokens,
      cachedContentTokenCount: r.usage.cachedTokens,
      candidatesTokenCount: r.usage.outputTokens,
    },
  } as unknown as GenerateContentResponse;
}

// ── Anthropic (official SDK) ────────────────────────────────────────────────

/** Opus and Sonnet can be rescued by Anthropic's server-side fallback on a refusal; Haiku has none. */
const HAS_FALLBACK = new Set(["claude-opus-5-5", "claude-sonnet-5-5"]);

export function anthropicRequest(n: Neutral, model: string, light: boolean): Anthropic.Beta.MessageCreateParamsNonStreaming {
  const messages: Anthropic.Beta.BetaMessageParam[] = [];
  for (const t of n.turns) {
    const calls = t.parts.filter(p => p.kind === "call") as Extract<Part, { kind: "call" }>[];
    const raw = calls.length ? rawTurns.get(calls[0].id)?.content : undefined;
    if (t.role === "assistant" && raw) {
      // Replayed unchanged: Claude's thinking stays attached to its tool call.
      messages.push({ role: "assistant", content: raw as Anthropic.Beta.BetaContentBlockParam[] });
      continue;
    }
    const content: Anthropic.Beta.BetaContentBlockParam[] = [];
    for (const p of t.parts) {
      if (p.kind === "text") content.push({ type: "text", text: p.text });
      else if (p.kind === "media") {
        if (/^image\/(png|jpe?g|gif|webp)$/i.test(p.mime)) {
          content.push({ type: "image", source: { type: "base64", media_type: p.mime.toLowerCase().replace("jpg", "jpeg") as "image/png", data: p.data } });
        } else if (p.mime === "application/pdf") {
          content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: p.data } });
        } else content.push({ type: "text", text: UNREADABLE(p.mime) });
      } else if (p.kind === "call") content.push({ type: "tool_use", id: p.id, name: p.name, input: p.args });
      else content.push({ type: "tool_result", tool_use_id: p.id, content: JSON.stringify(p.response ?? {}) });
    }
    if (!content.length) continue;
    const prev = messages[messages.length - 1];
    if (prev && prev.role === t.role && Array.isArray(prev.content)) (prev.content as Anthropic.Beta.BetaContentBlockParam[]).push(...content);
    else messages.push({ role: t.role, content });
  }
  if (!messages.length || messages[0].role !== "user") messages.unshift({ role: "user", content: "(The conversation starts here.)" });

  const system = [n.system, n.json ? JSON_RULE : ""].filter(Boolean).join("\n\n");
  return {
    model,
    // Thinking counts against max_tokens on Claude and cannot be switched off
    // on Opus 5.5, so a tiny Gemini cap (80 tokens for a rewrite) would leave
    // no room for the answer. The prompt keeps replies short.
    max_tokens: Math.max(n.maxTokens, light ? 2048 : 4096),
    ...(system ? { system } : {}),
    messages,
    ...(n.tools.length ? { tools: n.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.schema as Anthropic.Beta.BetaTool.InputSchema })) } : {}),
    // Chat and small classification calls do well at low effort; a reply gets medium.
    output_config: { effort: light ? "low" : "medium" },
    // The system prompt repeats on every turn of a chat: cache it.
    cache_control: { type: "ephemeral" },
    ...(HAS_FALLBACK.has(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
  };
}

export function fromAnthropic(res: Anthropic.Beta.BetaMessage): AdapterResult {
  const content = (res.content ?? []) as { type: string; text?: string; id?: string; name?: string; input?: unknown }[];
  const calls = content.filter(b => b.type === "tool_use").map(b => ({ id: String(b.id), name: String(b.name), args: (b.input ?? {}) as Record<string, unknown> }));
  if (calls.length) keepRaw(calls.map(c => c.id), res.content as unknown[]);
  const refused = res.stop_reason === "refusal";
  const u = res.usage;
  const cacheRead = Number(u?.cache_read_input_tokens ?? 0) || 0;
  const cacheWrite = Number(u?.cache_creation_input_tokens ?? 0) || 0;
  return {
    // A refusal reads as an empty answer: llm.ts already turns that into a
    // polite holding reply rather than silence.
    text: refused ? "" : content.filter(b => b.type === "text").map(b => b.text ?? "").join("").trim(),
    functionCalls: refused ? [] : calls,
    usage: { inputTokens: (Number(u?.input_tokens) || 0) + cacheRead + cacheWrite, cachedTokens: cacheRead, outputTokens: Number(u?.output_tokens) || 0 },
    refused,
  };
}

async function callAnthropic(apiKey: string, n: Neutral, model: string, light: boolean): Promise<AdapterResult> {
  const client = new Anthropic({ apiKey, maxRetries: 1, timeout: 60_000 });
  const res = await client.beta.messages.create(anthropicRequest(n, model, light));
  const r = fromAnthropic(res);
  return n.json ? { ...r, text: unfence(r.text) } : r;
}

// ── OpenAI (Chat Completions over HTTPS; no SDK in this project) ────────────

export function openaiRequest(n: Neutral, model: string): Record<string, unknown> {
  const messages: Record<string, unknown>[] = [];
  const system = [n.system, n.json ? `${JSON_RULE} (json)` : ""].filter(Boolean).join("\n\n");
  if (system) messages.push({ role: "system", content: system });
  for (const t of n.turns) {
    if (t.role === "assistant") {
      const text = t.parts.filter(p => p.kind === "text").map(p => (p as { text: string }).text).join("\n");
      const calls = t.parts.filter(p => p.kind === "call") as Extract<Part, { kind: "call" }>[];
      messages.push({
        role: "assistant",
        content: text || null,
        ...(calls.length ? { tool_calls: calls.map(c => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) } : {}),
      });
      continue;
    }
    const results = t.parts.filter(p => p.kind === "result") as Extract<Part, { kind: "result" }>[];
    for (const r of results) messages.push({ role: "tool", tool_call_id: r.id, content: JSON.stringify(r.response ?? {}) });
    const content: Record<string, unknown>[] = [];
    for (const p of t.parts) {
      if (p.kind === "text") content.push({ type: "text", text: p.text });
      else if (p.kind === "media") {
        if (/^image\//i.test(p.mime)) content.push({ type: "image_url", image_url: { url: `data:${p.mime};base64,${p.data}` } });
        else if (p.mime === "application/pdf") content.push({ type: "file", file: { filename: "attachment.pdf", file_data: `data:application/pdf;base64,${p.data}` } });
        else content.push({ type: "text", text: UNREADABLE(p.mime) });
      }
    }
    if (content.length) messages.push({ role: "user", content });
  }
  return {
    model,
    messages,
    // Reasoning tokens count against this cap on GPT-5 models.
    max_completion_tokens: Math.max(n.maxTokens, 2048),
    reasoning_effort: "low",
    ...(n.tools.length ? { tools: n.tools.map(t => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.schema } })) } : {}),
    ...(n.json ? { response_format: { type: "json_object" } } : {}),
  };
}

export function fromOpenAI(j: Record<string, unknown>): AdapterResult {
  const choice = ((j.choices as Record<string, unknown>[] | undefined) ?? [])[0] ?? {};
  const msg = (choice.message ?? {}) as { content?: string | null; refusal?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] };
  const calls = (msg.tool_calls ?? []).map(c => {
    let args: Record<string, unknown> = {};
    try { args = JSON.parse(c.function.arguments || "{}"); } catch { /* a malformed call runs with no arguments */ }
    return { id: c.id, name: c.function.name, args };
  });
  const u = (j.usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
  return {
    text: msg.refusal ? "" : String(msg.content ?? "").trim(),
    functionCalls: calls,
    usage: { inputTokens: Number(u.prompt_tokens) || 0, cachedTokens: Number(u.prompt_tokens_details?.cached_tokens) || 0, outputTokens: Number(u.completion_tokens) || 0 },
    refused: !!msg.refusal,
  };
}

async function callOpenAI(apiKey: string, n: Neutral, model: string): Promise<AdapterResult> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 60_000);
  try {
    const r = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(openaiRequest(n, model)),
      signal: ctl.signal,
    });
    const j = await r.json().catch(() => ({})) as Record<string, unknown>;
    if (!r.ok) {
      const m = (j.error as { message?: string } | undefined)?.message ?? r.statusText;
      // The status leads the message so llm.ts's retry rule recognises 429/500/503.
      throw new ProviderError(r.status, `OpenAI ${r.status}: ${m}`);
    }
    const out = fromOpenAI(j);
    return n.json ? { ...out, text: unfence(out.text) } : out;
  } finally {
    clearTimeout(timer);
  }
}

export class ProviderError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = "ProviderError"; }
}

/** The HTTP status of a provider failure, from either our error or the Anthropic SDK's. */
export function statusOf(e: unknown): number | null {
  const s = (e as { status?: unknown } | null)?.status;
  return typeof s === "number" ? s : null;
}

/** Run one Gemini-shaped request on another provider. */
export async function runOnProvider(provider: OwnKeyProvider, apiKey: string, params: { model?: unknown; contents?: unknown; config?: Record<string, unknown> }, model: string, light: boolean): Promise<AdapterResult> {
  const n = fromGemini(params);
  return provider === "anthropic" ? callAnthropic(apiKey, n, model, light) : callOpenAI(apiKey, n, model);
}
