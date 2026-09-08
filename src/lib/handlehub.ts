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
import QRCode from "qrcode";

export interface HandleEntryPoint {
  id: string; label: string; number: string; handle: string; greeting: string; createdAt: string;
}
export interface HandleSource {
  id: string; entryPointId: string; label: string; refCode: string; kind: string;
  // Optional prefilled text just for this source — empty falls back to the
  // entry point's greeting. Needed for Google Ads Message assets, where each
  // campaign supplies its own starter message on the same number (0067).
  message: string;
  touches: number; lastTouchAt: string | null; createdAt: string;
}
const DEFAULT_GREETING = "Hi! I'd like to know more.";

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
  if (!number) throw new Error("A WhatsApp number is required");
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
    if (!number) throw new Error("A WhatsApp number is required");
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
    message: (r.message as string | null) ?? "", touches: (r.touches as number) ?? 0,
    lastTouchAt: (r.last_touch_at as string | null) ?? null, createdAt: r.created_at as string,
  };
}

export async function listSources(): Promise<HandleSource[]> {
  const { data } = await db().from("wa_handle_sources").select("*").order("created_at", { ascending: false });
  return (data ?? []).map(r => mapSource(r as Record<string, unknown>));
}

const genCode = () => Math.random().toString(36).slice(2, 9);   // 7-char base36

export async function createSource(p: { entryPointId: string; label: string; kind?: string; message?: string }): Promise<HandleSource> {
  if (!p.entryPointId) throw new Error("Pick which WhatsApp number this tracked link should use");
  const label = (p.label || "").trim().slice(0, 80) || "Untitled source";
  const kind = (p.kind || "link").trim().slice(0, 20);
  const message = (p.message || "").trim().slice(0, 300);
  for (let i = 0; i < 6; i++) {
    const row: Record<string, unknown> = { entry_point_id: p.entryPointId, label, ref_code: genCode(), kind };
    if (message) row.message = message;
    let ins = await db().from("wa_handle_sources").insert(row).select().single();
    // Pre-migration safety: keep saving (without the per-source text) until
    // 0067 is applied, rather than failing every source create.
    if (ins.error && (ins.error.code === "42703" || ins.error.code === "PGRST204") && "message" in row) {
      delete row.message;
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
  attribution?: { sclxId?: string | null; gclid?: string | null; pagePath?: string | null },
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
  if (attribution && (attribution.sclxId || attribution.gclid)) {
    sessionRefCode = await createSessionRef({
      sclxId: attribution.sclxId,
      gclid: attribution.gclid,
      sourceRefCode: source?.refCode ?? null,
      pagePath: attribution.pagePath ?? null,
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
}): Promise<string | null> {
  // No attribution to carry means no reason for a session row: the plain source
  // code already says everything we know.
  if (!p.sclxId && !p.gclid) return null;
  try {
    const refCode = mintSessionCode();
    const { error } = await db().from("wa_session_refs").insert({
      ref_code: refCode,
      sclx_id: p.sclxId || null,
      gclid: p.gclid || null,
      source_ref_code: p.sourceRefCode || null,
      page_path: p.pagePath || null,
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
      .select("ref_code, sclx_id, gclid, source_ref_code")
      .eq("ref_code", c)
      .maybeSingle();
    if (!data) return null;
    const r = data as Record<string, string | null>;
    return {
      refCode: r.ref_code as string,
      sclxId: r.sclx_id,
      gclid: r.gclid,
      sourceRefCode: r.source_ref_code,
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
