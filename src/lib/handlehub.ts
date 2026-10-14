// Handle Hub — branded WhatsApp entry points surfaced everywhere as per-source
// TRACKED links + QR codes, so every conversation's origin (which QR / ad / post)
// is captured. Multiple entry points (numbers) are supported — e.g. a PPC
// number and an organic number can each run their own set of tracked sources.
// The @handle becomes the prettier front once Meta's Cloud API exposes
// username click-to-chat.
//
// Attribution: each source embeds its ref code as INVISIBLE zero-width
// characters appended after the greeting — the customer's prefilled (and
// sent) message reads clean, with nothing bracketed or odd-looking, in their
// own WhatsApp thread. On the first inbound the webhook decodes it, records
// the touch, tags the contact's source, and strips it before anything
// downstream (chatbot, Live Chat, LeadSquared) ever sees it. Best-effort — if
// the customer deletes the prefilled text, the chat still works, just
// unattributed. Old links already handed out used a visible "[ref:CODE]"
// bracket — parseRef/stripRef still recognize that format too.

import { randomBytes } from "crypto";
import { db } from "./supabase";
import { runUnscoped } from "./tenantstore";
import QRCode from "qrcode";
import { hasAttribution, type UtmSet } from "./attribution";

export interface HandleEntryPoint {
  id: string; label: string; number: string; handle: string; greeting: string; createdAt: string;
}
export interface HandleSource {
  id: string; entryPointId: string; label: string; refCode: string; kind: string;
  // Optional prefilled text just for this source — empty falls back to the
  // entry point's greeting. Needed for Google Ads Message assets, where each
  // campaign supplies its own starter message on the same number (0067).
  message: string;
  // The /s/<slug> short form. null until 0091 is applied (or for a row created
  // in the gap between this code deploying and that migration running).
  shortSlug: string | null;
  // Short-link opens. Deliberately separate from `touches`, which the inbound
  // webhook increments and which means "conversations actually started".
  shortClicks: number;
  touches: number; lastTouchAt: string | null; createdAt: string;
}
const DEFAULT_GREETING = "Hi! I'd like to know more.";

// wa.me needs a number in FULL INTERNATIONAL FORMAT, and it fails in the worst
// possible way without one: the link still looks right, still builds, and
// simply does not reach the business.
//
// All three entry points were stored as bare 10-digit numbers — "9266090124"
// instead of "919266090124" — so every tracked link, QR code and short link in
// the system pointed at wa.me/9266090124. WhatsApp reads a leading 92 as
// Pakistan. Google Business Profile refused the link outright ("Invalid
// WhatsApp click to chat link"), which is how it was finally noticed, after
// weeks of QR codes and ad assets carrying it.
//
// Nothing normalised, validated or warned. This is that check. It is
// deliberately a REJECTION rather than a silent "helpfully add 91": guessing a
// country would be right for India and wrong everywhere else, and a number
// saved under the wrong country is the same invisible failure with a different
// cause.
const MIN_MSISDN = 11;   // a country code (1-3) plus a national number
const MAX_MSISDN = 15;   // E.164's own ceiling

/** What is wrong with this number, or null when it is usable. */
export function entryPointNumberProblem(raw: string): string | null {
  const n = (raw || "").replace(/\D/g, "");
  if (!n) return "A WhatsApp number is required";
  if (n.length < MIN_MSISDN) {
    return `Include the country code — "${n}" is ${n.length} digits, which is a national number. An Indian mobile becomes 91${n}. wa.me links built from a bare number do not reach anyone.`;
  }
  if (n.length > MAX_MSISDN) return `That is ${n.length} digits; a phone number is at most ${MAX_MSISDN}`;
  if (n.startsWith("0")) return "Drop the leading 0 — it is a national dialling prefix, not part of the international number";
  return null;
}

// ── Entry points (CRUD) — one per WhatsApp number ─────────────────────────────
function mapEntryPoint(r: Record<string, unknown>): HandleEntryPoint {
  return {
    id: r.id as string, label: (r.label as string) ?? "", number: (r.number as string) ?? "",
    handle: (r.handle as string) ?? "", greeting: (r.greeting as string) || DEFAULT_GREETING,
    createdAt: r.created_at as string,
  };
}

