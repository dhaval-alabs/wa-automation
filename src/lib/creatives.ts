// Campaign creatives: one image per template per round, kept by Mindbird.
//
// See 0130 and docs/superpowers/specs/2026-11-25-campaign-creatives-design.md.
//
// ── Saving (PUT /api/creatives) ─────────────────────────────────────────────
// The campaign's system sends a whole round at once. Each image is downloaded
// through the SSRF guard, checked as a real JPEG/PNG under 5 MB, and stored as
// Mindbird's own content-addressed copy: a new picture always gets a new URL,
// so neither Meta nor our CDN can serve an old one from cache, and a file
// deleted or moved on the caller's side cannot break messages already waiting.
//
// ── Choosing (rules and broadcasts) ─────────────────────────────────────────
// At SEND time: the round's image for the template, else the round's default,
// else none. The round is the one the message is about (the person's session),
// never simply the newest, so people waiting for an older session's reminders
// keep getting that session's creative after the next one goes live.
//
// Every query filters by the business EXPLICITLY: the company runs on the
// unconfined service client (tenantcontext.ts), so row-level security alone
// would let it read every business's rounds. Callers pass aiTenantId().

import { db } from "./supabase";
import { safeFetch } from "./ssrf";
import { checkHeaderImage, MAX_HEADER_IMAGE_BYTES } from "./imagecheck";
import { uploadPublic } from "./mediastore";

export const SET_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const TEMPLATE_RE = /^[a-z0-9_]{1,512}$/;   // Meta template names: lowercase, digits, underscores
const MAX_ITEMS = 40;

export interface CreativeItemInput { template: string | null; imageUrl: string }

export interface CreativeSetInput {
  set: string;
  ref: string;
  label: string | null;
  startsAt: string | null;
  batchName: string | null;
  setBatchName: string | null;
  current: boolean;
  version: number;
  items: CreativeItemInput[];
}

export interface ItemResult {
  template: string | null;
  status: "stored" | "unchanged" | "refused";
  imageUrl?: string;
  reason?: string;
  warning?: string;
  /** A refused replacement keeps the image that was there before. */
  keptPrevious?: boolean;
}

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max ? t : null;
};

/** The request body, checked. Never trusts a tenant from it: that comes from the API key. */
export function parseCreativeSet(body: unknown): { ok: true; value: CreativeSetInput } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Send a JSON object." };
  const b = body as Record<string, unknown>;
  const set = str(b.set, 40);
  if (!set || !SET_KEY_RE.test(set)) return { ok: false, error: "set must be lowercase letters, digits, - or _ (up to 40)." };
  const ref = str(b.ref, 120);
  if (!ref) return { ok: false, error: "ref is required (up to 120 characters)." };
  const version = Number(b.version);
  if (!Number.isSafeInteger(version) || version <= 0) return { ok: false, error: "version must be a positive whole number (for example the save time in milliseconds)." };
  let startsAt: string | null = null;
  if (b.startsAt !== undefined && b.startsAt !== null && b.startsAt !== "") {
    const t = Date.parse(String(b.startsAt));
    if (!Number.isFinite(t)) return { ok: false, error: "startsAt is not a date." };
    startsAt = new Date(t).toISOString();
  }
  if (!Array.isArray(b.items)) return { ok: false, error: "items must be a list." };
  if (b.items.length > MAX_ITEMS) return { ok: false, error: `At most ${MAX_ITEMS} images per round.` };
  const items: CreativeItemInput[] = [];
  const keys = new Set<string>();
  for (const raw of b.items as Record<string, unknown>[]) {
    const template = raw?.template === null || raw?.template === undefined || raw?.template === "" ? null : str(raw.template, 512);
    if (raw?.template && (!template || !TEMPLATE_RE.test(template))) return { ok: false, error: `"${String(raw.template).slice(0, 60)}" is not a template name.` };
    const imageUrl = str(raw?.imageUrl, 2000);
    if (!imageUrl || !/^https:\/\//i.test(imageUrl)) return { ok: false, error: `The image for ${template ?? "the default"} must be an https link.` };
    const key = template ?? "";
    if (keys.has(key)) return { ok: false, error: `${template ?? "The default"} is listed twice.` };
    keys.add(key);
    items.push({ template, imageUrl });
  }
  return {
    ok: true,
    value: {
      set, ref, version, startsAt, items,
      label: str(b.label, 80),
      batchName: str(b.batchName, 80),
      setBatchName: str(b.setBatchName, 80),
      current: b.current === true,
    },
  };
}

/** Download at most 5 MB (+1 byte, to tell "too big" from "exactly 5 MB"), through the SSRF guard. */
export async function fetchImageBytes(url: string, fetcher: typeof safeFetch = safeFetch): Promise<Uint8Array> {
  const res = await fetcher(url, { headers: { Accept: "image/jpeg,image/png,*/*;q=0.1" } });
  if (!res.ok) throw new Error(`Could not download the image (HTTP ${res.status}).`);
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_HEADER_IMAGE_BYTES) {
    throw new Error(`The image is ${(declared / 1024 / 1024).toFixed(1)} MB. WhatsApp allows at most 5 MB.`);
  }
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_HEADER_IMAGE_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error("The image is over 5 MB. WhatsApp allows at most 5 MB.");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

