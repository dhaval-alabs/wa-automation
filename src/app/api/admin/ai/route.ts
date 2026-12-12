import { NextResponse } from "next/server";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import { COMPANY_TENANT_ID } from "@/lib/tenant";
import { getSetting, setSetting } from "@/lib/store";
import { serviceDb } from "@/lib/supabase";
import { logActivity } from "@/lib/team";
import { readTenantSecret, secretStates, unreadableSecretMessage } from "@/lib/tenantsecrets";
import { aiUsageFor, creditLevel } from "@/lib/aibudget";
import { allowanceMicros, creditPaise } from "@/lib/aipricing";
import { OWN_KEY_MODELS, isOwnKeyModel } from "@/lib/model-allowlist";
import { cleanChoice, modelFor, runOnProvider, runningAi, PROVIDER_SECRET, type ProviderChoice } from "@/lib/aiproviders";
import { clearProviderChoiceCache, genai } from "@/lib/genai";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// Settings > AI: which AI this business runs on, and how much of its monthly
// AI credits it has used.
//
// Admin-only, and scoped, so every read and write is this business's own. The
// business comes from the session, never from the request. Keys are saved
// through Settings > AI keys (the encrypted credential store); this route
// only reports whether one is set, never a value.

async function state(tenantId: string) {
  const [usage, choiceRaw, lastError, secrets] = await Promise.all([
    aiUsageFor(tenantId),
    getSetting<unknown>("ai_provider", null),
    getSetting<{ provider: string; status: number; at: string; message: string } | null>("ai_provider_error", null),
    secretStates(tenantId),
  ]);
  const choice = cleanChoice(choiceRaw);
  const is = (key: string, source: string) => secrets.find(s => s.key === key)?.source === source;
  const keys = { gemini: is("GEMINI_API_KEY", "tenant"), anthropic: is(PROVIDER_SECRET.anthropic, "tenant"), openai: is(PROVIDER_SECRET.openai, "tenant") };
  // Saved here but the server can't unlock it: not used, and nothing replaces it.
  const unreadable = { gemini: is("GEMINI_API_KEY", "unreadable"), anthropic: is(PROVIDER_SECRET.anthropic, "unreadable"), openai: is(PROVIDER_SECRET.openai, "unreadable") };
  const company = tenantId === COMPANY_TENANT_ID;

  // What actually answers customers right now, after the fallbacks genai.ts applies.
  const running = runningAi({ choice, keys, unreadable, company });

  const limit = allowanceMicros(usage.allowanceCredits);
  const level = creditLevel(usage.costMicros, limit);
  const pct = usage.allowanceCredits ? Math.min(100, Math.round((usage.usedCredits / usage.allowanceCredits) * 100)) : null;
  const now = new Date();
  const resetsOn = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);

  const db = serviceDb();
  const [{ data: offers }, { data: mine }] = await Promise.all([
    db.from("wa_addons").select("code, name, ai_credits, price_monthly_paise").eq("kind", "ai").eq("active", true).order("sort"),
    db.from("wa_tenant_addons").select("addon_code, quantity, starts_at, ends_at").eq("tenant_id", tenantId),
  ]);
  const at = Date.now();
  const active = (mine ?? []).filter(a => (!a.starts_at || Date.parse(a.starts_at) <= at) && (!a.ends_at || Date.parse(a.ends_at) > at));

  return {
    company,
    choice,
    running,
    keys,
    unreadable,
    models: OWN_KEY_MODELS,
    usage: { usedCredits: usage.usedCredits, allowanceCredits: usage.allowanceCredits, pct, level: level ?? "ok", resetsOn },
    creditPaise: creditPaise(),
    packs: { offers: offers ?? [], active },
    lastError: lastError && lastError.provider === choice.provider ? lastError : null,
  };
}

// Throws rather than guessing (caught below as a 500): scoped() already 401s a
// request with no live user, and the company's AI settings are not a default.
async function tenantOf(): Promise<string> {
  const t = (await currentUser())?.tenantId;
  if (!t) throw new Error("No signed-in business on this request.");
  return t;
}

export const GET = scoped(async () => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  try {
    return NextResponse.json(await state(await tenantOf()));
  } catch (err) {
    return NextResponse.json({ ...errorBody(err instanceof Error ? err.message : "AI settings could not be read") }, { status: 500 });
  }
});

// Choose the provider and model.
export const PUT = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { provider?: string; model?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const provider = body.provider;
  let choice: ProviderChoice;
  if (provider === "gemini") choice = { provider: "gemini", model: null };
  else if (provider === "anthropic" || provider === "openai") {
    if (!isOwnKeyModel(provider, body.model)) return NextResponse.json({ error: "Choose one of the listed models." }, { status: 400 });
    // Never switch to a provider that cannot answer: that would be silence.
    const saved = await readTenantSecret(PROVIDER_SECRET[provider]);
    if (saved.unreadable) return NextResponse.json({ error: unreadableSecretMessage(PROVIDER_SECRET[provider]) }, { status: 400 });
    if (!saved.value.trim()) {
      return NextResponse.json({ error: `Save your ${provider === "anthropic" ? "Anthropic" : "OpenAI"} API key in Settings > AI keys first.` }, { status: 400 });
    }
    choice = { provider, model: String(body.model) };
  } else return NextResponse.json({ error: "Unknown provider" }, { status: 400 });

  try {
    await setSetting("ai_provider", choice);
    await setSetting("ai_provider_error", null);
    clearProviderChoiceCache();
    void logActivity({ email: (await currentUser())?.email ?? "" }, "settings.ai_provider", `${choice.provider}${choice.model ? ` ${choice.model}` : ""}`);
    return NextResponse.json(await state(await tenantOf()));
  } catch (err) {
    return NextResponse.json({ ...errorBody(err instanceof Error ? err.message : "Could not save") }, { status: 500 });
  }
});

// Test the chosen AI with one tiny request, so a wrong key shows up here and
// not as a customer waiting.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { provider?: string; model?: string };
  try { body = await req.json(); } catch { body = {}; }
  const prompt = { contents: "Reply with the single word: ready", config: { maxOutputTokens: 16 } };
  try {
    if (body.provider === "anthropic" || body.provider === "openai") {
      const saved = await readTenantSecret(PROVIDER_SECRET[body.provider]);
      if (saved.unreadable) return NextResponse.json({ ok: false, error: unreadableSecretMessage(PROVIDER_SECRET[body.provider]) });
      const key = saved.value.trim();
      if (!key) return NextResponse.json({ ok: false, error: "No key saved for this provider yet." });
      const model = modelFor(body.provider, body.model ?? null, false);
      const r = await runOnProvider(body.provider, key, prompt, model, false);
      return NextResponse.json({ ok: !!r.text, model, reply: r.text.slice(0, 40) });
    }
    const g = await genai("classify");
    const r = await g.models.generateContent({ model: "gemini-2.5-flash-lite", ...prompt });
    return NextResponse.json({ ok: !!(r.text ?? "").trim(), model: "Gemini", reply: (r.text ?? "").trim().slice(0, 40) });
  } catch (err) {
    // The provider's own words (e.g. "invalid x-api-key"), never the key.
    return NextResponse.json({ ok: false, ...errorBody((err instanceof Error ? err.message : String(err)).slice(0, 200)) });
  }
});