export async function listEntryPoints(): Promise<HandleEntryPoint[]> {
  const { data } = await db().from("wa_handle_entry_points").select("*").order("created_at", { ascending: true });
  return (data ?? []).map(r => mapEntryPoint(r as Record<string, unknown>));
}

export async function createEntryPoint(p: { label?: string; number: string; handle?: string; greeting?: string }): Promise<HandleEntryPoint> {
  const number = (p.number || "").replace(/\D/g, "");
  const problem = entryPointNumberProblem(number);
  if (problem) throw new Error(problem);
  const ins = await db().from("wa_handle_entry_points").insert({
    label: (p.label || "").trim().slice(0, 80) || `WhatsApp ${number.slice(-4)}`,
    number,
    handle: (p.handle || "").replace(/^@+/, "").trim().slice(0, 60),
    greeting: (p.greeting || "").trim().slice(0, 300) || DEFAULT_GREETING,
  }).select().single();
  if (ins.error || !ins.data) throw new Error(ins.error?.message || "Could not create entry point");
  return mapEntryPoint(ins.data as Record<string, unknown>);
}

export async function updateEntryPoint(id: string, p: { label?: string; number?: string; handle?: string; greeting?: string }): Promise<void> {
  const patch: Record<string, unknown> = {};
  if (p.label !== undefined) patch.label = p.label.trim().slice(0, 80);
  // An edit that blanks the number would silently break every tracked link and
  // ad landing page on it — reject rather than store an unusable entry point.
  if (p.number !== undefined) {
    const number = p.number.replace(/\D/g, "");
    const problem = entryPointNumberProblem(number);
    if (problem) throw new Error(problem);
    patch.number = number;
  }
  if (p.handle !== undefined) patch.handle = p.handle.replace(/^@+/, "").trim().slice(0, 60);
  if (p.greeting !== undefined) patch.greeting = (p.greeting || "").trim().slice(0, 300) || DEFAULT_GREETING;
  if (Object.keys(patch).length) await db().from("wa_handle_entry_points").update(patch).eq("id", id);
}

// Cascades — deleting an entry point deletes its sources too (FK on delete cascade).
export async function deleteEntryPoint(id: string): Promise<void> {
  await db().from("wa_handle_entry_points").delete().eq("id", id);
}

// ── Sources (CRUD) — each belongs to exactly one entry point ─────────────────
function mapSource(r: Record<string, unknown>): HandleSource {
  return {
    id: r.id as string, entryPointId: (r.entry_point_id as string) ?? "", label: (r.label as string) ?? "",
    refCode: (r.ref_code as string) ?? "", kind: (r.kind as string) ?? "link",
    message: (r.message as string | null) ?? "",
    shortSlug: (r.short_slug as string | null) ?? null, shortClicks: (r.short_clicks as number) ?? 0,
    touches: (r.touches as number) ?? 0,
    lastTouchAt: (r.last_touch_at as string | null) ?? null, createdAt: r.created_at as string,
  };
}

export async function listSources(): Promise<HandleSource[]> {
  const { data } = await db().from("wa_handle_sources").select("*").order("created_at", { ascending: false });
  return (data ?? []).map(r => mapSource(r as Record<string, unknown>));
}

const genCode = () => Math.random().toString(36).slice(2, 9);   // 7-char base36

// Columns added by a migration later than the table itself, newest first. An
// insert sheds them in this order when the database has not caught up yet.
const OPTIONAL_SOURCE_COLS = ["short_slug", "message"] as const;
const missingColumn = (e: { code?: string } | null): boolean =>
  e?.code === "42703" || e?.code === "PGRST204";