interface StoredRow { template_key: string; image_url: string; source_url: string | null; sha256: string }

export interface SaveDeps {
  fetchBytes?: (url: string) => Promise<Uint8Array>;
  store?: (bytes: Uint8Array, mime: string, name: string, tenantId: string) => Promise<string>;
}

const defaultStore = async (bytes: Uint8Array, mime: string, name: string, tenantId: string) =>
  uploadPublic(new File([bytes.slice().buffer as ArrayBuffer], name, { type: mime }), tenantId, { source: "upload" });

/**
 * Save one round's creatives. Images whose link has not changed since the last
 * save are kept without downloading again; a refused replacement keeps the
 * previous image for that template and says so.
 */
export async function saveCreativeSet(tenantId: string, input: CreativeSetInput, deps: SaveDeps = {}): Promise<{ ignored: boolean; reason?: string; items: ItemResult[] }> {
  const fetchBytes = deps.fetchBytes ?? ((u: string) => fetchImageBytes(u));
  const store = deps.store ?? defaultStore;
  const client = db();

  const { data: refRow } = await client.from("wa_creative_refs").select("version")
    .eq("tenant_id", tenantId).eq("set_key", input.set).eq("ref", input.ref).maybeSingle();
  // An OLDER save arriving late must not put old images back. The same version
  // again is a deliberate "send again", so it goes through.
  if (refRow && Number(refRow.version) > input.version) {
    return { ignored: true, reason: "A newer save of this round is already in Mindbird.", items: [] };
  }

  const { data: existingRows } = await client.from("wa_creatives").select("template_key, image_url, source_url, sha256")
    .eq("tenant_id", tenantId).eq("set_key", input.set).eq("ref", input.ref);
  const existing = new Map(((existingRows ?? []) as StoredRow[]).map(r => [r.template_key, r]));

  // The round row first: the images reference it.
  if (input.current) {
    await client.from("wa_creative_refs").update({ is_current: false })
      .eq("tenant_id", tenantId).eq("set_key", input.set).neq("ref", input.ref);
  }
  const { error: refErr } = await client.from("wa_creative_refs").upsert({
    tenant_id: tenantId, set_key: input.set, ref: input.ref,
    label: input.label, starts_at: input.startsAt, batch_name: input.batchName, set_batch_name: input.setBatchName,
    is_current: input.current, version: input.version, updated_at: new Date().toISOString(),
  }, { onConflict: "tenant_id,set_key,ref" });
  if (refErr) throw new Error(refErr.message);

  const results: ItemResult[] = [];
  const keep = new Set<string>();
  for (const item of input.items) {
    const key = item.template ?? "";
    keep.add(key);
    const prev = existing.get(key);
    if (prev && prev.source_url === item.imageUrl) {
      results.push({ template: item.template, status: "unchanged", imageUrl: prev.image_url });
      continue;
    }
    try {
      const bytes = await fetchBytes(item.imageUrl);
      const verdict = checkHeaderImage(bytes);
      if (!verdict.ok) throw new Error(verdict.reason);
      const ext = verdict.facts.mime === "image/png" ? "png" : "jpg";
      const imageUrl = await store(bytes, verdict.facts.mime, `${(item.template ?? "default").slice(0, 60)}.${ext}`, tenantId);
      const { error } = await client.from("wa_creatives").upsert({
        tenant_id: tenantId, set_key: input.set, ref: input.ref, template_key: key,
        image_url: imageUrl, sha256: await sha256Hex(bytes), mime: verdict.facts.mime,
        width: verdict.facts.width, height: verdict.facts.height, bytes: verdict.facts.bytes,
        source_url: item.imageUrl, updated_at: new Date().toISOString(),
      }, { onConflict: "tenant_id,set_key,ref,template_key" });
      if (error) throw new Error(error.message);
      results.push({ template: item.template, status: "stored", imageUrl, ...(verdict.warning ? { warning: verdict.warning } : {}) });
    } catch (e) {
      results.push({
        template: item.template, status: "refused",
        reason: e instanceof Error ? e.message : String(e),
        ...(prev ? { keptPrevious: true, imageUrl: prev.image_url } : {}),
      });
    }
  }

  // Templates no longer in this round lose their image.
  const gone = [...existing.keys()].filter(k => !keep.has(k));
  if (gone.length) {
    await client.from("wa_creatives").delete()
      .eq("tenant_id", tenantId).eq("set_key", input.set).eq("ref", input.ref).in("template_key", gone);
  }
  return { ignored: false, items: results };
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(bytes).digest("hex");
}

// ── Choosing ────────────────────────────────────────────────────────────────

/** The current round of a campaign, or null. */
export async function currentRef(tenantId: string, set: string): Promise<string | null> {
  const { data } = await db().from("wa_creative_refs").select("ref").eq("tenant_id", tenantId).eq("set_key", set).eq("is_current", true).maybeSingle();
  return (data as { ref?: string } | null)?.ref ?? null;
}