export async function createSource(p: { entryPointId: string; label: string; kind?: string; message?: string }): Promise<HandleSource> {
  if (!p.entryPointId) throw new Error("Pick which WhatsApp number this tracked link should use");
  const label = (p.label || "").trim().slice(0, 80) || "Untitled source";
  const kind = (p.kind || "link").trim().slice(0, 20);
  const message = (p.message || "").trim().slice(0, 300);
  for (let i = 0; i < 6; i++) {
    const row: Record<string, unknown> = {
      entry_point_id: p.entryPointId, label, ref_code: genCode(), kind, short_slug: mintShortSlug(),
    };
    if (message) row.message = message;
    let ins = await db().from("wa_handle_sources").insert(row).select().single();
    // Pre-migration safety: keep saving until the columns exist, rather than
    // failing every source create. Newest migration dropped first, because a
    // missing-column error does not say WHICH column is missing — so the only
    // reliable move is to shed the most recently added one and ask again.
    for (const col of OPTIONAL_SOURCE_COLS) {
      if (!ins.error || !missingColumn(ins.error) || !(col in row)) continue;
      delete row[col];
      ins = await db().from("wa_handle_sources").insert(row).select().single();
    }
    if (!ins.error && ins.data) return mapSource(ins.data as Record<string, unknown>);
  }
  throw new Error("Could not allocate a unique ref code");
}

// Edit a source in place — the ref code must survive, because it's already
// live inside ads and links that are out in the world.
export async function updateSource(id: string, p: { label?: string; kind?: string; message?: string }): Promise<void> {
  const patch: Record<string, unknown> = {};
  if (p.label !== undefined) patch.label = p.label.trim().slice(0, 80) || "Untitled source";
  if (p.kind !== undefined) patch.kind = p.kind.trim().slice(0, 20);
  if (p.message !== undefined) patch.message = p.message.trim().slice(0, 300) || null;
  if (!Object.keys(patch).length) return;
  const { error } = await db().from("wa_handle_sources").update(patch).eq("id", id);
  if (error && (error.code === "42703" || error.code === "PGRST204") && "message" in patch) {
    delete patch.message;
    if (Object.keys(patch).length) await db().from("wa_handle_sources").update(patch).eq("id", id);
    throw new Error("Saved, but the starter message needs migration 0067_handle_source_message.sql");
  }
  if (error) throw error;
}

export async function deleteSource(id: string): Promise<void> {
  await db().from("wa_handle_sources").delete().eq("id", id);
}

// ── Invisible ref encoding — zero-width characters, nothing visible ──────────
// U+200B/U+200C encode bits 0/1; U+200D×3 marks where the payload starts. A
// 4-bit length prefix (code length − 1, so 1–16 chars fit) precedes the 6-bit
// chunks (2^6=64 ≥ 36 base36 symbols) — codes aren't always exactly 7 chars
// (Math.random().toString(36) can occasionally yield fewer), so the length is
// encoded rather than assumed.
const ZW0 = "\u200B", ZW1 = "\u200C", ZW_MARK = "\u200D\u200D\u200D";
const B36 = "0123456789abcdefghijklmnopqrstuvwxyz";

function encodeInvisibleRef(code: string): string {
  const c = code.toLowerCase();
  if (!c.length || c.length > 16) return "";
  let bits = (c.length - 1).toString(2).padStart(4, "0");
  for (const ch of c) {
    const v = B36.indexOf(ch);
    if (v < 0) return "";
    bits += v.toString(2).padStart(6, "0");
  }
  return ZW_MARK + [...bits].map(b => (b === "1" ? ZW1 : ZW0)).join("");
}

function decodeInvisibleRef(text: string): string | null {
  const idx = (text || "").indexOf(ZW_MARK);
  if (idx < 0) return null;
  let bits = "";
  for (let i = idx + ZW_MARK.length; i < text.length; i++) {
    const ch = text[i];
    if (ch === ZW0) bits += "0";
    else if (ch === ZW1) bits += "1";
    else break;
  }
  if (bits.length < 4) return null;
  const len = parseInt(bits.slice(0, 4), 2) + 1;
  const need = 4 + len * 6;
  if (bits.length < need) return null;
  const chars: string[] = [];
  for (let i = 4; i < need; i += 6) {
    const v = parseInt(bits.slice(i, i + 6), 2);
    if (v >= B36.length) return null;   // corrupted/edited payload
    chars.push(B36[v]);
  }
  return chars.join("");
}

function stripInvisibleRef(text: string): string {
  const idx = (text || "").indexOf(ZW_MARK);
  if (idx < 0) return text || "";
  let end = idx + ZW_MARK.length;
  while (end < text.length && (text[end] === ZW0 || text[end] === ZW1)) end++;
  return text.slice(0, idx) + text.slice(end);
}

// ── Tracked link + QR ────────────────────────────────────────────────────────
// The exact prefilled text a source sends: its own message when set, else the
// entry point's greeting, with the invisible ref code appended.
//
// This is also what goes in a Google Ads "Message asset" starter-message box.
// Those assets take a phone number and a message and nothing else — no URL — so
// the message is the ONLY place a tracking code can live. parseRef finds the
// code anywhere in the text, so trailing it is fine.
export function starterMessage(
  entryPoint: Pick<HandleEntryPoint, "greeting">,
  source: Pick<HandleSource, "refCode"> & { message?: string | null },
): string {
  const body = (source.message || "").trim() || entryPoint.greeting;
  return `${body}${encodeInvisibleRef(source.refCode)}`;
}

export function trackedLink(
  entryPoint: Pick<HandleEntryPoint, "number" | "handle" | "greeting">,
  source: Pick<HandleSource, "refCode"> & { message?: string | null },
): string | null {
  if (!entryPoint.number) return null;
  return `https://wa.me/${entryPoint.number}?text=${encodeURIComponent(starterMessage(entryPoint, source))}`;
}

// ── Short links (/s/<slug>) ──────────────────────────────────────────────────
//
// trackedLink() above produces a 532-character URL, and about 440 of those are
// the invisible ref code: 49 zero-width characters, each percent-encoding to
// nine bytes. It is a perfectly good link for a QR code or an href, and an
// unusable one for an Instagram bio, a poster, an SMS or a WhatsApp forward.
//
// So /s/<slug> 302s to it. The payload is NOT shortened — it is the thing the
// inbound webhook decodes, and re-encoding it would strand every link already
// printed. The customer still lands in WhatsApp with the same prefilled,
// attributed message; only the URL they were handed is short.
//
// The redirect target is computed from the source at request time rather than
// stored, so editing the greeting, the per-source message or the number keeps
// every short link already in the world correct instead of silently stale.
//
// NOT for Google Ads. bridgeUrl()/`/chat` exists because Google requires the
// destination to stay on a domain you own and treats an automatic bounce to
// wa.me as a destination mismatch — a 302 is exactly what gets an ad
// disapproved. Short links are for the places a bare wa.me link goes today.

// No 0/O/o, 1/l/I. These get printed on posters and read out over the phone,
// and a slug nobody can transcribe is not short, it is broken.
const SLUG_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";   // 31 symbols
const SLUG_LEN = 5;                                        // 31^5 ≈ 28.6M

// crypto, not Math.random: a collision hands two businesses the same public URL
// and routes somebody to the wrong company's WhatsApp. The unique index in 0091
// is the backstop; this is what stops it being reached. Rejection sampling
// (248 = 31×8) keeps every symbol equally likely where a bare modulo would
// bias the first eight.
export function mintShortSlug(): string {
  let out = "";
  while (out.length < SLUG_LEN) {
    for (const b of randomBytes(SLUG_LEN)) {
      if (b < 248) out += SLUG_ALPHABET[b % SLUG_ALPHABET.length];
      if (out.length >= SLUG_LEN) break;
    }
  }
  return out;
}

// A custom slug someone typed. Returns null when it cannot be used, so the
// caller reports a refusal rather than quietly storing something unreachable.
//
// Lowercased because the URL is case-sensitive but the poster it is printed on
// is not — "/s/DS360" and "/s/ds360" must not be two different links.
export function normalizeSlug(raw: string): string | null {
  const v = (raw || "").trim().toLowerCase().replace(/^\/+|\/+$/g, "");
  if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(v)) return null;
  if (v.endsWith("-") || v.includes("--")) return null;
  return v;
}

export function shortUrl(origin: string, slug: string): string {
  return `${origin.replace(/\/$/, "")}/s/${slug}`;
}