export interface ChosenCreative { imageUrl: string; ref: string; fromDefault: boolean }

/**
 * The image for one template in one round: the template's own, else the
 * round's default, else null. With no round given, the campaign's current one.
 */
export async function creativeFor(tenantId: string, set: string, ref: string | null, template: string): Promise<ChosenCreative | null> {
  const round = ref?.trim() || await currentRef(tenantId, set);
  if (!round) return null;
  const { data } = await db().from("wa_creatives").select("template_key, image_url")
    .eq("tenant_id", tenantId).eq("set_key", set).eq("ref", round).in("template_key", [template, ""]);
  const rows = (data ?? []) as { template_key: string; image_url: string }[];
  const own = rows.find(r => r.template_key === template);
  const fallback = rows.find(r => r.template_key === "");
  const pick = own ?? fallback;
  return pick ? { imageUrl: pick.image_url, ref: round, fromDefault: !own } : null;
}

/**
 * The creative for a broadcast to these batches: a round's own batch picks that
 * round; the whole campaign's batch picks the current round. Only when the
 * batches point at exactly one round, so a broadcast to two sessions is never
 * given one session's image silently.
 */
export async function creativeForBatches(tenantId: string, batchNames: string[], template: string): Promise<(ChosenCreative & { set: string; label: string | null }) | null> {
  const names = batchNames.map(n => n.trim()).filter(Boolean);
  if (!names.length) return null;
  const client = db();
  const [{ data: own }, { data: whole }] = await Promise.all([
    client.from("wa_creative_refs").select("set_key, ref, label").eq("tenant_id", tenantId).in("batch_name", names),
    client.from("wa_creative_refs").select("set_key, ref, label").eq("tenant_id", tenantId).in("set_batch_name", names).eq("is_current", true),
  ]);
  const rounds = new Map<string, { set: string; ref: string; label: string | null }>();
  for (const r of [...(own ?? []), ...(whole ?? [])] as { set_key: string; ref: string; label: string | null }[]) {
    rounds.set(`${r.set_key}:${r.ref}`, { set: r.set_key, ref: r.ref, label: r.label });
  }
  if (rounds.size !== 1) return null;
  const [round] = [...rounds.values()];
  const chosen = await creativeFor(tenantId, round.set, round.ref, template);
  return chosen ? { ...chosen, set: round.set, label: round.label } : null;
}

export interface RoundStatus {
  ref: string;
  label: string | null;
  current: boolean;
  version: number;
  items: { template: string | null; imageUrl: string; width: number | null; height: number | null; bytes: number; updatedAt: string }[];
}

/** What Mindbird holds for one round (for the caller's status display). */
export async function roundStatus(tenantId: string, set: string, ref: string): Promise<RoundStatus | null> {
  const client = db();
  const { data: r } = await client.from("wa_creative_refs").select("ref, label, is_current, version").eq("tenant_id", tenantId).eq("set_key", set).eq("ref", ref).maybeSingle();
  if (!r) return null;
  const { data: rows } = await client.from("wa_creatives").select("template_key, image_url, width, height, bytes, updated_at").eq("tenant_id", tenantId).eq("set_key", set).eq("ref", ref);
  const row = r as { ref: string; label: string | null; is_current: boolean; version: number };
  return {
    ref: row.ref, label: row.label, current: row.is_current, version: Number(row.version),
    items: ((rows ?? []) as { template_key: string; image_url: string; width: number | null; height: number | null; bytes: number; updated_at: string }[])
      .map(x => ({ template: x.template_key || null, imageUrl: x.image_url, width: x.width, height: x.height, bytes: x.bytes, updatedAt: x.updated_at })),
  };
}

export interface RuleTemplate { template: string; rules: { name: string; active: boolean }[] }

/**
 * The templates this business's automatic messages send with this campaign's
 * images, and which rules send each one. These are the images that matter: a
 * rule whose template has no image fails its send. Other image templates on the
 * numbers only need one if someone broadcasts with them.
 */
export async function ruleTemplatesForSet(tenantId: string, set: string): Promise<RuleTemplate[]> {
  const { data } = await db().from("wa_api_rules").select("name, active, template_name")
    .eq("tenant_id", tenantId).eq("header_image_mode", "creative").eq("creative_set", set);
  const by = new Map<string, RuleTemplate>();
  for (const r of (data ?? []) as { name: string; active: boolean; template_name: string | null }[]) {
    const t = (r.template_name ?? "").trim();
    if (!t) continue;
    if (!by.has(t)) by.set(t, { template: t, rules: [] });
    by.get(t)!.rules.push({ name: r.name, active: !!r.active });
  }
  return [...by.values()].sort((a, b) => a.template.localeCompare(b.template));
}

/**
 * Which image templates would have no image in this round. A template is
 * covered by its own image or by the round's default.
 */
export function missingTemplates(imageTemplates: string[], items: { template: string | null }[]): string[] {
  if (items.some(i => i.template === null)) return [];
  const have = new Set(items.map(i => i.template));
  return imageTemplates.filter(t => !have.has(t));
}