// Give a source a slug if it has none. Idempotent, and returns the existing one
// untouched — a slug that is already printed somewhere must never be reissued.
//
// This is the safety net for rows created in the gap between this code shipping
// and 0091 being applied; 0091 backfills everything that existed before it.
export async function ensureShortSlug(sourceId: string): Promise<string | null> {
  try {
    const { data } = await db().from("wa_handle_sources").select("short_slug").eq("id", sourceId).maybeSingle();
    const existing = (data as { short_slug?: string | null } | null)?.short_slug;
    if (existing) return existing;
    for (let i = 0; i < 6; i++) {
      const slug = mintShortSlug();
      const { error } = await db().from("wa_handle_sources").update({ short_slug: slug }).eq("id", sourceId);
      if (!error) return slug;
      if (missingColumn(error)) return null;   // 0091 not applied yet
    }
    return null;
  } catch { return null; }   // a short link is a convenience; never break the page
}

// Set a chosen slug ("ds360"). Throws with a usable message — this one is
// driven by a person typing into a field, and silence would read as success.
export async function setShortSlug(sourceId: string, raw: string): Promise<string> {
  const slug = normalizeSlug(raw);
  if (!slug) throw new Error("Use 2–31 characters: letters, numbers and single hyphens, starting with a letter or number");
  const { error } = await db().from("wa_handle_sources").update({ short_slug: slug }).eq("id", sourceId);
  if (error) {
    if (missingColumn(error)) throw new Error("Short links need migration 0091_handle_source_short_link.sql");
    // 23505 is the unique index in 0091 doing its job.
    if (error.code === "23505") throw new Error(`/s/${slug} is already taken — pick another`);
    throw error;
  }
  return slug;
}

export interface ShortLinkTarget {
  source: HandleSource;
  entryPoint: HandleEntryPoint;
  tenantId: string | null;
  link: string;
}

// Resolve a public /s/<slug>.
//
// Deliberately UNSCOPED. The request arrives with no session and no tenant —
// the slug is what establishes which business it belongs to, exactly as a
// site_key does for the web-chat widget. That is also why 0091 makes the slug
// globally unique: a per-tenant slug could not answer this question at all.
//
// The tenant it resolves to is returned rather than adopted here, so the caller
// opens the context around whatever it does next and this stays a pure lookup.
export async function resolveShortLink(slug: string): Promise<ShortLinkTarget | null> {
  const s = normalizeSlug(slug);
  if (!s) return null;
  return runUnscoped(async () => {
    const { data } = await db().from("wa_handle_sources").select("*").eq("short_slug", s).maybeSingle();
    if (!data) return null;
    const row = data as Record<string, unknown>;
    const source = mapSource(row);
    if (!source.entryPointId) return null;
    const { data: epRow } = await db().from("wa_handle_entry_points").select("*").eq("id", source.entryPointId).maybeSingle();
    if (!epRow) return null;
    const entryPoint = mapEntryPoint(epRow as Record<string, unknown>);
    const link = trackedLink(entryPoint, source);
    if (!link) return null;   // entry point left without a number — no link to send them to
    return { source, entryPoint, tenantId: (row.tenant_id as string | null) ?? null, link };
  });
}

// Count an open. Never throws and never blocks the redirect — a visitor must
// reach WhatsApp whether or not the counter moves.
export async function recordShortClick(id: string): Promise<void> {
  try {
    const { data } = await db().from("wa_handle_sources").select("short_clicks").eq("id", id).maybeSingle();
    const clicks = ((data as { short_clicks?: number } | null)?.short_clicks ?? 0) + 1;
    await db().from("wa_handle_sources")
      .update({ short_clicks: clicks, short_last_click_at: new Date().toISOString() }).eq("id", id);
  } catch { /* soft metric */ }
}

export async function qrDataUrl(link: string): Promise<string> {
  return QRCode.toDataURL(link, { width: 320, margin: 1 });
}

// ── Bridge page (/chat) ──────────────────────────────────────────────────────
// Some ad surfaces can't carry a wa.me link at all. Google Ads in particular
// requires the destination to be a domain you own AND forbids auto-redirecting
// off it, so pointing a final URL (or a 302) straight at wa.me risks
// disapproval. The supported shape is: the ad lands on /chat?src=… on our own
// domain and the CUSTOMER taps through to WhatsApp — which also lets the
// tracked ref code ride along, so Google traffic is attributed properly
// instead of being guessed at.
//
// `src` accepts either a source's ref code (canonical — survives a relabel) or
// the slug of its label (readable inside an ad URL). Unknown or missing src
// falls back to the first entry point with NO code: the chat still opens, just
// unattributed, which beats a dead ad destination.
const slugify = (s: string) => (s || "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

export interface BridgeTarget {
  entryPoint: HandleEntryPoint;
  source: HandleSource | null;   // null → resolved nothing; link carries no ref code
  link: string;
  // The session code embedded in `link` instead of the source code, when the
  // visitor arrived carrying attribution (0078). null = the link carries the
  // plain source code, which is the pre-0078 behaviour.
  sessionRefCode: string | null;
}

// `attribution` is this VISITOR's identifiers, forwarded by the landing page.
// Minting happens here rather than in the page so the "only carry a ref code to
// that source's own number" rule below stays in one place — overriding the code
// from outside would quietly reintroduce the bug that rule exists to prevent.
export async function resolveBridgeTarget(
  src: string,
  attribution?: { sclxId?: string | null; gclid?: string | null; pagePath?: string | null; utm?: UtmSet },
): Promise<BridgeTarget | null> {
  // Only entry points that can actually produce a link — a number blanked out
  // by an edit must not become the fallback and break every ad landing here.
  const entryPoints = (await listEntryPoints()).filter(e => e.number);
  if (!entryPoints.length) return null;

  let found: HandleSource | null = null;
  const key = (src || "").trim();
  if (key) {
    found = await resolveRef(key);                     // ref code first — always unique
    // Label slugs are a convenience for readable ad URLs (bridgeUrl itself
    // hands out ref codes). Shape-guarded so a public request can't turn this
    // into an arbitrary scan, and AMBIGUOUS matches resolve to nothing rather
    // than silently picking whichever source was created most recently.
    if (!found && /^[a-z0-9][a-z0-9-]{0,63}$/.test(slugify(key))) {
      const want = slugify(key);
      const hits = (await listSources()).filter(s => slugify(s.label) === want);
      found = hits.length === 1 ? hits[0] : null;
    }
  }

  // Bound to a const so the closure below narrows (a `let` would not).
  const matched = found;
  const own = matched ? entryPoints.find(e => e.id === matched.entryPointId) : undefined;
  const entryPoint = own ?? entryPoints[0];
  // Only carry the ref code when we're actually sending them to that source's
  // OWN number. Falling back to another line with the code still attached would
  // book the conversation in the CRM under a source it didn't come from.
  const source = own ? matched : null;

  // A visitor carrying a GCLID gets a SESSION code in the link instead of the
  // source code, so the inbound webhook can resolve them individually.
  //
  // source_ref_code is bound to `source`, not to `matched`: when we are sending
  // them to a different entry point's number the campaign must NOT come along,
  // for the same reason `source` is nulled above — booking the conversation
  // under a source whose number was never used is worse than booking none. The
  // session still carries the GCLID, so the lead is graded either way.
  let sessionRefCode: string | null = null;
  const visitorUtm: UtmSet = { ...(attribution?.utm ?? {}), gclid: attribution?.gclid ?? null };
  if (attribution && (attribution.sclxId || hasAttribution(visitorUtm))) {
    sessionRefCode = await createSessionRef({
      sclxId: attribution.sclxId,
      gclid: attribution.gclid,
      sourceRefCode: source?.refCode ?? null,
      pagePath: attribution.pagePath ?? null,
      utm: attribution.utm,
    });
  }

  const link = trackedLink(entryPoint, { refCode: sessionRefCode ?? source?.refCode ?? "" });
  return link ? { entryPoint, source, link, sessionRefCode } : null;
}

// The public URL to hand to an ad platform for a given source. Ref code (not
// the label slug) so the ad keeps working after the source is renamed.
export function bridgeUrl(origin: string, source: Pick<HandleSource, "refCode">): string {
  return `${origin.replace(/\/$/, "")}/chat?src=${encodeURIComponent(source.refCode)}`;
}

// ── Attribution (inbound) ─────────────────────────────────────────────────────
// Legacy visible format, still recognized for any link already handed out
// before the invisible encoding shipped.
export const REF_RE = /[[(]\s*ref\s*:\s*([a-z0-9]{4,16})\s*[\])]/i;

/**
 * What the zero-width reference in this message LOOKS like, without decoding
 * it and without touching the message body.
 *
 * Measurement only, for the 7-14 Oct strip-rate study. Roughly half of tracked
 * clicks reach us without their code (74 of 151 since 20 September) and that
 * number mixes two different things: people who clicked and never wrote, and
 * codes a WhatsApp client stripped on the way. This tells them apart.
 *
 *   mark   the three-ZWJ marker survived
 *   bits   how many payload characters followed it — a short count means the
 *          code was truncated rather than removed, which is a different bug
 *   stray  zero-width characters present with NO marker, i.e. something ate
 *          the marker but not the payload
 *
 * Returns counts only. Nothing here can reconstruct the text.
 */
export function invisibleRefShape(text: string): { mark: boolean; bits: number; stray: number } {
  const t = text || "";
  const idx = t.indexOf(ZW_MARK);
  if (idx < 0) {
    let stray = 0;
    for (const ch of t) if (ch === ZW0 || ch === ZW1 || ch === "\u200D") stray++;
    return { mark: false, bits: 0, stray };
  }
  let bits = 0;
  for (let i = idx + ZW_MARK.length; i < t.length; i++) {
    const ch = t[i];
    if (ch === ZW0 || ch === ZW1) bits++; else break;
  }
  return { mark: true, bits, stray: 0 };
}

export function parseRef(text: string): string | null {
  const inv = decodeInvisibleRef(text || "");
  if (inv) return inv;
  const m = (text || "").match(REF_RE);
  return m ? m[1].toLowerCase() : null;
}

export function stripRef(text: string): string {
  return stripInvisibleRef(text || "").replace(REF_RE, "").replace(/\s{2,}/g, " ").trim();
}

export async function resolveRef(code: string): Promise<HandleSource | null> {
  const c = (code || "").toLowerCase().trim();
  if (!c) return null;
  const { data } = await db().from("wa_handle_sources").select("*").eq("ref_code", c).maybeSingle();
  return data ? mapSource(data as Record<string, unknown>) : null;
}

// ── Session-level refs (0078) ────────────────────────────────────────────────
//
// resolveRef answers "which campaign link was this?". These answer "which
// visitor, and what was their GCLID?" — which is the thing Google Ads bidding
// needs, and the thing a source code structurally cannot carry because every
// visitor who clicks the same ad shares it.
//
// The code is short and the ROW carries the payload, because the invisible
// encoder above tops out at 16 base36 chars and an sclx_id is 31 chars with an
// underscore in it.

// 12 chars: 36^12 ≈ 4.7e18, and — the load-bearing part — a source ref_code is
// always exactly 7 (genCode above), so a session code can never be mistaken for
// one. That is what makes resolving session-first safe rather than merely
// unlikely to collide.
const SESSION_CODE_LEN = 12;

// crypto, not Math.random. A collision here would attribute one visitor's GCLID
// to a different visitor — silently, and in the direction that corrupts bidding
// data rather than merely losing it. The unique index is the backstop; this is
// what stops it ever being reached.
function mintSessionCode(): string {
  let out = "";
  while (out.length < SESSION_CODE_LEN) {
    for (const b of randomBytes(SESSION_CODE_LEN)) {
      // 252 = 36*7: rejecting the top 4 values keeps every symbol equally
      // likely, where a bare modulo would bias the first four.
      if (b < 252) out += B36[b % 36];
      if (out.length >= SESSION_CODE_LEN) break;
    }
  }
  return out;
}

export type SessionRef = {
  refCode: string;
  sclxId: string | null;
  gclid: string | null;
  sourceRefCode: string | null;
  /** What the ad platform put in the URL — see attribution.ts (0108). */
  utm: UtmSet;
};

// Called by /chat when a visitor arrives carrying attribution. Returns the code
// to embed in the invisible ref, or null on ANY failure — the caller then falls
// back to the plain source ref, which is today's behaviour. A visitor must never
// be held up, or lose their way to WhatsApp, for the sake of a tracking row.
export async function createSessionRef(p: {
  sclxId?: string | null;
  gclid?: string | null;
  sourceRefCode?: string | null;
  pagePath?: string | null;
  utm?: UtmSet;
}): Promise<string | null> {
  // No attribution to carry means no reason for a session row: the plain source
  // code already says everything we know.
  //
  // This used to require a gclid or an sclx_id, which quietly meant GOOGLE
  // PAID ONLY. A visitor from a Facebook post, an organic search, a newsletter
  // or a partner link carries UTM parameters and no click id, so no row was
  // minted and every trace of where they came from was dropped at the door —
  // the exact traffic the question "organic, paid, Google, Facebook?" is
  // about. Any signal now earns a row (0108).
  const utm: UtmSet = { ...(p.utm ?? {}), gclid: p.gclid ?? p.utm?.gclid ?? null };
  if (!p.sclxId && !hasAttribution(utm)) return null;
  try {
    const refCode = mintSessionCode();
    const { error } = await db().from("wa_session_refs").insert({
      ref_code: refCode,
      sclx_id: p.sclxId || null,
      gclid: p.gclid || null,
      source_ref_code: p.sourceRefCode || null,
      page_path: p.pagePath || null,
      utm_source: utm.source || null,
      utm_medium: utm.medium || null,
      utm_campaign: utm.campaign || null,
      utm_term: utm.term || null,
      utm_content: utm.content || null,
      fbclid: utm.fbclid || null,
    });
    if (error) {
      console.error(`[handlehub] createSessionRef (migration 0078 applied?): ${error.message}`);
      return null;
    }
    return refCode;
  } catch (err) {
    console.error("[handlehub] createSessionRef threw:", err);
    return null;
  }
}

// Resolve a parsed ref as a SESSION code. Returns null when it is a plain source
// code, and the caller then uses resolveRef() exactly as before.
//
// The length guard is not an optimisation for its own sake: every organic
// tracked-link inbound would otherwise pay for a miss on this table, and a
// 7-char source code cannot be a session code by construction.
export async function resolveSessionRef(code: string): Promise<SessionRef | null> {
  const c = (code || "").toLowerCase().trim();
  if (c.length !== SESSION_CODE_LEN) return null;
  try {
    const { data } = await db()
      .from("wa_session_refs")
      .select("ref_code, sclx_id, gclid, source_ref_code, utm_source, utm_medium, utm_campaign, utm_term, utm_content, fbclid")
      .eq("ref_code", c)
      .maybeSingle();
    if (!data) return null;
    const r = data as Record<string, string | null>;
    return {
      refCode: r.ref_code as string,
      sclxId: r.sclx_id,
      gclid: r.gclid,
      sourceRefCode: r.source_ref_code,
      utm: {
        source: r.utm_source, medium: r.utm_medium, campaign: r.utm_campaign,
        term: r.utm_term, content: r.utm_content,
        gclid: r.gclid, fbclid: r.fbclid,
      },
    };
  } catch (err) {
    console.error("[handlehub] resolveSessionRef threw:", err);
    return null;
  }
}

// Soft metric — how many minted sessions actually produced a message. Never throws.
export async function markSessionRefMatched(refCode: string, waId: string): Promise<void> {
  try {
    await db().from("wa_session_refs")
      .update({ matched_at: new Date().toISOString(), matched_wa_id: waId })
      .eq("ref_code", refCode);
  } catch { /* soft — never break the inbound path */ }
}

// Increment the touch counter (soft metric; read-modify-write is fine). Never throws.
export async function recordTouch(id: string): Promise<void> {
  try {
    const { data } = await db().from("wa_handle_sources").select("touches").eq("id", id).maybeSingle();
    const touches = ((data as { touches?: number } | null)?.touches ?? 0) + 1;
    await db().from("wa_handle_sources").update({ touches, last_touch_at: new Date().toISOString() }).eq("id", id);
  } catch { /* soft metric — never break the inbound path */ }
}
