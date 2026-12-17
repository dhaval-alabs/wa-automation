// LeadSquared CRM sync — posts WhatsApp messages onto the lead's activity
// timeline so the sales team sees the full conversation inside the CRM.
//
// Required env (all optional — sync is silently skipped when unset):
//   LSQ_ACCESS_KEY / LSQ_SECRET_KEY  — LeadSquared API credentials (My Profile → Settings → API and Webhooks)
//   LSQ_API_HOST                     — region host, e.g. https://api-in21.leadsquared.com
//   LSQ_ACTIVITY_CODE                — event code of a Custom Activity named e.g. "WhatsApp Message"
//
// Reliability: pushes are try-now-then-queue. A RETRIABLY failed push (network,
// 401/403/408/429/5xx — e.g. LSQ outage or an expired/mis-escaped key) parks in
// wa_crm_sync (0062) and the per-minute cron replays it with exponential backoff,
// so the timeline backfills itself once the problem is fixed instead of losing
// messages silently. Buffered sessions (wa_crm_session) are never discarded on
// failure — including permanent rejections, which in practice mean the CRM-side
// config needs a human (see flushCrmSessions).

import { foreignCountry } from "./country";
import { errorMessage } from "./errors";
import { lsqApiHost } from "./lsqhost";
import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { pageAll } from "./pagedselect";
import { crmChatKey, type ChatCrmStatus } from "./crmkey";
import type { LsqEvent } from "./lsqwebhook";
import { getSetting, setSetting, getContactByPhoneLoose, setContactAttributes } from "./store";
import { tenantSecret } from "./tenantsecrets";
import { scopeTenantId } from "./tenantstore";
import { tenantCache } from "./tenantcache";
import { extFetch } from "./extfetch";

// ── One pacer for every LeadSquared call ─────────────────────────────────────
// LeadSquared allows 20 calls per 5 seconds per account and answers the 21st
// with MXAPIRateLimitExceededException. The broadcast-note drain, the chat-note
// flush and live chats each called it as fast as they could, side by side, and
// kept tripping the limit during a broadcast (10 Dec 2026). Each call now takes
// a turn, 340 ms apart: at most 15 in 5 seconds from this instance, leaving
// room for a webhook running elsewhere. Tests run unpaced unless they set it.
let lsqNextTurn = 0;
/** How long this call waits for its turn (ms), and books the turn after it. */
export function lsqSlot(now: number = Date.now()): number {
  const gap = Math.max(0, Number(process.env.LSQ_MIN_CALL_GAP_MS ?? (process.env.NODE_ENV === "test" ? 0 : 340)) || 0);
  const at = Math.max(now, lsqNextTurn);
  lsqNextTurn = at + gap;
  return at - now;
}
async function lsqFetch(url: string | URL, init?: RequestInit, ms?: number): Promise<Response> {
  const wait = lsqSlot();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  return extFetch(url, init, ms);   // undefined ms → extFetch's default timeout
}
import { plainError } from "./plainerror";
import { taskBody, taskAccepted } from "./lsqtask";

// The tenant's own LeadSquared credentials, or none.
//
// Async now, because the answer depends on which tenant is asking. It used to
// read the environment, which meant every tenant's leads and activities pushed
// into the COMPANY's CRM account — a customer writing their prospects into
// Analytix Labs' LeadSquared and reading contacts back out of it.
//
// tenantSecret() is what makes that safe: LSQ keys are registered
// "company-only", so a tenant without their own gets nothing rather than the
// company's. lsqConfigured() then reports false and every caller already
// handles that by leaving the integration switched off. Failing closed is the
// point — an unconfigured CRM is a missing feature, the alternative was a leak.
//
// activityCode stays on the environment: it is a LeadSquared schema identifier
// rather than a credential, and making it per-tenant is only meaningful once a
// tenant has their own LSQ account configured, which is what the keys above
// decide. Tracked rather than assumed correct for every tenant.
async function cfg() {
  const [accessKey, secretKey, rawHost] = await Promise.all([
    tenantSecret("LSQ_ACCESS_KEY"),
    tenantSecret("LSQ_SECRET_KEY"),
    tenantSecret("LSQ_API_HOST"),
  ]);
  const host = lsqApiHost(rawHost);   // anything not LeadSquared reads as unset (lsqhost.ts)
  const activityCode = parseInt(process.env.LSQ_ACTIVITY_CODE ?? "", 10);
  return { accessKey, secretKey, host, activityCode };
}

export async function lsqConfigured(): Promise<boolean> {
  const { accessKey, secretKey, host, activityCode } = await cfg();
  return Boolean(accessKey && secretKey && host && Number.isFinite(activityCode));
}

// Operator kill-switch for every AUTOMATIC write to LeadSquared (Settings →
// LeadSquared → Pause sync).
//
// Pausing must never mean losing. Both of this module's write paths already
// have durable buffers for exactly this shape of outage — wa_crm_session holds
// conversation lines and is documented to never discard them, and wa_crm_sync
// parks retriable pushes for the cron to replay — so a pause simply routes into
// those buffers and stops the two drains. Nothing reaches the CRM, nothing is
// dropped, and resuming backfills in order.
//
// It deliberately gates the AUTO paths only: reads still work, so the CRM panel
// and lead lookups keep answering while sync is held.
//
// It also stops lead AUTO-CREATION, which is usually the real reason for
// pausing — after the 14 Sep hijack, ~390 phishing victims landed in the inbox,
// and every inbound one of those is otherwise a brand-new lead in the CRM.
// Cached, because this is consulted on EVERY message in both directions and an
// uncached settings SELECT per message is a real cost on the hot path.
//
// On a read failure the last known value is kept rather than defaulting to
// "live": a transient DB blip must not quietly resume syncing in the middle of
// whatever the pause was called for. Defaulting to live only ever applies before
// the first successful read, which is also the only time there is no pause to
// honour. Either way the pause never breaks message handling — that is why this
// cannot throw.
// Per tenant: lsq_paused is a tenant-scoped setting, and a single cache would
// have let one business's pause silence another's CRM sync.
const pauseCache = tenantCache<boolean>(30_000);

export async function lsqPaused(): Promise<boolean> {
  const hit = pauseCache.get();
  if (hit !== undefined) return hit;
  try {
    return pauseCache.set((await getSetting<boolean>("lsq_paused", false)) === true);
  } catch {
    return pauseCache.stale() ?? false;
  }
}

// Called by the settings route the moment somebody flips the switch, so the
// change is instant in this process instead of up to the TTL later. Other
// serverless instances pick it up within the TTL.
export function resetLsqPauseCache(): void { pauseCache.clear(); }

// How long a WhatsApp/chat session must go quiet before flushCrmSessions
// combines its buffered messages into ONE LeadSquared activity — instead of
// every message posting its own note, which turned a 6-question qualification
// flow into 12+ tiny timeline entries.
const SESSION_GAP_MS = Math.max(1, parseInt(process.env.LSQ_SESSION_GAP_MINUTES ?? "10", 10)) * 60_000;
// LeadSquared refuses an activity whose Notes are over 8,000 characters
// (MXInvalidDataTypeException, "'Notes' cannot be more than 8000 characters").
// A long session is posted as several parts, each well under that: the margin
// covers anything LeadSquared adds when it stores the text.
export const NOTE_PART_CAP = 7000;
const PART_HEADER_ROOM = 24;   // "(Part 12 of 12)\n" and then some

/**
 * A session's lines as the notes to post, in order. One note when it fits;
 * otherwise "(Part i of n)" notes split on message boundaries, so every message
 * reaches the timeline whole and nothing is cut away. It used to keep only the
 * LAST 8,000 characters and put a "[earlier messages truncated]" line in front,
 * which made the note 8,031 characters and LeadSquared refused it on every retry
 * (25 Nov 2026, a 118-line chat).
 */
export function notePartsFor(lines: string[]): { text: string; lines: number }[] {
  const budget = NOTE_PART_CAP - PART_HEADER_ROOM;
  const groups: string[][] = [];
  let cur: string[] = [];
  let len = 0;
  for (const raw of lines) {
    // A single line longer than a part (rows buffered before lines were capped)
    // is shortened rather than left to be refused for ever.
    const l = raw.length > budget ? `${raw.slice(0, budget - 1)}…` : raw;
    if (cur.length && len + 1 + l.length > budget) { groups.push(cur); cur = []; len = 0; }
    len += (cur.length ? 1 : 0) + l.length;
    cur.push(l);
  }
  if (cur.length) groups.push(cur);
  if (groups.length <= 1) return groups.map(g => ({ text: g.join("\n"), lines: g.length }));
  return groups.map((g, i) => ({ text: `(Part ${i + 1} of ${groups.length})\n${g.join("\n")}`, lines: g.length }));
}
// A buffered session holds real customer messages that exist NOWHERE in the CRM
// yet, so a failing flush must never throw them away — it backs off instead and
// keeps the row until it lands. Minutes by attempt number, then hourly-ish.
const SESSION_BACKOFF_MIN = [5, 15, 60, 180, 360, 720, 1440];

// New inbound contacts become LSQ leads automatically (so a first-time WhatsApp
// lead actually lands in the CRM). Set LSQ_AUTOCREATE_LEADS to a falsey value
// (0/false/no/off) to disable — e.g. to stop unknown numbers from triggering the
// CRM's lead-creation automations.
function autoCreateLeads(): boolean {
  return !/^(0|false|no|off)$/i.test((process.env.LSQ_AUTOCREATE_LEADS ?? "").trim());
}

// LeadSquared's Phone/Mobile fields are India-default: LSQ prepends the account
// country code (+91) to whatever we send, WITHOUT noticing a 91 already present —
// so sending "+919999730196" was stored as "+91-919999730196" (duplicate 91, so
// counselors had to hand-edit the number before dialling). Send the 10-digit
// NATIONAL number for Indian numbers so LSQ's own prefix yields "+91-9999730196".
// Foreign numbers keep E.164 (best effort; the account is India-centric).
function lsqPhone(phone: string): string {
  const d = (phone || "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) return d.slice(2);   // 91 + 10-digit → national
  if (d.length === 11 && d.startsWith("0")) return d.slice(1);     // leading trunk 0 → national
  if (d.length === 10) return d;                                   // already national
  return d ? `+${d}` : "";                                         // foreign / unknown → E.164
}

// Scrub a lead Source before it reaches LSQ. Zero-width characters (U+200B–200D,
// word-joiner U+2060, BOM) sneak in when a value is pasted from a doc/sheet — the
// channel source arrived as "⁠PPC-Whatsapp", which no dashboard filter for
// "ppc-whatsapp" would ever match. Strip them (and trim) at the single write
// point so every source is clean, including values saved before this fix.
function cleanSource(s: string | undefined): string {
  return (s ?? "").replace(/[​-‍⁠﻿]/g, "").trim();
}

// A phone we should never try to create a CRM lead for. Web-chat/IG visitors
// type junk ("0000000000", a 5-digit test), LeadSquared rejects it as an invalid
// number, and the push then RETRIES TO DEAD and reddens the health card forever.
// Treat an implausible number as "no real lead" (a clean no-op), not a retriable
// failure. Deliberately lenient — only blocks the obviously bogus.
export function plausiblePhone(phone: string | null | undefined): boolean {
  const d = (phone ?? "").replace(/\D/g, "");
  if (d.length < 10 || d.length > 15) return false;
  const nat = d.length > 10 ? d.slice(-10) : d;
  if (/^(\d)\1{9}$/.test(nat)) return false;   // all one digit — 0000000000, 1111111111…
  if (nat.startsWith("0")) return false;        // a real national mobile never leads with 0
  return true;
}

// LSQ was minting DUPLICATE leads for one number: concurrent inbound events
// (the activity mirror + a form completion both fire via after()) each missed
// the lookup and each called Lead.Capture — and Capture's own dedup follows
// the org's rules (often email-only), so same-phone twins were born. Fixed at
// this single choke point: one in-flight upsert per number (serialized),
// find-FIRST-then-update-by-id, plus a short memory of freshly created ids
// because LSQ's phone search indexes a new lead with a small lag.
const leadUpsertQueue = new Map<string, Promise<string | null>>();
const recentLeadIds = new Map<string, { id: string; at: number }>();
/** One Lead.Capture response printed in full per instance — see upsertLead. */
let loggedCaptureShape = false;
const RECENT_LEAD_TTL = 10 * 60_000;

// Why the last lead create for a number failed, in LeadSquared's own words.
//
// The create used to answer a bare null, so the queue could only record a
// guess ("Lead.Capture rejected / LSQ keys?") and LeadSquared's actual reason
// was thrown away. On 23 and 31 Oct two leads failed eight times each and
// nobody could say why. Phone numbers and emails are masked before this is
// stored, because it lands in the queue's last_error and on the status bar.
const createFailures = new Map<string, string>();
// Every key here is the business AND the phone (9 Dec 2026): each business has
// its own LeadSquared account, and a phone-only key could hand business B the
// lead id, or the failure reason, that business A's account gave for the same
// number.
function lsqKey(digits: string): string {
  return `${scopeTenantId() ?? "-"}:${digits.slice(-10)}`;
}
const maskPii = (s: string) => s
  .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "<email>")
  .replace(/\+?\d[\d\s-]{7,}\d/g, m => `…${m.replace(/\D/g, "").slice(-4)}`);
function noteCreateFailure(key: string, why: string): void {
  createFailures.set(key, maskPii(why.replace(/\s+/g, " ").trim()).slice(0, 300));
}
/** LeadSquared's reason the last create for this phone failed (and forget it). */
export function leadCreateFailure(phone: string): string {
  const key = lsqKey((phone || "").replace(/\D/g, ""));
  const why = createFailures.get(key);
  createFailures.delete(key);
  return why || "LeadSquared gave no reason";
}

// Creates the lead if the phone is genuinely new, otherwise updates the
// EXISTING lead by id (extra fields only — Source/Owner/names a salesperson
// curated are never overwritten). Returns the ProspectID, or null on failure /
// when LSQ is unconfigured.
export async function createOrUpdateLead(p: { phone: string; name?: string; source?: string; fields?: { Attribute: string; Value: string }[] }): Promise<string | null> {
  if (!await lsqConfigured()) return null;
  const digits = (p.phone || "").replace(/\D/g, "");
  if (!digits) return null;
  const key = lsqKey(digits);
  const prev = leadUpsertQueue.get(key) ?? Promise.resolve(null);
  const run = prev.then(() => upsertLead(p, digits, key), () => upsertLead(p, digits, key));
  leadUpsertQueue.set(key, run);
  try { return await run; }
  finally { if (leadUpsertQueue.get(key) === run) leadUpsertQueue.delete(key); }
}

/** The campaign labels Handle Hub issues for paid WhatsApp pages. */
export const PPC_WA_LABEL = /^ppc-wa-[a-z0-9]+(?:-[a-z0-9]+)*$/i;

/**
 * The one Source every paid WhatsApp lead is filed under.
 *
 * Capital PPC, confirmed by Sabrish on 5 Oct: it matches the leads already in
 * the CRM. Both "PPC-whatsapp" and "ppc-whatsapp" exist there and reports treat
 * them as two different values, so the case here is not cosmetic — getting it
 * wrong splits the paid figure in two rather than joining it up, which is the
 * whole point of the change.
 */
export const PAID_WA_SOURCE = "PPC-whatsapp";

/**
 * What Source a new WhatsApp lead gets, and what campaign label goes with it.
 *
 * Every paid WhatsApp lead is filed under one Source so reports can group on
 * it; the page that produced it moves to mx_Type_Filter. Eleven separate
 * ppc-wa-* Source values split every paid figure eleven ways, which is the
 * reporting problem this solves.
 *
 * Only ppc-wa-* is treated as paid. `label` is any Handle Hub label, and the
 * rest are not paid search — GMB_Whatsapp_* is the free Maps listing,
 * Masterclass / Callback / Classroom are our own channels. Filing those under
 * "ppc-whatsapp" would invent paid traffic nobody bought, so they keep their
 * own label as Source exactly as before.
 *
 * `hasSession` is the fallback the spec asks for: a visitor who came through
 * the paid /chat bridge carries a session even when the source code behind it
 * no longer resolves. That is paid traffic whose page we cannot name — fixed
 * Source, and NO label rather than a guessed one.
 */
/**
 * What the message carried, topped up from what the contact already holds.
 *
 * The /chat bridge stamps handle_source, gclid and sclx_id on the contact at
 * CLICK time, seconds before the first WhatsApp message arrives. The webhook
 * reads attribution out of a [ref:CODE] in the message body, and a prefilled
 * text does not always carry one — so the lead was created with nothing on it
 * while the answer sat on the contact record (lead 487960ac, 5 Oct 2026).
 *
 * The message still wins where it has an answer: it is this visit, whereas the
 * contact's copy may be from an earlier one. The contact only fills gaps.
 */
export const ATTRIBUTION_AT_ATTR = "attribution_at";
/**
 * How old the contact's stored attribution may be before it stops counting as
 * "this visit".
 *
 * Dhaval's guard, 7 Oct 2026, and he is right: without it, someone who clicked
 * a paid ad a fortnight ago and messages organically today gets filed as paid,
 * for ever, because Source is never rewritten. Half an hour is longer than any
 * plausible click-to-message gap and far shorter than a second visit.
 */
export const ATTRIBUTION_FRESH_MS = 30 * 60_000;

export function mergeAttribution(
  fromMessage: { label?: string | null; gclid?: string | null; sclxId?: string | null },
  fromContact: Record<string, string> | null | undefined,
  now: number = Date.now(),
): { label?: string; gclid?: string; sclxId?: string } {
  // LeadSquared hands back "-" for an unset field and our own writes have
  // echoed that around, so it is not a value.
  const val = (v: unknown) => {
    const t = String(v ?? "").trim();
    return !t || t === "-" || /^(null|undefined|n\/a|na)$/i.test(t) ? undefined : t;
  };
  // A contact stamped before this code shipped has no timestamp, and an
  // unknown age is not a fresh one. Those leads are corrected by hand; the
  // guard is for the ones arriving from now on.
  const stampedAt = Date.parse(String(fromContact?.[ATTRIBUTION_AT_ATTR] ?? ""));
  const fresh = Number.isFinite(stampedAt) && now - stampedAt <= ATTRIBUTION_FRESH_MS && now - stampedAt >= -60_000;
  const held = fresh ? fromContact : undefined;
  return {
    label: val(fromMessage.label) ?? val(held?.handle_source),
    gclid: val(fromMessage.gclid) ?? val(held?.gclid),
    sclxId: val(fromMessage.sclxId) ?? val(held?.sclx_id),
  };
}

export function waLeadAttribution(p: {
  label?: string | null;
  hasSession?: boolean;
  channelSource?: string | null;
}): { source: string | undefined; typeFilter: string | undefined } {
  const label = (p.label ?? "").trim();
  const paidLabel = label && PPC_WA_LABEL.test(label) ? label : undefined;
  const paid = !!paidLabel || (!!p.hasSession && !label);
  return {
    source: paid ? PAID_WA_SOURCE : (label || p.channelSource || undefined),
    typeFilter: paidLabel,
  };
}

/**
 * Write the per-page campaign label onto a lead we have just created.
 *
 * Its own request, by lead id, carrying one attribute and nothing else. That
 * isolation is the whole point: mx_Type_Filter is a Dropdown, and LeadSquared
 * responds to an unlisted option with a success-shaped body while discarding
 * the entire payload. Batched with the click identifiers, one unrecognised
 * label would take mx_gclid and mx_sclx_id down with it and nothing would say
 * so.
 *
 * Shape-checked before sending, so a malformed label never reaches the CRM.
 *
 * ── What this field actually does, measured ──────────────────────────────────
 *
 * mx_Type_Filter is a Select in the lead metadata, and the spec assumed an
 * unlisted option would make LeadSquared discard the whole payload. Tested
 * against the live CRM on 5 Oct 2026, on a test lead: it does NOT. An
 * arbitrary string is accepted and stored like any other value.
 *
 * Measuring it took care, because reads here lag writes BADLY — a new value
 * took between 7 and 17 seconds to appear in one run and between 17 and 37 in
 * another. A read a couple of seconds after a write returns the previous value
 * and looks exactly like a rejection, which is how the first run of this test
 * concluded the opposite of the truth. Allow 40s before believing a read-back.
 *
 * `true` therefore means LeadSquared accepted the request. A rejection it
 * states outright is still caught below; one it never states cannot be, and
 * confirming properly would mean a second round trip twenty seconds later for
 * a field nothing downstream blocks on.
 *
 * The label still travels in its OWN request. That is no longer load-bearing
 * for THIS field, but it stays: the whole-payload rejection documented on the
 * inbound path (MXUnknownAttributeException, which cost a fortnight of
 * attribution) is real on Select fields generally, the cost here is one extra
 * call on first contact only, and the alternative risks mx_gclid and
 * mx_sclx_id to save it.
 *
 * Never throws: a missing label must not fail the lead or the activity push.
 */
/**
 * Fill LeadSquared's Country for a lead from outside India, so a counsellor
 * sees where they are before calling.
 *
 * Only when the field is empty: a counsellor's own entry, or a form's, wins.
 * Indian numbers are left alone (most leads are Indian and already blank or
 * set by forms; writing "India" on thousands of leads helps nobody). The value
 * is an exact option of the mx_Country dropdown (country.ts), never free text.
 *
 * Once per number per server instance: the lead is re-read only the first time.
 */
const countryDone = new Set<string>();
export async function setLeadCountry(leadId: string, phone: string): Promise<void> {
  const c = foreignCountry(phone);
  const key = phone.replace(/\D/g, "");
  if (!leadId || !c?.lsq || countryDone.has(key)) return;
  countryDone.add(key);
  try {
    const held = String((await retrieveLead(phone).catch(() => null))?.mx_Country ?? "").trim();
    if (held && held !== "-") return;
    await setLeadField(leadId, "mx_Country", c.lsq);
  } catch (err) {
    countryDone.delete(key);
    console.error("[leadsquared] mx_Country write failed:", errorMessage(err));
  }
}

export async function setLeadTypeFilter(leadId: string, label: string, opts: { phone?: string | null } = {}): Promise<boolean> {
  const value = (label ?? "").trim();
  if (!leadId || !value) return false;
  if (!PPC_WA_LABEL.test(value)) {
    console.warn(`[leadsquared] refusing to write mx_Type_Filter="${value.replace(/[^\x20-\x7e]/g, "?").slice(0, 60)}" — not a ppc-wa-* label`);
    return false;
  }
  const phone = (opts.phone ?? "").replace(/\D/g, "");
  try {
    const { accessKey, secretKey, host } = await cfg();

    // Fill if empty, NEVER overwrite. A counsellor or an import may already
    // have graded this lead, and a later WhatsApp tap must not relabel their
    // work. Only possible when the caller supplies the phone, because that is
    // the only identifier we can re-read a lead by.
    //
    // Reading an EXISTING value is safe; the 7-37s read lag documented above
    // applies to a value we just wrote, not to one that has been sitting there.
    if (phone) {
      const held = String((await retrieveLead(phone).catch(() => null))?.mx_Type_Filter ?? "").trim();
      if (held && held !== "-") {
        if (held.toLowerCase() !== value.toLowerCase()) {
          console.warn(`[leadsquared] mx_Type_Filter already "${held}" on lead ${leadId}; leaving it (would have written "${value}")`);
        }
        return held.toLowerCase() === value.toLowerCase();
      }
    }

    const write = async (id: string) => {
      const r = await lsqFetch(`${host}/v2/LeadManagement.svc/Lead.Update?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}&leadId=${encodeURIComponent(id)}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify([{ Attribute: "mx_Type_Filter", Value: value }]),
        signal: AbortSignal.timeout(8000),
      });
      return { r, body: (await r.text().catch(() => "")).slice(0, 300) };
    };

    let target = leadId;
    let { r: res, body } = await write(target);

    // The 6 Oct failure: the write ran against an id that was not a lead, and
    // LeadSquared answered MXInvalidEntityException "Lead does not exist in the
    // system". upsertLead no longer trusts Lead.Capture's id, so this should be
    // unreachable — it stays because it is cheap, and because the symptom was
    // indistinguishable from the field being wrong for six days. Note that
    // lsqLeadMissing does NOT match this wording; it gates terminal discard of
    // buffered sessions, and discarding is the wrong answer to a bad id.
    if ((!res.ok || lsqRejectedInput(body)) && phone && /does not exist|MXInvalidEntity/i.test(body)) {
      const real = await findLeadId(phone).catch(() => null);
      if (real && real !== target) {
        console.warn(`[leadsquared] mx_Type_Filter: lead ${target} does not exist — retrying on ${real}`);
        target = real;
        ({ r: res, body } = await write(target));
      }
    }

    // HTTP 200 is not proof here — see lsqRejectedInput. Reported, not retried:
    // the lead, its Source and its click ids are already safely in place.
    if (!res.ok || lsqRejectedInput(body)) {
      console.error(`[leadsquared] mx_Type_Filter="${value}" rejected for lead ${target} (HTTP ${res.status}): ${body}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[leadsquared] mx_Type_Filter write failed:", errorMessage(err));
    return false;
  }
}

/**
 * Every time Lead.Capture's id disagrees with the lead, written where we can
 * READ it.
 *
 * The console is the natural home for this and it is the wrong one: the Vercel
 * logs for this project are not reachable from my account, which is exactly
 * why the original failure went six days without a cause. A counter and a few
 * samples in wa_settings cost one row and answer "how often, and which
 * mechanism" without anyone pulling logs.
 *
 * Capped at 20 samples. Never throws — diagnostics must not be able to fail a
 * lead create.
 */
async function recordCaptureMismatch(claimed: string, real: string, message: unknown): Promise<void> {
  try {
    const KEY = "lsq_capture_id_mismatch";
    const prev = (await getSetting<unknown>(KEY, null).catch(() => null)) as {
      count?: number; firstAt?: string; samples?: unknown[];
    } | null;
    const samples = Array.isArray(prev?.samples) ? prev!.samples : [];
    const next = {
      count: (prev?.count ?? 0) + 1,
      firstAt: prev?.firstAt ?? new Date().toISOString(),
      lastAt: new Date().toISOString(),
      samples: [{ at: new Date().toISOString(), claimed, real, message }, ...samples].slice(0, 20),
    };
    await setSetting(KEY, next);
  } catch { /* diagnostics never break the caller */ }
}

// Phone and Mobile are the lead's identity in LeadSquared (both unique). They
// are set here from the number being upserted and never from caller-supplied
// fields: a stray number in `fields` would make Capture match or create a lead
// under someone else's number. See alternateNumberField.
function identitySafe(fields?: { Attribute: string; Value: string }[]): { Attribute: string; Value: string }[] {
  return (fields ?? []).filter(f => f.Attribute !== "Phone" && f.Attribute !== "Mobile");
}

async function upsertLead(p: { phone: string; name?: string; source?: string; fields?: { Attribute: string; Value: string }[] }, digits: string, key: string): Promise<string | null> {
  try {
    const { accessKey, secretKey, host } = await cfg();
    const recent = recentLeadIds.get(key);
    const existing = (recent && Date.now() - recent.at < RECENT_LEAD_TTL ? recent.id : null)
      ?? await findLeadId(digits).catch(() => null);
    if (existing) {
      recentLeadIds.set(key, { id: existing, at: Date.now() });
      const fields = identitySafe(p.fields);
      if (fields.length) {
        const res = await lsqFetch(`${host}/v2/LeadManagement.svc/Lead.Update?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}&leadId=${encodeURIComponent(existing)}`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fields),
        });
        if (!res.ok) console.error(`[leadsquared] lead field update HTTP ${res.status} (lead ${existing}): ${(await res.text().catch(() => "")).slice(0, 300)}`);
      }
      return existing;
    }
    // Taken BEFORE the capture: a lead created by this call cannot predate it,
    // and the clock skew between us and LeadSquared is unknown.
    const startedAt = Date.now();
    const parts = (p.name || "").trim().split(/\s+/).filter(Boolean);
    const first = parts[0] ?? "", last = parts.slice(1).join(" ");
    const local = lsqPhone(digits);
    const attrs = [
      { Attribute: "Phone", Value: local },
      { Attribute: "Mobile", Value: local },
      ...(first ? [{ Attribute: "FirstName", Value: first }] : []),
      ...(last ? [{ Attribute: "LastName", Value: last }] : []),
      { Attribute: "Source", Value: cleanSource(p.source) || "WhatsApp" },
      ...identitySafe(p.fields),
    ];
    const res = await lsqFetch(`${host}/v2/LeadManagement.svc/Lead.Capture?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(attrs),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      let said = body;
      try { const j = JSON.parse(body) as { ExceptionMessage?: string; Message?: unknown; ExceptionType?: string }; said = String(j.ExceptionMessage ?? (typeof j.Message === "string" ? j.Message : JSON.stringify(j.Message ?? j))); } catch { /* not JSON: keep the text */ }
      noteCreateFailure(key, `LeadSquared refused the new lead (HTTP ${res.status}): ${said || "no message"}`);
      console.error(`[leadsquared] Lead.Capture HTTP ${res.status}: ${maskPii(said).slice(0, 300)}`);
      return null;
    }
    const data = (await res.json().catch(() => null)) as { Status?: string; Message?: Record<string, unknown> } | null;
    const str = (v: unknown) => { const t = String(v ?? "").trim(); return t && t !== "null" ? t : null; };
    // RelatedId first: on the endpoints that return both, that is the lead.
    const claimed = str(data?.Message?.RelatedId) ?? str(data?.Message?.Id);

    // The whole response shape, once per instance. We still do not know WHICH
    // mechanism produced the 6 Oct ids — a field that was never a ProspectID,
    // or a capture LeadSquared merged away under us — and the two want
    // different fixes. One line per cold start answers it within a day without
    // flooding anything.
    if (!loggedCaptureShape) {
      loggedCaptureShape = true;
      console.warn(`[leadsquared] Lead.Capture response shape: ${JSON.stringify(data ?? {}).slice(0, 600)}`);
    }

    // Lead.Capture's id is NOT a ProspectID. Measured 7 Oct 2026 against the
    // live CRM: both ids it returned on 6 Oct resolve to ZERO leads through
    // Leads.GetById, while the real leads exist with CreatedOn in the same
    // second and our own Source. That id was then used for the mx_Type_Filter
    // write AND for the timeline activity in the same request, and cached for
    // ten minutes — so one bad value took out everything that touched the
    // lead, and the failure read as "the dropdown rejected our label".
    //
    // So the id comes from a READ, and only from a read.
    const real = await resolveCapturedLeadId(digits, startedAt);
    if (real) {
      if (claimed && claimed !== real) {
        console.warn(`[leadsquared] Lead.Capture returned ${claimed} but the lead is ${real} — using the lead. Message: ${JSON.stringify(data?.Message ?? {}).slice(0, 300)}`);
        void recordCaptureMismatch(claimed, real, data?.Message);
      }
      recentLeadIds.set(key, { id: real, at: Date.now() });
      return real;
    }

    // Still not readable after a minute. Hold everything: null makes the caller
    // park the work and the queue replays it, by which time the lead will
    // resolve and every write will land on the right record. Falling back to
    // the captured id here is precisely the bug — it would repeat it.
    console.error(`[leadsquared] lead captured but no lead readable for this phone after ${Math.round(captureResolveMs() / 1000)}s — holding the writes for the queue. Claimed id was ${claimed ?? "(none)"}`);
    noteCreateFailure(key, `LeadSquared accepted the new lead but it could not be found by phone after ${Math.round(captureResolveMs() / 1000)}s (it answered: ${JSON.stringify(data?.Message ?? data ?? {}).slice(0, 200)})`);
    return null;
  } catch (err) {
    console.error("[leadsquared] lead create failed:", errorMessage(err));
    noteCreateFailure(key, `Creating the lead failed: ${errorMessage(err)}`);
    return null;
  }
}

// Build a Lead.Capture / Lead.Update attribute list, dropping anything that
// would write a LIE into the CRM.
//
// LSQ returns the literal string "-" when READING an unset custom field, so
// writing "-" (or "null", or "") makes an ungraded lead indistinguishable from a
// graded one and forces every consumer downstream to special-case it. Omitting
// the attribute is the only correct way to say "we don't know".
//
// Values are truncated to the field's MaxLength (256 for the custom text fields
// in this account) because LSQ rejects the whole payload on overflow, not just
// the offending attribute.
export function lsqAttributes(pairs: [string, string | null | undefined][], maxLen = 256): { Attribute: string; Value: string }[] {
  const out: { Attribute: string; Value: string }[] = [];
  for (const [attr, raw] of pairs) {
    const v = (raw ?? "").trim();
    if (!v || /^(-|null|n\/a|na|nil|undefined|none)$/i.test(v)) continue;
    out.push({ Attribute: attr, Value: v.slice(0, maxLen) });
  }
  return out;
}

/**
 * Where a number the lead TYPED may go on their LeadSquared record — or null.
 *
 * In this account (lead metadata, 8 Dec 2026) the fields are:
 *   Phone  → "Phone Number"     — the MAIN number, unique
 *   Mobile → "Alternate Number" — the secondary number, unique
 * Code before 8 Dec had them the wrong way round and wrote the typed number
 * into Phone: 89 leads lost their main number to it, 12 lost the WhatsApp
 * number entirely, and 77 people ended up with two or more leads, because a
 * lookup by the WhatsApp number then missed and a new lead was made.
 *
 * So the typed number only ever goes to Mobile, and only when that cannot cost
 * the lead its WhatsApp number or a number someone already entered:
 *   - the WhatsApp number must be the lead's MAIN number (otherwise Mobile may
 *     be the only place it lives, and overwriting it recreates the duplicate);
 *   - Mobile must be empty or a repeat of the WhatsApp number.
 * Phone is never written from here.
 */
export function alternateNumberField(lead: Record<string, unknown> | null | undefined, waPhone: string, typed: string): { Attribute: "Mobile"; Value: string } | null {
  const digits = (v: unknown) => String(v ?? "").replace(/\D/g, "");
  const alt = digits(typed), wa10 = digits(waPhone).slice(-10), alt10 = alt.slice(-10);
  if (!lead || wa10.length < 10 || alt.length < 10 || alt.length > 15 || alt10 === wa10) return null;
  const main = digits(lead.Phone), second = digits(lead.Mobile);
  if (!main.endsWith(wa10)) return null;
  if (second && !second.endsWith(wa10)) return null;   // already holds a real alternate (or this one)
  return { Attribute: "Mobile", Value: lsqPhone(alt) };
}

// Push a lead's flow/AI-CAPTURED profile fields (email, city) onto the matching
// LSQ lead — the missing half of the sync: we created leads from phone only and
// posted activity notes, but never wrote the email the qualification flow
// collected, so CTWA/PPC leads landed with a blank Email. Updates the EXISTING
// lead BY ID via Lead.Update, so the Source / Owner / ProspectStage set by the PPC
// integration are preserved (never overwritten with "WhatsApp"). Only creates a
// lead when none exists yet and auto-create is on. Fire-and-forget; never throws.
export async function syncLeadProfile(p: { phone?: string | null; phoneAlt?: string | null; handle?: string | null; email?: string | null; city?: string | null; name?: string | null; source?: string | null }): Promise<void> {
  if (!await lsqConfigured()) return;
  if (await lsqPaused()) return;
  try {
    const email = (p.email || "").trim();
    const city = (p.city || "").trim();
    const name = (p.name || "").trim();
    const phone = (p.phone || "").trim();
    const handle = (p.handle || "").replace(/^@+/, "").trim();
    const waField = (process.env.LSQ_WA_HANDLE_FIELD ?? "").trim();
    const fields: { Attribute: string; Value: string }[] = [];
    if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fields.push({ Attribute: "EmailAddress", Value: email });
    if (city) fields.push({ Attribute: "mx_City", Value: city });
    // An ALTERNATE number the lead shared is NOT added here: where it may go
    // depends on the lead we find, so it is decided below (alternateNumberField).
    const alt = (p.phoneAlt || "").replace(/\D/g, "");
    const hasAlt = alt.length >= 10 && alt.length <= 15;
    // Persist the WhatsApp @handle onto the lead so future handle-only inbound
    // (hidden number) still resolves to this lead — the CRM dedupes by handle.
    if (handle && waField) fields.push({ Attribute: waField, Value: handle });
    if (!fields.length && !name && !hasAlt) return;   // nothing CRM-relevant to write

    const { accessKey, secretKey, host } = await cfg();
    // Resolve by phone first (full record — we need the current name); fall back
    // to the @handle when the number is unknown.
    const lead = phone ? await retrieveLead(phone) : null;
    let leadId = (lead?.ProspectID as string | undefined) ?? null;
    if (!leadId && handle && waField) leadId = await findLeadIdByHandle(handle, waField);
    // BACKFILL the name onto an existing lead ONLY when it has none yet — a
    // flow/profile-captured name ("Tanvvi") used to be dropped here, leaving the
    // CRM showing "No Name". Never overwrite a name PPC/a salesperson curated.
    if (name && lead) {
      const named = String(lead.FirstName ?? "").trim() || String(lead.LastName ?? "").trim();
      if (!named) {
        const parts = name.split(/\s+/).filter(Boolean);
        if (parts[0]) fields.push({ Attribute: "FirstName", Value: parts[0] });
        if (parts.length > 1) fields.push({ Attribute: "LastName", Value: parts.slice(1).join(" ") });
      }
    }
    if (leadId) {
      const altField = hasAlt ? alternateNumberField(lead, phone, alt) : null;
      if (altField) fields.push(altField);
      if (!fields.length) return;   // lead already complete — nothing to write
      // Update ONLY the captured fields — leaves Source/Owner/stage intact (and
      // the name too, unless it was blank and we backfilled it above).
      const res = await lsqFetch(`${host}/v2/LeadManagement.svc/Lead.Update?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}&leadId=${encodeURIComponent(leadId)}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fields),
      });
      if (!res.ok) console.error(`[leadsquared] profile update HTTP ${res.status} (lead ${leadId}): ${(await res.text().catch(() => "")).slice(0, 300)}`);
    } else if (autoCreateLeads() && phone) {
      // No lead yet (e.g. email shared before any message synced) → create it whole.
      // Source matters only when this call is the one that CREATES the lead,
      // and then it matters for ever — it is never rewritten afterwards. The
      // caller passes the resolved one where it knows it (the inbound webhook
      // does); "WhatsApp" stays the fallback for the paths that genuinely have
      // nothing better to say.
      //
      // Created under the WhatsApp number ONLY. The typed number never goes into
      // the create: Phone and Mobile are both unique in LeadSquared, so a typed
      // number there makes Capture match — or create — a lead under THAT number.
      // It is added afterwards as the Alternate Number, under the same rule as
      // an existing lead.
      const created = await createOrUpdateLead({ phone, name: name || undefined, source: p.source || "WhatsApp", fields });
      if (created && hasAlt) {
        const altField = alternateNumberField(await retrieveLead(phone).catch(() => null), phone, alt);
        if (altField) {
          const res = await lsqFetch(`${host}/v2/LeadManagement.svc/Lead.Update?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}&leadId=${encodeURIComponent(created)}`, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify([altField]),
          });
          if (!res.ok) console.error(`[leadsquared] alternate number update HTTP ${res.status} (lead ${created}): ${(await res.text().catch(() => "")).slice(0, 300)}`);
        }
      }
    }
  } catch (err) {
    console.error("[leadsquared] profile sync failed:", errorMessage(err));
  }
}

/** Contact attribute remembering the profile we last pushed to the CRM lead. */
export const PROFILE_SYNC_ATTR = "lsq_profile_sig";

/**
 * Keep the CRM lead's own fields in step with everything we know about them.
 *
 * ── The gap this closes ───────────────────────────────────────────────────
 *
 * A paid lead's record in LeadSquared exists BEFORE their first WhatsApp
 * message does — measured 5 October across every PPC lead checked, the lead
 * was created three to five seconds before our inbound row, which is the gap
 * between tapping the ad and sending the prefilled message. It arrives with a
 * phone and nothing else.
 *
 * Our name only ever reached the CRM on the branch that CREATES the lead, and
 * that branch never runs for these: the lead is already there. The backfill
 * that would have fixed it was wired to fire only when a form supplied an
 * email or a city — so finishing the form was the only route by which a lead
 * got a name. Of 35 sampled leads who did not finish it, 21 sat in the CRM as
 * "[No Name]" while we held their WhatsApp profile name all along.
 *
 * ── Why a signature and not a flag ────────────────────────────────────────
 *
 * A once-only flag would push the name on the first message and then ignore
 * the email and city that arrive when the form is finished ten minutes later.
 * Storing WHAT was pushed means every new detail syncs exactly once: the name
 * on first contact, the rest when the form lands, and nothing at all on the
 * hundreds of messages in between. Costs no CRM call when nothing changed.
 */
export async function syncLeadProfileOnce(phone: string, opts: { name?: string | null; source?: string | null } = {}): Promise<void> {
  if (!await lsqConfigured()) return;
  if (await lsqPaused()) return;
  try {
    const contact = await getContactByPhoneLoose(phone).catch(() => null);
    const attrs: Record<string, string> = contact?.attributes ?? {};
    const pick = (re: RegExp): string => {
      for (const [k, v] of Object.entries(attrs)) {
        if (k === PROFILE_SYNC_ATTR || !re.test(k)) continue;
        const t = String(v ?? "").trim();
        if (t) return t;
      }
      return "";
    };
    // A name the lead TYPED into a form beats the WhatsApp profile name, which
    // is whatever they set their account to ("amino house", "All time free").
    const name = pick(/^full_?name$/i) || (opts.name ?? "").trim() || String(contact?.name ?? "").trim();
    const email = String(contact?.email ?? "").trim() || pick(/email/i);
    const city = pick(/city/i);

    // A number the lead TYPED is worth having even though we already have the
    // one they are messaging from — 32 of the contacts carrying one gave a
    // DIFFERENT number, which is the one a counsellor should ring. It goes to
    // Mobile ("Alternate Number" in this account) when that is safe — see
    // alternateNumberField. Phone ("Phone Number") is the main number and is
    // never overwritten with it.
    const typed = pick(/^(mobile_?number|mobile|phone|alt_?(phone|number)|contact_?(no|number))$/i).replace(/\D/g, "");
    const own = String(contact?.phone ?? phone).replace(/\D/g, "");
    const phoneAlt = typed.length >= 10 && typed.slice(-10) !== own.slice(-10) ? typed : "";

    // Name and number are what matter; everything else rides along if we have
    // it. Nothing at all to say is the only reason to stop.
    if (!name && !email && !city && !phoneAlt) return;

    const sig = [name, email, city, phoneAlt].join("|").toLowerCase();
    if (attrs[PROFILE_SYNC_ATTR] === sig) return;      // already pushed exactly this

    await syncLeadProfile({ phone, name, email, city, phoneAlt, source: opts.source });
    await setContactAttributes(contact?.phone ?? phone, { [PROFILE_SYNC_ATTR]: sig }).catch(() => undefined);
  } catch (err) {
    console.error("[leadsquared] profile once-sync failed:", errorMessage(err));
  }
}

// Returns the lead's ProspectID by phone, creating it first only if auto-create
// is enabled. Used by the panel's "add to CRM" action. Null-safe: a failed
// lookup (findLeadId now throws on total rejection) reads as "not found".
export async function ensureLead(phone: string, name?: string, source?: string): Promise<string | null> {
  const existing = await findLeadId(phone).catch(() => null);
  if (existing) return existing;
  return createOrUpdateLead({ phone, name, source });
}

// Public phone→ProspectID lookup (for panel actions that must NOT create).
export async function getLeadIdByPhone(phone: string): Promise<string | null> {
  return findLeadId(phone).catch(() => null);
}

// Moves a lead to a new ProspectStage. Returns true on success.
export async function updateLeadStage(leadId: string, stage: string): Promise<boolean> {
  if (!await lsqConfigured() || !leadId || !stage) return false;
  try {
    const { accessKey, secretKey, host } = await cfg();
    const res = await lsqFetch(`${host}/v2/LeadManagement.svc/Lead.Update?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}&leadId=${encodeURIComponent(leadId)}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify([{ Attribute: "ProspectStage", Value: stage }]),
    });
    return res.ok;
  } catch (err) {
    console.error("[leadsquared] stage update failed:", errorMessage(err));
    return false;
  }
}

/**
 * Write one arbitrary field on a lead.
 *
 * Lead.Update takes a list of {Attribute, Value}, so setting a custom field
 * is the same call as setting ProspectStage — the only difference is the
 * attribute name, which is why updateLeadStage is now a thin caller of this
 * rather than a second copy of the request.
 *
 * The attribute is the SCHEMA NAME (mx_Something), not the label shown in the
 * LeadSquared UI. Getting that wrong returns HTTP 200 with the field
 * unchanged, which is the quietest possible failure — so a blank attribute
 * is refused here rather than sent and forgotten.
 */
export async function setLeadField(leadId: string, attribute: string, value: string): Promise<boolean> {
  const attr = (attribute ?? "").trim();
  if (!await lsqConfigured() || !leadId || !attr) return false;
  try {
    const { accessKey, secretKey, host } = await cfg();
    const res = await lsqFetch(`${host}/v2/LeadManagement.svc/Lead.Update?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}&leadId=${encodeURIComponent(leadId)}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify([{ Attribute: attr, Value: value ?? "" }]),
    });
    if (!res.ok) console.error(`[leadsquared] field ${attr} update returned ${res.status}`);
    return res.ok;
  } catch (err) {
    console.error(`[leadsquared] field ${attr} update failed:`, errorMessage(err));
    return false;
  }
}

// Creates a task on a lead, due tomorrow by default, assigned to the lead's
// LeadSquared owner (looked up by id when the caller doesn't pass one) so it
// lands with their counsellor rather than the API user. True only when
// LeadSquared answers Success — see lsqtask.ts for the request and why.
export async function createLeadTask(leadId: string, p: { name: string; notes?: string; dueDate?: string; ownerEmail?: string | null }): Promise<boolean> {
  if (!await lsqConfigured() || !leadId || !p.name?.trim()) return false;
  try {
    const { accessKey, secretKey, host } = await cfg();
    const keys = `accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}`;
    let ownerEmail = (p.ownerEmail ?? "").trim() || null;
    if (!ownerEmail) {
      // Best-effort: with no owner the task still gets created, on the API user.
      const r = await lsqFetch(`${host}/v2/LeadManagement.svc/Leads.GetById?${keys}&id=${encodeURIComponent(leadId)}`).catch(() => null);
      const rows = r?.ok ? await r.json().catch(() => null) : null;
      const lead = Array.isArray(rows) ? rows[0] as Record<string, unknown> | undefined : undefined;
      ownerEmail = String(lead?.OwnerIdEmailAddress ?? "").trim() || null;
    }
    const res = await lsqFetch(`${host}/v2/Task.svc/Create?${keys}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(taskBody(leadId, { ...p, ownerEmail })),
    });
    const json = await res.json().catch(() => null);
    const ok = taskAccepted(res.status, json);
    if (!ok) {
      const why = json && typeof json === "object" ? String((json as Record<string, unknown>).ExceptionMessage ?? (json as Record<string, unknown>).Message ?? "") : "";
      console.error(JSON.stringify({ tag: "lsq_task_failed", status: res.status, why: why.slice(0, 200), owner: !!ownerEmail }));
    }
    return ok;
  } catch (err) {
    console.error("[leadsquared] task create failed:", errorMessage(err));
    return false;
  }
}

// Looks up the full LeadSquared lead for a phone number (the first match). Tries
// +<digits> first (LSQ usually stores E.164), then bare digits, plus the last-10
// form so a lead saved WITHOUT a country code (common for Indian numbers) still
// matches the WhatsApp sender id (e.g. 91XXXXXXXXXX vs a lead saved as XXXXXXXXXX).
async function retrieveLeads(phone: string): Promise<Record<string, unknown>[]> {
  const { accessKey, secretKey, host } = await cfg();
  const digits = (phone || "").replace(/\D/g, "");
  if (!digits) return [];
  const last10 = digits.length > 10 ? digits.slice(-10) : "";
  // Last resort: the number as LeadSquared MANGLES it. Its Phone field is
  // India-default and prepends +91 to whatever it is given, so a lead another
  // tool saved with a full international number is stored as "+91-<that
  // number>": a Pakistani +92 3xx lead lives at "+91-923…". None of the forms
  // above match it, while Lead.Capture's duplicate check does, so the create is
  // refused ("A Lead with same Phone Number already exists") and the push dies.
  // That is what stranded two leads on 23 and 31 Oct. Asking for "91" + the
  // full number finds that same person; it only runs when nothing else did.
  const mangled = digits.length >= 11 ? `91${digits}` : "";
  let okResponses = 0;
  for (const candidate of [`+${digits}`, digits, ...(last10 ? [`+${last10}`, last10] : []), ...(mangled ? [mangled] : [])]) {
    const url = `${host}/v2/LeadManagement.svc/RetrieveLeadByPhoneNumber?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}&phone=${encodeURIComponent(candidate)}`;
    const res = await lsqFetch(url, { signal: AbortSignal.timeout(8000) });   // a hung LSQ socket must not stall webhooks/cron
    if (!res.ok) continue;
    okResponses++;
    const leads = (await res.json().catch(() => [])) as Record<string, unknown>[];
    if (Array.isArray(leads) && leads[0]?.ProspectID) return leads;
  }
  // Every candidate was rejected (401 bad key / wrong host / 429) — that's a
  // LOOKUP FAILURE, not "no lead". Throw so activity pushes retry via the queue
  // instead of silently dropping (the classic mis-escaped-key 401). A genuine
  // no-match returns [] above via ok responses with empty results.
  if (okResponses === 0) throw new Error("lead lookup rejected for all phone forms (check LSQ keys/host or rate limit)");
  return [];
}

async function retrieveLead(phone: string): Promise<Record<string, unknown> | null> {
  return (await retrieveLeads(phone))[0] ?? null;
}

export interface CrmFieldInfo { name: string; label: string; options: string[] }

/**
 * The CRM's lead fields, for the AI audience rule editor's dropdowns: field
 * names, display names, and the choices of dropdown fields (a stage list, a
 * score list). Schema only — never a lead's values. Null when the CRM could not
 * be read; the editor then still lets an admin type a field name.
 */
export async function lsqLeadFields(): Promise<CrmFieldInfo[] | null> {
  if (!await lsqConfigured()) return null;
  try {
    const { accessKey, secretKey, host } = await cfg();
    const res = await lsqFetch(`${host}/v2/LeadManagement.svc/LeadsMetaData.Get?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const rows = await res.json().catch(() => null);
    if (!Array.isArray(rows)) return null;
    const out: CrmFieldInfo[] = [];
    for (const f of rows as Record<string, unknown>[]) {
      const name = String(f.SchemaName ?? "").trim();
      if (!/^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(name)) continue;
      const options = Array.isArray(f.Options)
        ? [...new Set((f.Options as Record<string, unknown>[]).map(o => String(o.Text ?? o.Value ?? "").trim()).filter(o => o && o.length <= 200))].slice(0, 300)
        : [];
      out.push({ name, label: String(f.DisplayName ?? name).trim() || name, options });
    }
    return out.sort((a, b) => (a.name === "ProspectStage" ? -1 : b.name === "ProspectStage" ? 1 : a.label.localeCompare(b.label)));
  } catch (err) {
    console.error("[leadsquared] field list failed:", errorMessage(err));
    return null;
  }
}

/** Always kept from a CRM record: what a hand-off task and the "check a number" tool need. */
export const CRM_CORE_FIELDS = ["ProspectID", "ProspectStage", "OwnerIdEmailAddress"] as const;

/**
 * One CRM record cut down to the fields asked for (plus CRM_CORE_FIELDS). Empty
 * and "null"-looking values are left out, so a field that is absent reads the
 * same as one LeadSquared returned blank.
 */
export function pickLeadFields(lead: Record<string, unknown>, fields: readonly string[]): Record<string, string> {
  const flat = flattenLead(lead);
  const out: Record<string, string> = {};
  for (const f of new Set([...CRM_CORE_FIELDS, ...fields])) {
    const v = String(flat[f] ?? "").trim();
    if (v && !/^(null|undefined)$/i.test(v)) out[f] = v.slice(0, 256);
  }
  return out;
}

/**
 * EVERY CRM record for a phone — not just the first, because one number often
 * has two leads (77 such duplicates were counted on 8 Dec) and a rule must be
 * able to match either. `reached: false` means LeadSquared could not be asked
 * or refused every form of the number: that is "unknown", never "no record".
 */
export async function crmLeadsByPhone(phone: string, fields: readonly string[]): Promise<{ reached: boolean; leads: Record<string, string>[] }> {
  if (!await lsqConfigured()) return { reached: false, leads: [] };
  try {
    const rows = await retrieveLeads(phone);
    return { reached: true, leads: rows.filter(r => r && r.ProspectID).map(r => pickLeadFields(r, fields)) };
  } catch (err) {
    console.error("[leadsquared] CRM lookup failed:", errorMessage(err));
    return { reached: false, leads: [] };
  }
}

/** LeadSquared stamps CreatedOn as "YYYY-MM-DD HH:mm:ss.SSS", in UTC. */
/**
 * Parse a LeadSquared timestamp ("YYYY-MM-DD HH:mm:ss.SSS") as UTC.
 *
 * LSQ returns these without a zone. Reading them with the server's local
 * clock would be wrong by five and a half hours against production, which
 * runs on UTC while the business runs on IST — and for the stage poll that
 * error is not cosmetic: a watermark half a day out either replays leads or
 * skips them.
 */
export function lsqTimestamp(raw: unknown): number {
  const s = String(raw ?? "").trim();
  if (!s) return 0;
  return Date.parse(s.replace(" ", "T") + (/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? "" : "Z")) || 0;
}

function leadCreatedAt(lead: Record<string, unknown>): number {
  return lsqTimestamp(lead.CreatedOn);
}

// How long a just-created lead is allowed to take to become readable, and how
// recent a lead must be to be the one we just made.
//
// Read at call time, not at import: the suite sets it to 0 so a test that
// stubs "no lead yet" finishes instead of waiting a minute, and one test turns
// it back up to prove the polling itself works.
const captureResolveMs = () => Number(process.env.LSQ_CAPTURE_RESOLVE_MS ?? 60_000) || 0;
const CAPTURE_RECENT_MS = 2 * 60_000;

/**
 * The ProspectID of the lead Lead.Capture just made.
 *
 * Polls, because the lead is not always readable the instant the capture
 * returns. Returns null rather than guessing: the caller then parks the work
 * and the queue replays it, which is the ONLY safe answer. Handing back
 * Lead.Capture's own id instead is what produced the 6 Oct failure — every
 * write aimed at a lead that did not exist, for ten minutes, silently.
 */
async function resolveCapturedLeadId(digits: string, capturedBefore: number): Promise<string | null> {
  const deadline = Date.now() + captureResolveMs();
  for (let wait = 500; ; wait = Math.min(wait * 2, 8000)) {
    const leads = await retrieveLeads(digits).catch(() => [] as Record<string, unknown>[]);
    if (leads.length === 1) return String(leads[0].ProspectID);
    if (leads.length > 1) {
      // A phone with more than one lead. Ours is the one made moments ago;
      // anything older is a duplicate that was already there, and writing our
      // label onto it would relabel somebody else's record.
      const fresh = leads
        .filter(l => leadCreatedAt(l) >= capturedBefore - CAPTURE_RECENT_MS)
        .sort((a, b) => leadCreatedAt(b) - leadCreatedAt(a))[0];
      if (fresh) return String(fresh.ProspectID);
      console.warn(`[leadsquared] ${leads.length} leads for this phone and none created recently — using the first`);
      return String(leads[0].ProspectID);
    }
    if (Date.now() + wait >= deadline) return null;
    await new Promise(r => setTimeout(r, wait));
  }
}


// ProspectID only — the common case. Wraps retrieveLead so both share the exact
// same candidate/throw semantics.
async function findLeadId(phone: string): Promise<string | null> {
  return ((await retrieveLead(phone))?.ProspectID as string | undefined) ?? null;
}

// Looks up the LeadSquared ProspectID by Instagram handle. Requires the org to
// store the handle in a lead field whose schema name is set in LSQ_IG_HANDLE_FIELD
// (e.g. mx_Instagram). Tries the bare handle and the @-prefixed form. Returns null
// when the field isn't configured or no lead matches.
async function findLeadIdByHandle(handle: string, field: string = (process.env.LSQ_IG_HANDLE_FIELD ?? "").trim()): Promise<string | null> {
  const { accessKey, secretKey, host } = await cfg();
  const h = (handle || "").replace(/^@/, "").trim();
  if (!field || !h) return null;
  let okResponses = 0;
  for (const value of [h, `@${h}`]) {
    try {
      const url = `${host}/v2/LeadManagement.svc/Leads.Get?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}`;
      const res = await lsqFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ Parameter: { LookupName: field, LookupValue: value }, Paging: { PageIndex: 1, PageSize: 1 } }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) continue;
      okResponses++;
      const data = (await res.json().catch(() => null)) as { ProspectID?: string }[] | null;
      if (Array.isArray(data) && data[0]?.ProspectID) return data[0].ProspectID;
    } catch { /* try next candidate */ }
  }
  // Both forms rejected/unreachable = lookup FAILURE (throw → queue retry), not
  // "no lead" — mirrors findLeadId.
  if (okResponses === 0) throw new Error("handle lookup rejected for all forms (check LSQ keys/host or rate limit)");
  return null;
}

// Pulls the first phone-like number out of free text (e.g. an Instagram lead
// typing their WhatsApp number). Returns normalized digits (10-15) or null.
export function extractPhone(text: string): string | null {
  const candidates = (text || "").match(/\+?\d[\d\s().-]{8,}\d/g);
  if (!candidates) return null;
  for (const c of candidates) {
    const d = c.replace(/\D/g, "");
    if (d.length >= 10 && d.length <= 15) return d;
  }
  return null;
}

// Pulls a real phone number out of a contact's collected attributes (e.g. one an
// Instagram lead shared in chat or a flow captured), so an IG conversation can be
// matched to an LSQ lead by phone. Returns null when no phone-like attribute exists.
export function phoneFromAttributes(attributes: Record<string, string> | null | undefined): string | null {
  for (const [k, v] of Object.entries(attributes ?? {})) {
    if (/phone|mobile|whats?app|contact|number/i.test(k) && String(v).replace(/\D/g, "").length >= 10) return String(v);
  }
  return null;
}

// The CRM picture of a lead, surfaced inside Live Chat / the profile drawer so
// sales sees stage/owner/score without opening LeadSquared.
export interface CrmLead {
  id: string;
  stage: string | null;
  owner: string | null;
  ownerEmail: string | null;   // OwnerIdEmailAddress — the join key to a portal member (handover.ts)
  score: number | null;
  source: string | null;
  fields: { label: string; value: string }[];   // a few extra useful fields when present
}

// ── Bulk extract (for LeadSquared-sourced drips) ─────────────────────────────
export type LeadCond = { field: string; op: "eq" | "contains" | "gt" | "lt"; value: string };
export interface ExtractedLead { phone: string; name: string }

// Flattens an LSQ lead record (flat dict OR { LeadPropertyList:[{Attribute,Value}] }).
function flattenLead(lead: Record<string, unknown>): Record<string, string> {
  const lpl = lead.LeadPropertyList as { Attribute?: string; Value?: string }[] | undefined;
  if (Array.isArray(lpl)) {
    const out: Record<string, string> = {};
    for (const p of lpl) if (p.Attribute) out[p.Attribute] = p.Value ?? "";
    return out;
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(lead)) out[k] = v == null ? "" : String(v);
  return out;
}

function matchesCond(lead: Record<string, string>, c: LeadCond): boolean {
  const raw = lead[c.field] ?? "";
  if (raw === "" && c.op !== "eq") return false;
  const a = raw.toLowerCase().trim(), b = (c.value ?? "").toLowerCase().trim();
  switch (c.op) {
    case "eq": return a === b;
    case "contains": return a.includes(b);
    case "gt": { const na = Number(raw), nb = Number(c.value); if (!isNaN(na) && !isNaN(nb)) return na > nb; const da = Date.parse(raw), db = Date.parse(c.value); return !isNaN(da) && !isNaN(db) && da > db; }
    case "lt": { const na = Number(raw), nb = Number(c.value); if (!isNaN(na) && !isNaN(nb)) return na < nb; const da = Date.parse(raw), db = Date.parse(c.value); return !isNaN(da) && !isNaN(db) && da < db; }
  }
}

/**
 * The lead fields pulled back for condition matching.
 *
 * Only the ANCHOR condition is evaluated by LeadSquared; every other condition
 * is checked here, against these columns. A field missing from this list is
 * therefore not "unfiltered" — matchesCond() reads it as empty and refuses the
 * lead, so the whole query silently returns nobody.
 *
 * That is what happened with the score fields. A counsellor grades a lead Hot
 * in LeadSquared, somebody writes "Lead Score equals Hot" as a second
 * condition, and the answer comes back empty with nothing to explain it. As
 * the single anchor it worked, because then LeadSquared does the filtering;
 * combined with anything else it could not.
 *
 * mx_Lead_Score is a CUSTOM field and will not exist in another LeadSquared
 * account. That is safe: Leads.Get ignores a column it does not recognise and
 * returns the rest (checked against the live API, not assumed), so this list
 * costs a missing key rather than an error.
 */
export const LEAD_COLUMNS = [
  "ProspectID", "FirstName", "LastName", "Phone", "Mobile", "EmailAddress",
  "ProspectStage", "Source", "Owner", "OwnerIdName", "OwnerIdEmailAddress",
  // mx_City and mx_Course_Interested are what the drip's audience rules are
  // written against: without them a polled lead fails the day 7, 12 and 18
  // gates and gets a two-message "four-week" nurture.
  "mx_City", "mx_Course_Interested", "CreatedOn", "ModifiedOn",
  // Where the lead enquired. mx_Course_Interested is unusable here, and the
  // enquiry page / campaign is where most leads actually name a course
  // (leadtokens.courseFromPageUrl).
  "mx_Page_Url", "mx_mx_UTM_Campaign", "SourceCampaign",
  // Scores. mx_Lead_Score is the one a counsellor sets by hand (Hot / Warm /
  // Cold / Junk); the other three are LeadSquared's own numeric scoring.
  "mx_Lead_Score", "Score", "EngagementScore", "QualityScore01",
];

// Extracts leads matching ALL conditions. The first equals-condition anchors a
// server-side LSQ query (Leads.Get, paged); the rest filter locally — so any
// combination of fields/operators works without depending on LSQ's fragile
// advanced-search payload. Requires ≥1 "eq" condition as the anchor.
export async function fetchLeads(conditions: LeadCond[], max = 2000): Promise<{ leads: ExtractedLead[]; scanned: number; truncated: boolean; error?: string }> {
  if (!await lsqConfigured()) return { leads: [], scanned: 0, truncated: false, error: "LeadSquared isn't configured." };
  const anchor = conditions.find(c => c.op === "eq" && c.field.trim() && c.value.trim());
  if (!anchor) return { leads: [], scanned: 0, truncated: false, error: "Add at least one exact-match (equals) condition to anchor the search." };
  const { accessKey, secretKey, host } = await cfg();
  const cols = LEAD_COLUMNS.join(",");
  const seen = new Set<string>();
  const leads: ExtractedLead[] = [];
  let scanned = 0, truncated = false;
  try {
    for (let page = 1; page <= 50; page++) {
      const res = await lsqFetch(`${host}/v2/LeadManagement.svc/Leads.Get?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ Parameter: { LookupName: anchor.field.trim(), LookupValue: anchor.value.trim() }, Columns: { Include_CSV: cols }, Paging: { PageIndex: page, PageSize: 1000 }, Sorting: { ColumnName: "CreatedOn", Direction: "1" } }),
      });
      if (!res.ok) return { leads, scanned, truncated, error: `LeadSquared search failed (HTTP ${res.status}).` };
      const data = await res.json().catch(() => null);
      const rows = (Array.isArray(data) ? data : (data?.Leads ?? [])) as Record<string, unknown>[];
      if (!rows.length) break;
      for (const row of rows) {
        scanned++;
        const lead = flattenLead(row);
        if (!conditions.every(c => matchesCond(lead, c))) continue;
        const phone = (lead.Mobile || lead.Phone || "").replace(/\D/g, "");
        if (phone.length < 10 || seen.has(phone.slice(-10))) continue;
        seen.add(phone.slice(-10));
        leads.push({ phone, name: `${lead.FirstName ?? ""} ${lead.LastName ?? ""}`.trim() });
        if (leads.length >= max) { truncated = true; break; }
      }
      if (truncated || rows.length < 1000) break;
    }
    return { leads, scanned, truncated };
  } catch (err) {
    return { leads, scanned, truncated, error: errorMessage(err) };
  }
}

// ── Asking LeadSquared what changed, instead of waiting to be told ──────────
//
// The stage-change webhook needs an Automation configured inside LeadSquared,
// and LeadSquared has no API for creating one — it is UI-only. That made the
// whole stage-drip feature hostage to somebody else's console, and it stayed
// that way from 1 October with nothing enrolled.
//
// This reads the same facts directly. Leads.Get anchored on ProspectStage is a
// server-side exact match (the one thing LSQ's search does reliably — see the
// note on LEAD_COLUMNS), so the stage filter costs nothing; ModifiedOn is then
// applied here to narrow it to leads that moved recently.
//
// Sorted newest-first so the usual case reads ONE page and stops. The sort is
// an optimisation, never a correctness assumption: every row is still checked
// against `sinceMs` individually, so if LeadSquared ignores the Sorting block
// this gets slower and stays right.
export interface ChangedLead { ev: LsqEvent; modifiedAt: number }

export async function leadsOnStageSince(
  stage: string,
  sinceMs: number,
  max = 200,
): Promise<{ changed: ChangedLead[]; scanned: number; truncated: boolean; error?: string }> {
  const empty = { changed: [] as ChangedLead[], scanned: 0, truncated: false };
  if (!await lsqConfigured()) return { ...empty, error: "LeadSquared isn't configured." };
  if (!stage.trim()) return { ...empty, error: "No stage configured to watch." };

  const { accessKey, secretKey, host } = await cfg();
  const cols = LEAD_COLUMNS.join(",");
  const changed: ChangedLead[] = [];
  const seen = new Set<string>();
  let scanned = 0, truncated = false;

  try {
    for (let page = 1; page <= 20; page++) {
      const res = await lsqFetch(`${host}/v2/LeadManagement.svc/Leads.Get?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          Parameter: { LookupName: "ProspectStage", LookupValue: stage.trim() },
          Columns: { Include_CSV: cols },
          Paging: { PageIndex: page, PageSize: 200 },
          Sorting: { ColumnName: "ModifiedOn", Direction: "1" },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return { changed, scanned, truncated, error: `LeadSquared search failed (HTTP ${res.status}).` };
      const data = await res.json().catch(() => null);
      const rows = (Array.isArray(data) ? data : (data?.Leads ?? [])) as Record<string, unknown>[];
      if (!rows.length) break;

      let matchedOnPage = 0;
      for (const row of rows) {
        scanned++;
        const lead = flattenLead(row);
        const modifiedAt = lsqTimestamp(lead.ModifiedOn);
        // A lead with no readable ModifiedOn cannot be placed in time. Skipping
        // it is the safe answer: the alternative is treating it as "just now"
        // and re-enrolling it on every single pass, forever.
        if (!modifiedAt || modifiedAt <= sinceMs) continue;
        matchedOnPage++;

        const phone = (lead.Phone || lead.Mobile || "").replace(/\D/g, "");
        if (phone.length < 10) continue;
        const key = phone.slice(-10);
        if (seen.has(key)) continue;
        seen.add(key);

        const name = `${lead.FirstName ?? ""} ${lead.LastName ?? ""}`.trim();
        const ownerEmail = (lead.OwnerIdEmailAddress || "").trim().toLowerCase();
        changed.push({
          modifiedAt,
          ev: {
            // Labelled for what it is. The label only affects logging — every
            // action downstream is driven by the fields — but it is also what
            // keeps a "created"-triggered lead-welcome from firing on a sweep.
            event: "stage_changed",
            phone,
            name: name || null,
            email: (lead.EmailAddress || "").trim() || null,
            ownerEmail: ownerEmail || null,
            ownerName: (lead.OwnerIdName || "").trim() || null,
            stage: (lead.ProspectStage || "").trim() || null,
            leadScore: (lead.mx_Lead_Score || "").trim() || null,
            leadId: (lead.ProspectID || "").trim() || null,
            source: (lead.Source || "").trim() || null,
            course: (lead.mx_Course_Interested || "").trim() || null,
            city: (lead.mx_City || "").trim() || null,
            pageUrl: (lead.mx_Page_Url || "").trim() || null,
            campaign: (lead.mx_mx_UTM_Campaign || lead.SourceCampaign || "").trim() || null,
          },
        });
        if (changed.length >= max) { truncated = true; break; }
      }
      // Newest-first means a page with nothing new is past the window, and so
      // is every page after it.
      if (truncated || !matchedOnPage || rows.length < 200) break;
    }
    changed.sort((a, b) => a.modifiedAt - b.modifiedAt);   // oldest first — the watermark advances monotonically
    return { changed, scanned, truncated };
  } catch (err) {
    return { changed, scanned, truncated, error: errorMessage(err) };
  }
}

/**
 * One page of everyone on a stage, as the last ten digits of their numbers
 * (main and alternate both — a person counts as "already on the stage" by
 * either). Oldest record first, so leads added while a business is paging
 * through land after the pages already read rather than shifting them.
 *
 * Used to learn who is ALREADY on a stage before counting arrivals
 * (crmstageresults.ts). Reads only; no names, emails or other fields.
 */
export async function leadPhonesOnStage(stage: string, page: number, pageSize = 1000): Promise<{ phones: string[]; rows: number; error?: string }> {
  if (!await lsqConfigured()) return { phones: [], rows: 0, error: "LeadSquared isn't configured." };
  if (!stage.trim() || page < 1) return { phones: [], rows: 0, error: "No stage to read." };
  try {
    const { accessKey, secretKey, host } = await cfg();
    const res = await lsqFetch(`${host}/v2/LeadManagement.svc/Leads.Get?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        Parameter: { LookupName: "ProspectStage", LookupValue: stage.trim() },
        Columns: { Include_CSV: "Phone,Mobile" },
        Paging: { PageIndex: page, PageSize: pageSize },
        Sorting: { ColumnName: "CreatedOn", Direction: "0" },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return { phones: [], rows: 0, error: `LeadSquared search failed (HTTP ${res.status}).` };
    const data = await res.json().catch(() => null);
    const rows = (Array.isArray(data) ? data : (data?.Leads ?? [])) as Record<string, unknown>[];
    const phones = new Set<string>();
    for (const row of rows) {
      const lead = flattenLead(row);
      for (const p of [lead.Phone, lead.Mobile]) {
        const d = String(p ?? "").replace(/\D/g, "");
        if (d.length >= 10) phones.add(d.slice(-10));
      }
    }
    return { phones: [...phones], rows: rows.length };
  } catch (err) {
    return { phones: [], rows: 0, error: errorMessage(err) };
  }
}

// ── People and owners (the "Personal chat" button, 11 Dec 2026) ─────────────

export interface LsqUser { id: string; email: string; firstName: string; lastName: string; active: boolean }

// Who can own a lead. Read on every button tap, and changes about weekly.
// Per tenant: each business has its own LeadSquared account.
const usersCache = tenantCache<LsqUser[]>(10 * 60_000);

/**
 * The account's users, or null when they could not be read. Null and [] are
 * different answers: null means "we do not know who is active", and the
 * caller must then take nobody's lead.
 */
export async function lsqUsers(): Promise<LsqUser[] | null> {
  const hit = usersCache.get();
  if (hit) return hit;
  if (!await lsqConfigured()) return null;
  try {
    const { accessKey, secretKey, host } = await cfg();
    const res = await lsqFetch(`${host}/v2/UserManagement.svc/Users.Get?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}`);
    if (!res.ok) return null;
    const rows = JSON.parse(await res.text()) as unknown;
    if (!Array.isArray(rows)) return null;
    const users = (rows as Record<string, unknown>[])
      .map(u => ({
        id: String(u.ID ?? "").trim(),
        email: String(u.EmailAddress ?? "").trim().toLowerCase(),
        firstName: String(u.FirstName ?? "").trim(),
        lastName: String(u.LastName ?? "").trim(),
        // LeadSquared's StatusCode: "0" is an active user, anything else is not.
        active: String(u.StatusCode ?? "") === "0",
      }))
      .filter(u => u.id && u.email);
    return usersCache.set(users);
  } catch (err) {
    console.error("[leadsquared] users read failed:", errorMessage(err));
    return null;
  }
}

/**
 * A person's own mobile from their LeadSquared profile, as digits with the
 * country code, or null. Users.Get carries no phone at all; only the
 * single-user read does. Used when WhatsApp can't say a personal line's number
 * (a line that has dropped off the account). A number without a country code
 * is no use to wa.me, so it counts as none.
 */
export async function lsqUserMobile(userId: string): Promise<string | null> {
  const id = (userId ?? "").trim();
  if (!id || !await lsqConfigured()) return null;
  try {
    const { accessKey, secretKey, host } = await cfg();
    const res = await lsqFetch(`${host}/v2/UserManagement.svc/User/Retrieve/ByUserId?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}&userId=${encodeURIComponent(id)}`);
    if (!res.ok) return null;
    const body = JSON.parse(await res.text()) as unknown;
    const rec = (Array.isArray(body) ? body[0] : body) as Record<string, unknown> | null;
    if (!rec || typeof rec !== "object") return null;
    for (const field of ["PhoneMobile", "PhoneMain"]) {
      const digits = String(rec[field] ?? "").replace(/\D/g, "");
      if (digits.length >= 11 && digits.length <= 15) return digits;
    }
    return null;
  } catch (err) {
    console.error("[leadsquared] user profile read failed:", errorMessage(err));
    return null;
  }
}

/**
 * A lead's id and owner by phone. `reached` says LeadSquared actually
 * answered: a lead with no owner, or no lead at all, is an answer; a failed
 * or unconfigured call is not, and an owner must never be changed on it.
 */
export async function lookupLeadOwner(phone: string): Promise<{ reached: boolean; leadId: string | null; ownerEmail: string | null }> {
  const nobody = { leadId: null, ownerEmail: null };
  if (!await lsqConfigured()) return { reached: false, ...nobody };
  const digits = (phone || "").replace(/\D/g, "");
  if (!digits) return { reached: false, ...nobody };
  let reached = false;
  try {
    const { accessKey, secretKey, host } = await cfg();
    for (const candidate of [`+${digits}`, digits]) {
      const res = await lsqFetch(`${host}/v2/LeadManagement.svc/RetrieveLeadByPhoneNumber?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}&phone=${encodeURIComponent(candidate)}`);
      if (!res.ok) continue;
      reached = true;
      const leads = JSON.parse(await res.text()) as unknown;
      const l = Array.isArray(leads) ? (leads[0] as Record<string, unknown> | undefined) : undefined;
      if (!l?.ProspectID) continue;
      const email = String(l.OwnerIdEmailAddress ?? l.OwnerEmailAddress ?? "").trim().toLowerCase();
      return { reached: true, leadId: String(l.ProspectID), ownerEmail: email && !/^(null|undefined)$/.test(email) ? email : null };
    }
  } catch (err) {
    console.error("[leadsquared] owner lookup failed:", errorMessage(err));
    return { reached: false, ...nobody };
  }
  return { reached, ...nobody };
}

/**
 * Make `userId` the lead's owner. True only when LeadSquared says Success —
 * it answers HTTP 200 to an update it ignores, so the status alone proves
 * nothing.
 */
export async function setLeadOwner(leadId: string, userId: string): Promise<boolean> {
  if (!leadId?.trim() || !userId?.trim()) return false;
  if (!await lsqConfigured()) return false;
  try {
    const { accessKey, secretKey, host } = await cfg();
    const res = await lsqFetch(`${host}/v2/LeadManagement.svc/Lead.Update?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}&leadId=${encodeURIComponent(leadId.trim())}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify([{ Attribute: "OwnerId", Value: userId.trim() }]),
    });
    const text = await res.text().catch(() => "");
    let body: { Status?: string } | null = null;
    try { body = JSON.parse(text); } catch { /* not JSON: not a success */ }
    if (res.ok && body?.Status === "Success") return true;
    console.error(`[leadsquared] owner update refused (HTTP ${res.status})`);
    return false;
  } catch (err) {
    console.error("[leadsquared] owner update failed:", errorMessage(err));
    return false;
  }
}

// Reads the lead's core CRM fields by phone. Returns null when LSQ isn't
// configured or the number isn't in the CRM. Never throws.
export async function fetchLeadDetails(phone: string): Promise<CrmLead | null> {
  if (!await lsqConfigured()) return null;
  try {
    const { accessKey, secretKey, host } = await cfg();
    const digits = (phone || "").replace(/\D/g, "");
    if (!digits) return null;
    for (const candidate of [`+${digits}`, digits]) {
      const url = `${host}/v2/LeadManagement.svc/RetrieveLeadByPhoneNumber?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}&phone=${encodeURIComponent(candidate)}`;
      const res = await lsqFetch(url);
      if (!res.ok) continue;
      const leads = (await res.json().catch(() => [])) as Record<string, unknown>[];
      const l = Array.isArray(leads) ? leads[0] : null;
      if (!l || !l.ProspectID) continue;
      const g = (k: string): string | null => { const v = l[k]; if (v == null) return null; const s = String(v).trim(); return s === "" || /^(null|undefined)$/i.test(s) ? null : s; };
      const scoreRaw = g("Score") ?? g("EngagementScore");
      const extras: { label: string; value: string }[] = [];
      for (const [key, label] of [["Company", "Company"], ["mx_City", "City"], ["mx_Course", "Course"], ["ProspectStageReason", "Stage reason"], ["Notes", "Notes"]] as const) {
        const v = g(key);
        if (v) extras.push({ label, value: v.slice(0, 200) });
      }
      return {
        id: String(l.ProspectID),
        stage: g("ProspectStage"),
        owner: g("OwnerIdName") ?? g("Owner") ?? g("OwnerName"),
        ownerEmail: (g("OwnerIdEmailAddress") ?? g("OwnerEmailAddress"))?.toLowerCase() ?? null,
        score: scoreRaw != null && !isNaN(Number(scoreRaw)) ? Number(scoreRaw) : null,
        source: g("Source"),
        fields: extras,
      };
    }
    return null;
  } catch (err) {
    console.error("[leadsquared] lead lookup failed:", errorMessage(err));
    return null;
  }
}

// ── Push plumbing: try-now, queue on retriable failure ────────────────────────

export interface WaActivityInput {
  phone: string;
  direction: "inbound" | "outbound";
  body: string;
  via?: "lead" | "bot" | "agent" | "crm" | "campaign";
  // Lead SOURCE for an auto-created lead (first inbound only). Set from the
  // click-to-chat tracked link's [ref:CODE] → Handle Hub source label, so a
  // WhatsApp chat opened from a paid ad lands in the CRM under that campaign's
  // source (e.g. "ppc-whatsapp") instead of the generic "WhatsApp". Organic
  // chats leave this unset. Existing leads keep their original source untouched.
  source?: string;
  /**
   * Per-page campaign label for mx_Type_Filter, on a NEWLY CREATED lead only.
   *
   * Reports group on Source, so every paid WhatsApp lead now shares one Source
   * ("ppc-whatsapp") and the page detail moves here. Deliberately NOT part of
   * `fields`: those are written on existing leads too, and an existing lead's
   * mx_Type_Filter carries values reports depend on (e.g. "Organic") that this
   * must never overwrite.
   */
  typeFilter?: string;
  // Name for an auto-created lead (first inbound only) — the WhatsApp profile
  // name, so a brand-new lead isn't created as "No Name". Existing leads keep
  // their name; a later flow-captured name backfills via syncLeadProfile.
  name?: string;
  // Custom LSQ attributes to write onto the lead, new or existing (0078).
  // Currently the visitor's mx_GCLID / mx_sclx_id, which is what lets a
  // WhatsApp lead be graded by Google Ads bidding rather than arriving
  // anonymous. Rides the retry queue too: enqueueCrmSync stores this whole
  // input as jsonb, so a replay writes the fields as well.
  fields?: { Attribute: string; Value: string }[];
}

export interface ChatActivityInput {
  phone?: string | null;
  handle?: string | null;
  direction: "inbound" | "outbound";
  body: string;
  via?: "lead" | "bot" | "agent";
  channel: string;                 // "Instagram" | "Messenger" | "Web chat"
  source?: string;                 // ad-origin source for an auto-created lead (defaults to channel)
}

type PushResult = { ok: true } | { ok: false; retriable: boolean; error: string };

// Statuses worth retrying: auth (fixable keys), timeout, rate limit, LSQ down.
// 400/404 are permanent (bad payload / deleted lead) — retrying can't help.
const RETRIABLE_HTTP = new Set([401, 403, 408, 429, 500, 502, 503, 504]);

// LeadSquared does NOT use HTTP status to separate "our fault" from "your
// input is wrong": a rejected ActivityEvent comes back as HTTP 500 with an
// MXException body, and some rejections even come back as HTTP 200 with
// {"Status":"Failed"}. Both were being read as success-or-retry, which is how
// deactivating the custom activity type produced a silent, day-long outage:
// every push "retried" to the attempt cap and the buffered messages were then
// deleted. Anything that is LSQ telling us the request itself is invalid is
// permanent — retrying it can never help.
function lsqRejectedInput(body: string): boolean {
  return /IsMXException|MXInvalidActivityException|Invalid event code|invalid or empty|"Status"\s*:\s*"(Failed|Error)"/i.test(body);
}

// LeadSquared saying "slow down". Its 429 body carries "Status":"Error" too,
// which lsqRejectedInput reads as a refused request, so this is checked FIRST:
// on 9 Dec 2026 a burst of 56 chat notes hit the limit and every one was parked
// for 24 hours as if LeadSquared had refused it. A rate limit is only a wait.
export function lsqRateLimited(text: string): boolean {
  return /MXAPIRateLimit|^HTTP 429\b/i.test(text);
}

// Narrower than lsqRejectedInput: LeadSquared is rejecting the LEAD we pointed
// at, not the request. Deleting a lead in the CRM leaves every buffered session
// for it failing with this for ever, and unlike a bad event code there is
// nothing a person can fix — the destination is gone.
//
// Kept separate from lsqRejectedInput on purpose. A deactivated activity type
// rejects pushes for leads that genuinely exist (the 24 Aug outage), so the two
// must never be conflated: one is recoverable and waits, the other is terminal.
function lsqLeadMissing(body: string): boolean {
  return /MXInvalidEntityReference|Lead\s*not\s*found/i.test(body);
}

/**
 * Does LeadSquared hold a lead for this phone — and did we actually find out?
 *
 * getLeadIdByPhone answers null for BOTH "no such lead" and "the lookup was
 * refused", because it swallows findLeadId's throw. That conflation is
 * harmless when the answer only gates a retry, and dangerous the moment it
 * gates a discard: a mis-escaped key or a rate-limit spike would read as "this
 * person isn't in the CRM" and bin real chat history.
 *
 * So this keeps the distinction findLeadId already makes. `known` is false when
 * every candidate form was rejected, and the caller must then assume nothing.
 */
async function lookupLeadDefinitively(phone: string): Promise<{ known: boolean; leadId: string | null }> {
  try {
    return { known: true, leadId: await findLeadId(phone) };
  } catch {
    return { known: false, leadId: null };     // 401 / 429 / unreachable — not an answer
  }
}

async function postActivity(leadId: string, note: string): Promise<PushResult> {
  const { accessKey, secretKey, host, activityCode } = await cfg();
  try {
    const res = await lsqFetch(`${host}/v2/ProspectActivity.svc/Create?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ RelatedProspectId: leadId, ActivityEvent: activityCode, ActivityNote: note }),
      signal: AbortSignal.timeout(8000),
    });
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    // A 2xx is only a real success if LSQ didn't put a failure in the body.
    const limited = res.status === 429 || lsqRateLimited(detail);
    if (res.ok && !limited && !lsqRejectedInput(detail)) return { ok: true };
    const retriable = limited || (!res.ok && RETRIABLE_HTTP.has(res.status) && !lsqRejectedInput(detail));
    return { ok: false, retriable, error: `HTTP ${res.status} (lead ${leadId}, event ${activityCode}): ${detail}` };
  } catch (err) {
    return { ok: false, retriable: true, error: errorMessage(err) };   // network — always retriable
  }
}

// Append one line to a lead's session buffer (wa_crm_session, 0065) instead of
// posting it as its own LeadSquared activity — flushCrmSessions combines the
// whole session into one note once it goes quiet. Optimistic-concurrency CAS
// retry (on last_message_at) so two messages for the same lead landing at
// nearly the same time can't clobber each other's append (lost-update).
async function bufferSessionLine(kind: "wa" | "chat", phone: string, channel: string, leadId: string, line: string): Promise<PushResult> {
  const key = { kind, phone, channel };
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      const existing = await db().from("wa_crm_session").select("id, lines, last_message_at").match(key).maybeSingle();
      if (existing.error) throw existing.error;
      const now = new Date().toISOString();
      if (existing.data) {
        const lines = [...((existing.data.lines as string[]) ?? []), line];
        const upd = await db().from("wa_crm_session")
          .update({ lines, lead_id: leadId, last_message_at: now })
          .eq("id", existing.data.id).eq("last_message_at", existing.data.last_message_at as string)
          .select("id");
        if (upd.error) throw upd.error;
        if (upd.data?.length) return { ok: true };   // won the race
        continue;   // someone else (a concurrent message, or a flush lease) updated it first — retry with fresh data
      }
      const ins = await db().from("wa_crm_session").insert({ kind, phone, channel, lead_id: leadId, lines: [line] });
      if (!ins.error) return { ok: true };
      // Likely a unique-violation (another concurrent insert won) — loop back
      // and pick it up as an update instead.
    }
    return { ok: false, retriable: true, error: "session buffer write contention (gave up after 5 attempts)" };
  } catch (err) {
    return { ok: false, retriable: true, error: `session buffer write failed: ${errorMessage(err)}` };
  }
}

// One attempt at a WhatsApp timeline push. Lookup/create failures are retriable
// (findLeadId throws on total rejection); "phone not in CRM" is a clean no-op.
async function tryWaActivity(p: WaActivityInput): Promise<PushResult> {
  try {
    let leadId = await findLeadId(p.phone);
    // New inbound contact + auto-create on → create the lead, then attach.
    if (!leadId && p.direction === "inbound" && autoCreateLeads()) {
      if (!plausiblePhone(p.phone)) return { ok: true };   // fake/typo number → not a real lead; don't queue it to death
      leadId = await createOrUpdateLead({ phone: p.phone, source: p.source || "WhatsApp", name: p.name, fields: p.fields });
      // A create that answered null is a FAILURE (Lead.Capture rejected, keys
      // broken), not "phone not in CRM" — treating it as ok silently dropped
      // two days of WhatsApp leads (18–20 Jul). Park it; the queue replay
      // re-runs this whole attempt including the create.
      if (!leadId) return { ok: false, retriable: true, error: `Couldn't create the lead: ${leadCreateFailure(p.phone)}` };
      // Campaign label, in its OWN request and only now that the lead exists.
      //
      // mx_Type_Filter is a DROPDOWN. LeadSquared answers an unlisted option
      // with a success-shaped response and discards the WHOLE payload, so
      // sending it alongside the click ids would silently cost us mx_gclid and
      // mx_sclx_id — the exact failure the note on lsqFields describes, and one
      // that has already cost this integration a fortnight of attribution. A
      // separate call means a rejected label costs only the label.
      if (p.typeFilter) await setLeadTypeFilter(leadId, p.typeFilter, { phone: p.phone });
    }
    else if (leadId) {
      // Attribution that arrives AFTER the lead exists.
      //
      // This branch used to write the click identifiers and nothing else, so a
      // lead already in LeadSquared when the WhatsApp tap landed never got its
      // page label at all — which is most of them, because the landing page's
      // own capture usually beats the tap. Lead 487960ac is the worked example:
      // created from an inbound with no resolvable reference, so Source fell
      // back to "WhatsApp", and by the time the label resolved the lead existed
      // and nothing wrote it.
      //
      // Source is still never touched here — that is the rule, and it is what
      // keeps a landing-page lead's own attribution intact. Only the label,
      // and only when the field is empty.
      // The click identifiers. createOrUpdateLead's existing-lead branch is a
      // Lead.Update of these fields alone, so Source / Owner / ProspectStage
      // are untouched, and its 10-minute id cache means this costs no extra
      // lookup in practice.
      if (p.fields?.length) await createOrUpdateLead({ phone: p.phone, fields: p.fields }).catch(() => null);
      if (p.typeFilter) await setLeadTypeFilter(leadId, p.typeFilter, { phone: p.phone });
    }
    if (!leadId) return { ok: true }; // phone not in CRM — nothing to attach to
    if (p.direction === "inbound") await setLeadCountry(leadId, p.phone);

    // A lead outside India carries their flag on every line of the timeline.
    const abroad = foreignCountry(p.phone);
    const arrow = p.direction === "inbound" ? `⬅️ Lead${abroad ? ` ${abroad.flag} ${abroad.name}` : ""}`
      : "➡️ " + (p.via === "bot" ? "AI Assistant" : p.via === "crm" ? "Sales (CRM)" : p.via === "campaign" ? "Campaign" : "Agent");
    return await bufferSessionLine("wa", p.phone.replace(/\D/g, ""), "", leadId, `${arrow}: ${p.body}`.slice(0, 1800));
  } catch (err) {
    return { ok: false, retriable: true, error: errorMessage(err) };
  }
}

// Fire-and-forget for callers: records one WhatsApp message on the lead's
// timeline. Never throws — CRM sync must not break message delivery. A
// retriably-failed push parks in wa_crm_sync and the cron replays it.
export async function pushWaActivity(p: WaActivityInput): Promise<void> {
  if (!await lsqConfigured()) return;
  // Paused: park it rather than attempt. Attempting would still create the lead.
  if (await lsqPaused()) { await enqueueCrmSync("wa", p, "sync paused"); return; }
  const r = await tryWaActivity(p);
  if (r.ok) return;
  if (r.retriable) { await enqueueCrmSync("wa", p, r.error); return; }
  console.error(`[leadsquared] activity push dropped (permanent): ${r.error}`);
}

// Generic CRM timeline push for the no-native-phone channels (Instagram /
// Messenger / Web chat). The lead is resolved by a known phone first (one shared
// in chat or captured by a flow), then by handle (Instagram, needs
// LSQ_IG_HANDLE_FIELD). The note is labelled with the channel so the timeline
// distinguishes them. Never throws — CRM sync must not break message handling —
// and LOGS push failures so a wrong activity code / key / host is visible instead
// of silently doing nothing.
async function tryChatActivity(p: ChatActivityInput): Promise<PushResult> {
  try {
    let leadId: string | null = null;
    if (p.phone) leadId = await findLeadId(p.phone);
    if (!leadId && p.handle) leadId = await findLeadIdByHandle(p.handle);
    // New inbound lead who shared a phone + auto-create on → create, then attach.
    if (!leadId && p.phone && p.direction === "inbound" && autoCreateLeads()) {
      if (!plausiblePhone(p.phone)) return { ok: true };   // fake/typo number → not a real lead; don't queue it to death
      leadId = await createOrUpdateLead({ phone: p.phone, name: p.handle ?? undefined, source: p.source || p.channel });
      // Same rule as tryWaActivity: a null create is a retriable failure, not
      // "no lead" — silence here loses brand-new leads.
      if (!leadId) return { ok: false, retriable: true, error: `Couldn't create the lead: ${leadCreateFailure(p.phone)}` };
    }
    if (!leadId) return { ok: true }; // can't match this contact to a CRM lead — skip

    const who = p.via === "bot" ? "AI Assistant" : p.via === "agent" ? "Agent" : "Sales";
    if (leadId && p.phone && p.direction === "inbound") await setLeadCountry(leadId, p.phone);
    const abroad = foreignCountry(p.phone);
    const arrow = p.direction === "inbound" ? `⬅️ Lead${abroad ? ` ${abroad.flag} ${abroad.name}` : ""} (${p.channel})` : `➡️ ${who} (${p.channel})`;
    const bufferPhone = p.phone ? p.phone.replace(/\D/g, "") : `handle:${p.handle}`;   // phone-less IG lead keyed by handle
    return await bufferSessionLine("chat", bufferPhone, p.channel, leadId, `${arrow}: ${p.body}`.slice(0, 1800));
  } catch (err) {
    return { ok: false, retriable: true, error: errorMessage(err) };
  }
}

export async function pushChatActivity(p: ChatActivityInput): Promise<void> {
  if (!await lsqConfigured()) return;
  if (await lsqPaused()) { await enqueueCrmSync("chat", p, "sync paused"); return; }
  const r = await tryChatActivity(p);
  if (r.ok) return;
  if (r.retriable) { await enqueueCrmSync("chat", p, r.error); return; }
  console.error(`[leadsquared] ${p.channel} activity push dropped (permanent): ${r.error}`);
}

// Instagram convenience wrapper — kept for existing callers.
export async function pushIgActivity(p: {
  igUserId: string;
  handle?: string | null;
  phone?: string | null;
  direction: "inbound" | "outbound";
  body: string;
  via?: "lead" | "bot" | "agent";
  source?: string;                 // per-channel CRM lead source (defaults to "Instagram")
}): Promise<void> {
  return pushChatActivity({ phone: p.phone, handle: p.handle, direction: p.direction, body: p.body, via: p.via, channel: "Instagram", source: p.source });
}

// ── CRM sync queue (wa_crm_sync, 0062) ────────────────────────────────────────
// Failed-retriable pushes park here; drainCrmSync (per-minute cron) replays with
// exponential backoff, deletes on success, dead-letters after the cap. Campaign
// blasts enqueue directly so thousands of sends never stampede LSQ's rate limits
// — the drain paces them.

const CRM_SYNC_MAX_ATTEMPTS = 8;
const CRM_SYNC_BACKOFF_MIN = [1, 5, 15, 60, 180, 360, 720, 1440];   // minutes by attempt #

// Queue one push for the drain. Swallows DB errors (a missing table must never
// break message handling) but says why, loudly.
export async function enqueueCrmSync(kind: "wa" | "chat", payload: WaActivityInput | ChatActivityInput, error?: string): Promise<void> {
  if (!await lsqConfigured()) return;
  try {
    const { error: dbErr } = await db().from("wa_crm_sync").insert({
      kind, payload, last_error: error?.slice(0, 500) ?? null,
      next_attempt_at: new Date(Date.now() + 60_000).toISOString(),
    });
    if (dbErr) throw dbErr;
  } catch (err) {
    console.error(`[leadsquared] could not queue CRM sync (migration 0062 applied?): ${errorMessage(err)}`);
  }
}

// Batch enqueue (campaign sends) — one insert per 500 rows, due immediately.
export async function enqueueCrmSyncBatch(rows: { kind: "wa" | "chat"; payload: WaActivityInput | ChatActivityInput }[]): Promise<void> {
  if (!await lsqConfigured() || !rows.length) return;
  try {
    for (let i = 0; i < rows.length; i += 500) {
      const { error: dbErr } = await db().from("wa_crm_sync").insert(rows.slice(i, i + 500).map(r => ({ kind: r.kind, payload: r.payload })));
      if (dbErr) throw dbErr;
    }
  } catch (err) {
    console.error(`[leadsquared] could not batch-queue CRM sync (migration 0062 applied?): ${errorMessage(err)}`);
  }
}

// Replay due queue rows. Paced (default 100/tick ≈ well under LSQ rate limits);
// soft-claims each row (CAS on next_attempt_at, like sequences) so overlapping
// cron ticks don't double-post. Also prunes dead rows older than 14 days.
export async function drainCrmSync(limit = 100, deadlineAt?: number): Promise<{ replayed: number; deferred: number; dead: number }> {
  let replayed = 0, deferred = 0, dead = 0;
  if (!await lsqConfigured()) return { replayed, deferred, dead };
  if (await lsqPaused()) return { replayed, deferred, dead };   // rows stay queued
  try {
    // ownRows: the cron's company pass is unconfined; without it this took every
    // business's queued work as the company's (store.ts getDueScheduledCampaigns).
    const { data, error } = await ownRows(db().from("wa_crm_sync")
      .select("*")).eq("status", "pending").lte("next_attempt_at", new Date().toISOString())
      .order("next_attempt_at").limit(limit);
    if (error) throw error;

    for (const row of (data ?? []) as { id: string; kind: string; payload: unknown; attempts: number; next_attempt_at: string }[]) {
      if (deadlineAt && Date.now() > deadlineAt) break;
      // Soft claim — only the tick that still sees the exact next_attempt_at wins.
      const lease = new Date(Date.now() + 5 * 60_000).toISOString();
      const claimed = await db().from("wa_crm_sync")
        .update({ next_attempt_at: lease })
        .eq("id", row.id).eq("status", "pending").eq("next_attempt_at", row.next_attempt_at)
        .select("id");
      if (!claimed.data?.length) continue;

      const r = row.kind === "chat"
        ? await tryChatActivity(row.payload as ChatActivityInput)
        : await tryWaActivity(row.payload as WaActivityInput);

      if (r.ok) {
        const del = await db().from("wa_crm_sync").delete().eq("id", row.id);
        // A failed delete leaves the row leased → it replays in ~5 min → a
        // duplicate timeline note. Can't do better without idempotency keys on
        // LSQ's side; log it so duplicates are explainable.
        if (del.error) console.error(`[leadsquared] CRM sync replayed but delete failed (row ${row.id} will duplicate): ${del.error.message}`);
        replayed++;
        continue;
      }
      const attempts = (row.attempts ?? 0) + 1;
      if (attempts >= CRM_SYNC_MAX_ATTEMPTS || !r.retriable) {
        await db().from("wa_crm_sync").update({ status: "dead", attempts, last_error: r.error.slice(0, 500) }).eq("id", row.id);
        console.error(`[leadsquared] CRM sync dead-lettered after ${attempts} attempt(s): ${r.error}`);
        dead++;
      } else {
        const mins = CRM_SYNC_BACKOFF_MIN[Math.min(attempts, CRM_SYNC_BACKOFF_MIN.length - 1)];
        await db().from("wa_crm_sync").update({
          attempts, last_error: r.error.slice(0, 500),
          next_attempt_at: new Date(Date.now() + mins * 60_000).toISOString(),
        }).eq("id", row.id);
        deferred++;
        if (lsqRateLimited(r.error)) break;   // the rest stay due for the next run
      }
    }

    // Housekeeping: dead rows are kept 14 days for inspection, then pruned.
    await ownRows(db().from("wa_crm_sync").delete()).eq("status", "dead")
      .lt("created_at", new Date(Date.now() - 14 * 86_400_000).toISOString());
  } catch (err) {
    console.error("[leadsquared] drainCrmSync failed:", errorMessage(err));
  }
  return { replayed, deferred, dead };
}

// ── CRM session batching (wa_crm_session, 0065) ───────────────────────────────
// Combines a lead's buffered messages into ONE LeadSquared activity once the
// session has gone quiet for SESSION_GAP_MS. Soft-claims each row (lease the
// last_message_at forward) so an overlapping cron tick — or a genuinely new
// message arriving mid-post — can't cause a double-post; on success the row is
// deleted ONLY if nothing new landed while we were posting (a second CAS on the
// lease), so a message that arrives mid-flush is never silently lost — worst
// case it re-posts the already-flushed lines alongside it on the NEXT flush
// (a rare, explainable duplicate, never silent data loss).
export async function flushCrmSessions(limit = 100, deadlineAt?: number): Promise<{ flushed: number; deferred: number; discarded: number }> {
  let flushed = 0, deferred = 0, discarded = 0, lastError = "";
  if (!await lsqConfigured()) return { flushed, deferred, discarded };
  if (await lsqPaused()) return { flushed, deferred, discarded };          // sessions keep buffering
  try {
    const cutoff = new Date(Date.now() - SESSION_GAP_MS).toISOString();
    // Only rows still owed to the CRM. A discarded row (0104) is terminal —
    // its lead was deleted — and re-reading it every tick is what kept the
    // health bar red.
    // ownRows: the cron's company pass is unconfined; without it this took every
    // business's queued work as the company's (store.ts getDueScheduledCampaigns).
    let { data, error } = await ownRows(db().from("wa_crm_session")
      .select("*")).eq("status", "pending").lte("last_message_at", cutoff).order("last_message_at").limit(limit);
    if (error && (error.code === "42703" || error.code === "PGRST204")) {
      ({ data, error } = await ownRows(db().from("wa_crm_session")   // pre-0104
        .select("*")).lte("last_message_at", cutoff).order("last_message_at").limit(limit));
    }
    if (error) throw error;

    for (const row of (data ?? []) as { id: string; lead_id: string; phone: string; lines: string[]; attempts: number; last_message_at: string }[]) {
      if (deadlineAt && Date.now() > deadlineAt) break;
      const lease = new Date(Date.now() + 5 * 60_000).toISOString();
      const claim = await db().from("wa_crm_session")
        .update({ last_message_at: lease })
        .eq("id", row.id).eq("last_message_at", row.last_message_at).select("id");
      if (!claim.data?.length) continue;   // another tick already claimed it, or a new message just extended the session

      // Each part in order. A part that fails stops the run; the lines already
      // posted are dropped from the row (below) so a retry continues from the
      // failed part and never posts one twice.
      const parts = notePartsFor(row.lines ?? []);
      let r: PushResult = { ok: true };
      let leadId = row.lead_id;
      let postedLines = 0;
      let destinationGone = false;
      for (const part of parts) {
        r = await postActivity(leadId, part.text);

        // A PERMANENT rejection is usually a dead RelatedProspectId, not a bad
        // note. lead_id is captured when the FIRST message of a session arrives
        // and reused at flush time, which can be hours later — and LeadSquared
        // merges duplicate leads (their Meta lead-form integration creates a
        // second lead for the same phone, so the same person exists twice). A
        // merge keeps one ProspectID and discards the other, and if ours was the
        // discarded one every push for that session fails forever.
        //
        // Observed 2 Sep: nine sessions held since 26 Aug, and ALL NINE stored a
        // ProspectID that no longer matched what LeadSquared returned for the
        // same phone. Re-resolve and retry ONCE. Only on the non-retriable path,
        // so the happy case still costs no extra LeadSquared call.
        //
        // A merge leaves a different LIVE id behind and the retry lands. A
        // DELETE leaves nothing at all, and that is the terminal case below.
        if (!r.ok && !r.retriable) {
          const { known, leadId: fresh } = await lookupLeadDefinitively(row.phone);
          if (fresh && fresh !== leadId) {
            console.warn(`[leadsquared] stale lead id for ${row.phone.slice(-4)} — LSQ now resolves it to a different lead; retrying`);
            const retry = await postActivity(fresh, part.text);
            if (retry.ok) {
              // Persist it so the next line of this conversation, and any other
              // session for the same lead, stops using the dead id.
              await db().from("wa_crm_session").update({ lead_id: fresh }).eq("id", row.id).then(() => {}, () => {});
              leadId = fresh;
              r = retry;
            }
          }
          // Both facts, independently, before anything is given up on: LSQ
          // rejected the LEAD REFERENCE, and a lookup that genuinely answered
          // found nobody. Either one alone is not enough — see lsqLeadMissing
          // and lookupLeadDefinitively.
          destinationGone = known && !fresh && lsqLeadMissing(r.ok ? "" : r.error);
        }
        if (!r.ok) break;
        postedLines += part.lines;
      }
      if (!r.ok && postedLines > 0) {
        const remaining = (row.lines ?? []).slice(postedLines);
        await db().from("wa_crm_session").update({ lines: remaining }).eq("id", row.id).eq("last_message_at", lease);
      }

      if (r.ok) {
        const del = await db().from("wa_crm_session").delete().eq("id", row.id).eq("last_message_at", lease);
        if (del.error) console.error(`[leadsquared] session flush posted but delete failed (row ${row.id} may duplicate): ${del.error.message}`);
        flushed++;
        continue;
      }
      // ── Terminal: the lead this session belongs to no longer exists ──────
      //
      // Holding assumes somebody can eventually fix the CRM and the backlog
      // will drain. That assumption fails completely for a DELETED lead:
      // there is no config to repair and no id to retry against, so the row
      // would sit in the live queue for ever holding the health bar red. Worse,
      // "Retry now" clears `attempts`, so every click restarted the ramp and
      // the same error came straight back — the loop this fixes.
      //
      // Marked, never deleted: the lines stay on the row for inspection (and
      // the 14-day prune below eventually clears them), so this is a terminal
      // STATE, not the data loss of 24 Aug.
      if (destinationGone) {
        const gone = await db().from("wa_crm_session").update({
          status: "discarded",
          last_error: (r.error ?? "lead no longer exists in LeadSquared").slice(0, 500),
          last_attempt_at: new Date().toISOString(),
        }).eq("id", row.id).eq("last_message_at", lease);
        if (gone.error && (gone.error.code === "42703" || gone.error.code === "PGRST204")) {
          // 0104 not applied — fall through to the ordinary hold rather than
          // leave the row leased and unreachable.
          console.error("[leadsquared] cannot discard a deleted-lead session — apply 0104_crm_session_status.sql");
        } else {
          console.warn(`[leadsquared] session for ${row.phone.slice(-4)} discarded — LeadSquared has no lead for this number and the one it was buffered against is gone`);
          discarded++;
          continue;
        }
      }

      // HOLD, never delete. Deleting on failure is what turned a deactivated
      // LeadSquared activity type into silent data loss: every push failed, the
      // cap was reached, and a day of real conversations was dropped while the
      // health check still read green. Held rows cost nothing and re-flush by
      // themselves the moment the CRM side is fixed.
      const attempts = (row.attempts ?? 0) + 1;
      // A permanent rejection means LeadSquared is refusing the request itself
      // (bad/deactivated event code), which only a human fixing the CRM config
      // can clear — so hold at the slowest tier instead of re-asking every few
      // minutes. Transient faults keep the gentle ramp.
      const tier = r.retriable ? Math.min(attempts - 1, SESSION_BACKOFF_MIN.length - 1) : SESSION_BACKOFF_MIN.length - 1;
      const backoffMin = SESSION_BACKOFF_MIN[tier];
      const nextAt = new Date(Date.now() + backoffMin * 60_000).toISOString();
      console.error(`[leadsquared] session flush held (attempt ${attempts}, retrying in ${backoffMin}m): ${r.error}`);
      // Persist the reason ON THE ROW (0074). It used to live only in the
      // per-tick health record, which any successful flush overwrote — so the
      // explanation for a permanently-stuck row vanished the moment an
      // unrelated lead pushed fine.
      const holdRow: Record<string, unknown> = {
        attempts, last_message_at: nextAt,
        last_error: (r.error ?? "unknown error").slice(0, 500),
        last_attempt_at: new Date().toISOString(),
      };
      let heldUpd = await db().from("wa_crm_session").update(holdRow).eq("id", row.id).eq("last_message_at", lease);
      if (heldUpd.error && (heldUpd.error.code === "42703" || heldUpd.error.code === "PGRST204")) {
        // 0074 not applied yet — the hold itself must still happen, or the row
        // keeps its lease timestamp and never becomes due again.
        delete holdRow.last_error; delete holdRow.last_attempt_at;
        heldUpd = await db().from("wa_crm_session").update(holdRow).eq("id", row.id).eq("last_message_at", lease);
      }
      if (heldUpd.error) console.error(`[leadsquared] could not record the hold for row ${row.id}: ${heldUpd.error.message}`);
      lastError = r.error ?? "unknown error";
      deferred++;
      // Every further note this minute would hit the same limit (and keep it
      // going). The rest stay due and go on the next run.
      if (lsqRateLimited(r.error ?? "")) break;
    }

    // Housekeeping, as wa_crm_sync does for its dead rows: a discarded session
    // is kept for a fortnight so the decision can be inspected, then pruned.
    await ownRows(db().from("wa_crm_session").delete()).eq("status", "discarded")
      .lt("last_attempt_at", new Date(Date.now() - 14 * 86_400_000).toISOString())
      .then(() => {}, () => {});
  } catch (err) {
    lastError = errorMessage(err);
    console.error("[leadsquared] flushCrmSessions failed:", lastError);
  }
  await recordSessionFlushHealth(flushed, deferred, lastError);
  return { flushed, deferred, discarded };
}

// Write-path health. lsqHealthCheck only proves we can READ from LeadSquared,
// which is why it stayed green through a total write outage. Persist the last
// flush result so the health sweep and the setup page can see that pushes are
// failing and why. Best-effort: a settings write must never break the flush.
async function recordSessionFlushHealth(flushed: number, deferred: number, lastError: string): Promise<void> {
  if (!flushed && !deferred) return;   // nothing due this tick — leave the last verdict alone
  const now = new Date().toISOString();
  try {
    // Carry the previous lastOkAt forward. `at` moves on every attempt, so it
    // answers "when did we last try", not "when did a push last SUCCEED" — and
    // during the July outage the difference between those two was the whole
    // story. Only a flush that actually delivered something advances lastOkAt.
    const prev = await db().from("wa_settings").select("value").eq("key", "crm_session_flush_health").maybeSingle();
    const carried = ((prev.data?.value ?? {}) as { lastOkAt?: string }).lastOkAt ?? null;
    await db().from("wa_settings").upsert({
      key: "crm_session_flush_health",
      value: {
        at: now, flushed, deferred,
        lastError: lastError.slice(0, 400),
        lastOkAt: flushed > 0 ? now : carried,
      },
      updated_at: now,
    }, { onConflict: "tenant_id,key" });
  } catch { /* diagnostic only */ }
}

export interface CrmPushHealth {
  configured: boolean;
  state: "ok" | "syncing" | "failing" | "off";
  pending: number;     // queued, will retry on its own
  dead: number;        // permanently failed — needs a person
  held: number;        // conversations buffered with a failed attempt behind them
  lastOkAt: string | null;
  lastError: string;
  detail: string;      // one sentence for a human
}

// Whether chat data is actually reaching LeadSquared right now.
//
// DB reads ONLY — no network. lsqHealthCheck() probes LeadSquared over HTTP with
// a 6s timeout, which is fine for a settings page but far too heavy for a bar
// that polls while someone works the inbox. It also answers the wrong question:
// it proves we can READ from LeadSquared, and it stayed green through a total
// WRITE outage. What matters here is whether pushes are landing, which is
// exactly what these counters record.
export async function crmPushHealth(): Promise<CrmPushHealth> {
  if (!await lsqConfigured()) {
    return { configured: false, state: "off", pending: 0, dead: 0, held: 0, lastOkAt: null, lastError: "",
             detail: "LeadSquared isn't configured, so nothing is being pushed." };
  }
  const [queue, session] = await Promise.all([crmSyncStats(), crmSessionStats()]);
  const { pending, dead, deadReason } = queue;
  const { held, lastError } = session;
  const lastOkAt = await lastSuccessfulPushAt();

  // A held conversation WITH an error behind it means LeadSquared is rejecting
  // writes; dead rows mean pushes were abandoned. Either is a real failure a
  // person has to act on, so they outrank a mere backlog.
  // A row still held after an hour has already been through the gentle backoff
  // ramp (5/15/60m), so it is not "retrying automatically" in any useful sense —
  // it is stuck. Treating it as a mere backlog is how a dead write path reported
  // "syncing" while nothing moved for a week.
  const STUCK_MS = 60 * 60_000;
  const stuck = !!session.heldSince && Date.now() - new Date(session.heldSince).getTime() > STUCK_MS;
  // A rate limit clears itself minutes later (lsqRateLimited): amber, not red,
  // unless a row has been stuck behind it for over an hour.
  const realError = lastError && !lsqRateLimited(lastError) ? lastError : "";
  if ((held > 0 && (realError || stuck)) || dead > 0) {
    // In plain words (4 Dec): the raw LeadSquared reply stays in the logs.
    const why = (lastError ? plainError(lastError) : "")
      || (dead > 0 ? `${dead} update${dead === 1 ? "" : "s"} gave up after repeated failures.${deadReason ? ` ${plainError(deadReason)}` : ""}` : "")
      || `${held} conversation${held === 1 ? "" : "s"} waiting since ${session.heldSince?.slice(0, 10)} with no reason recorded. Contact support.`;
    return { configured: true, state: "failing", pending, dead, held, lastOkAt, lastError: plainError(lastError),
             detail: `Not reaching LeadSquared. ${why}` };
  }
  if (pending > 0 || held > 0) {
    const n = pending + held;
    return { configured: true, state: "syncing", pending, dead, held, lastOkAt, lastError,
             detail: `${n} update${n === 1 ? "" : "s"} waiting to sync — retrying automatically.` };
  }
  return { configured: true, state: "ok", pending, dead, held, lastOkAt, lastError,
           detail: "Every chat has been pushed to LeadSquared." };
}

// Pull every held conversation back to "due now" so the next cron tick retries
// the whole backlog at once.
//
// Needed because of how the hold works. A PERMANENT rejection — LeadSquared
// refusing the request itself, e.g. a deactivated activity event code — parks a
// row at the slowest backoff tier, 24 hours out. That is right while the CRM is
// still broken and exactly wrong the moment someone fixes it: the operator has
// just repaired the config and wants their backlog now, not trickling back over
// the next day. Nothing else in the system can shorten that wait.
//
// Sets last_message_at older than the quiet window (that column doubles as the
// backoff deadline) and clears attempts, so a row that fails again gets the
// gentle ramp from the start rather than staying pinned at 24h.
/**
 * Give pushes that gave up another go: dead rows back to pending, due now,
 * with a fresh attempt budget.
 *
 * Dead rows never retry on their own; they are what a person acts on once the
 * cause is fixed on the LeadSquared side. Without this the only way out was to
 * wait 14 days for the pruning, with the status bar red the whole time and the
 * lead still missing from the CRM.
 */
export async function retryDeadCrmSync(): Promise<{ requeued: number }> {
  try {
    const { data, error } = await db().from("wa_crm_sync")
      .update({ status: "pending", attempts: 0, next_attempt_at: new Date().toISOString() })
      .eq("status", "dead")
      .select("id");
    if (error) throw error;
    const requeued = (data ?? []).length;
    console.warn(JSON.stringify({ tag: "crm_dead_requeued", requeued }));
    return { requeued };
  } catch (err) {
    console.error("[leadsquared] retryDeadCrmSync failed:", errorMessage(err));
    return { requeued: 0 };
  }
}

export async function retryHeldCrmSessions(): Promise<{ released: number }> {
  try {
    const dueNow = new Date(Date.now() - SESSION_GAP_MS - 60_000).toISOString();
    // Pending only. A discarded row (0104) has no lead left to post to, so
    // releasing it would resurrect a terminal row, spend a LeadSquared call
    // rediscarding it, and do that again on every click.
    const scoped = await db().from("wa_crm_session")
      .update({ attempts: 0, last_message_at: dueNow })
      .eq("status", "pending")
      .gt("attempts", 0)          // only rows that have actually failed
      .select("id");
    let data = scoped.data, error = scoped.error;
    if (error && (error.code === "42703" || error.code === "PGRST204")) {
      ({ data, error } = await db().from("wa_crm_session")   // pre-0104
        .update({ attempts: 0, last_message_at: dueNow })
        .gt("attempts", 0)
        .select("id"));
    }
    if (error) throw error;
    const released = (data ?? []).length;
    console.warn(JSON.stringify({ tag: "crm_sessions_released", released }));
    return { released };
  } catch (err) {
    console.error("[leadsquared] retryHeldCrmSessions failed:", errorMessage(err));
    return { released: 0 };
  }
}

// ── Per-conversation push status ──────────────────────────────────────────────
// The bar at the top of Live Chat answers "is LeadSquared working?". It cannot
// answer "did THIS chat get through?", which is the question an agent actually
// has while looking at one conversation — and that gap is why the July outage
// ran a full day: an aggregate backlog reads as busy, whereas "this customer's
// last four messages never reached their timeline" reads as broken.
//
// One query for the whole inbox rather than one per chat: the buffer is small
// (one row per in-flight conversation, deleted on a successful post) and the
// list needs every row anyway.
export interface CrmChatStatuses {
  configured: boolean;
  /** Keyed by crmChatKey() — see crmkey.ts for why it is the last 10 digits. */
  statuses: Record<string, ChatCrmStatus>;
  /** Why held chats are failing. Recorded per flush, not per row, so it is shared. */
  lastError: string;
}

export async function crmChatStatuses(): Promise<CrmChatStatuses> {
  if (!await lsqConfigured()) return { configured: false, statuses: {}, lastError: "" };
  const statuses: Record<string, ChatCrmStatus> = {};

  // `lines` is deliberately not selected: it is jsonb of a whole session's
  // messages per row and nothing here reads its contents, only whether the row
  // exists and whether it has failed.
  const sessions = await pageAll<{ phone: string; attempts: number; last_message_at: string }>(
    () => db().from("wa_crm_session").select("phone, attempts, last_message_at").order("phone"),
    { cap: 20_000, label: "crm_chat_statuses" },
  );
  for (const s of sessions) {
    const key = crmChatKey(s.phone);
    if (!key) continue;
    const attempts = s.attempts ?? 0;
    // last_message_at doubles as the backoff deadline once a row has failed, so
    // "due at" is the same expression either way: the flush picks up rows whose
    // last_message_at is older than the quiet gap.
    const due = new Date(s.last_message_at).getTime() + SESSION_GAP_MS;
    statuses[key] = {
      state: attempts > 0 ? "held" : "queued",
      attempts,
      dueAt: Number.isFinite(due) ? new Date(due).toISOString() : null,
    };
  }

  // Dead queue rows outrank a buffered one: those pushes were abandoned, so the
  // chat is missing data that no amount of waiting will deliver.
  const dead = await pageAll<{ payload: unknown }>(
    () => db().from("wa_crm_sync").select("payload").eq("status", "dead").order("id"),
    { cap: 5_000, label: "crm_chat_statuses_dead" },
  );
  for (const row of dead) {
    const p = (row.payload ?? {}) as { phone?: string; handle?: string };
    const key = crmChatKey(p.phone) || crmChatKey(p.handle ? `handle:${p.handle}` : "");
    if (!key) continue;
    statuses[key] = { state: "dead", attempts: 0, dueAt: null };
  }

  const { lastError } = await crmSessionStats();
  return { configured: true, statuses, lastError };
}

async function lastSuccessfulPushAt(): Promise<string | null> {
  try {
    const { data } = await db().from("wa_settings").select("value").eq("key", "crm_session_flush_health").maybeSingle();
    return ((data?.value ?? {}) as { lastOkAt?: string }).lastOkAt ?? null;
  } catch { return null; }
}

// How many buffered sessions are stuck, and why — for the health sweep / setup page.
export async function crmSessionStats(): Promise<{ held: number; lastError: string; heldSince: string | null }> {
  let held = 0;
  // Per-row reason (0074) — the DURABLE copy. Read in its own try so a missing
  // column, or anything else going wrong here, degrades to the settings row
  // below instead of losing the error entirely.
  let rowError = "", heldSince: string | null = null;
  try {
    // `status` excludes rows discarded because their lead was deleted (0104).
    // Those are terminal and need nobody, so counting them here is what kept
    // the bar red with an error that could never clear.
    const scoped = await db().from("wa_crm_session")
      .select("last_error, created_at").eq("status", "pending").gt("attempts", 0)
      .order("created_at", { ascending: true }).limit(1);
    let data = scoped.data;
    if (scoped.error && (scoped.error.code === "42703" || scoped.error.code === "PGRST204")) {
      ({ data } = await db().from("wa_crm_session")   // pre-0104
        .select("last_error, created_at").gt("attempts", 0)
        .order("created_at", { ascending: true }).limit(1));
    }
    const oldest = (data ?? [])[0] as { last_error?: string | null; created_at?: string } | undefined;
    rowError = oldest?.last_error ?? "";
    heldSince = oldest?.created_at ?? null;
  } catch { /* pre-0074, or an unavailable table — fall through */ }

  // Count, plus the per-tick error as a FALLBACK only. That settings row is
  // rewritten by every flush tick that had work, so one successful push for a
  // fresh lead blanks it — which is how nine permanently-unsent conversations
  // read as healthy. The row copy above outranks it.
  let tickError = "";
  try {
    const [pendingHeld, { data }] = await Promise.all([
      db().from("wa_crm_session").select("id", { count: "exact", head: true }).eq("status", "pending").gt("attempts", 0),
      db().from("wa_settings").select("value").eq("key", "crm_session_flush_health").maybeSingle(),
    ]);
    held = pendingHeld.error && (pendingHeld.error.code === "42703" || pendingHeld.error.code === "PGRST204")
      ? ((await db().from("wa_crm_session").select("id", { count: "exact", head: true }).gt("attempts", 0)).count ?? 0)   // pre-0104
      : (pendingHeld.count ?? 0);
    tickError = ((data?.value ?? {}) as { lastError?: string }).lastError ?? "";
  } catch { return { held, lastError: rowError, heldSince }; }

  return { held, lastError: rowError || tickError, heldSince };
}

// Queue health for the setup/health surfaces: how much is waiting / dead.
export async function crmSyncStats(): Promise<{ pending: number; dead: number; deadReason?: string; broken?: string }> {
  try {
    const [p, d, last] = await Promise.all([
      // ownRows: this business's backlog, not every business's.
      ownRows(db().from("wa_crm_sync").select("id", { count: "exact", head: true })).eq("status", "pending"),
      ownRows(db().from("wa_crm_sync").select("id", { count: "exact", head: true })).eq("status", "dead"),
      // The newest give-up's reason, so the status bar says WHY, not just how many.
      ownRows(db().from("wa_crm_sync").select("last_error")).eq("status", "dead").order("created_at", { ascending: false }).limit(1),
    ]);
    const deadReason = ((last.data ?? []) as { last_error: string | null }[])[0]?.last_error ?? undefined;
    return { pending: p.count ?? 0, dead: d.count ?? 0, ...(deadReason ? { deadReason } : {}) };
  } catch (err) { return { pending: 0, dead: 0, broken: errorMessage(err) }; }
}

// Live connectivity probe — validates the credentials + region host actually
// WORK (not just that the env vars are present), so a wrong key / wrong region
// host / expired token shows up on the setup page instead of failing silently.
// The activity CODE can't be checked without a write, but push failures are
// logged (see pushWaActivity / pushChatActivity).
export async function lsqHealthCheck(): Promise<{ ok: boolean; detail: string }> {
  if (!await lsqConfigured()) return { ok: false, detail: "Not configured — set LSQ_ACCESS_KEY, LSQ_SECRET_KEY, LSQ_API_HOST and LSQ_ACTIVITY_CODE." };
  try {
    const { accessKey, secretKey, host } = await cfg();
    // Harmless authenticated read: a dummy number returns 200 (+ []) when the keys
    // and host are valid, 401/403 when they're not.
    const res = await lsqFetch(`${host}/v2/LeadManagement.svc/RetrieveLeadByPhoneNumber?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}&phone=${encodeURIComponent("+910000000000")}`, { signal: AbortSignal.timeout(6000) });
    if (res.ok) {
      // Reading is not the same as writing. LeadSquared happily serves lead
      // lookups while rejecting every activity Create (e.g. the custom activity
      // type was deactivated, so the event code no longer resolves) — this probe
      // reported "Connected" for a full day while nothing reached the timeline.
      // Held rows alone are the failure signal. Requiring a non-empty error too
      // made this check flap: the error string came from the last flush tick, so
      // it was blank whenever the most recent tick happened to succeed, and the
      // panel then showed OK with nine conversations still unsent.
      const { held, lastError, heldSince } = await crmSessionStats();
      if (held > 0) {
        const since = heldSince ? ` since ${heldSince.slice(0, 10)}` : "";
        const why = lastError
          ? ` LeadSquared says: ${lastError}`
          : " No error recorded yet — apply migration 0074_crm_session_last_error.sql to capture the reason, or check the cron logs.";
        return { ok: false, detail: `Connected for reads, but timeline pushes are FAILING — ${held} conversation(s) buffered and unsent${since}.${why}` };
      }
      return { ok: true, detail: "Connected — timeline sync active." };
    }
    const body = (await res.text().catch(() => "")).slice(0, 160);
    return { ok: false, detail: `LeadSquared rejected the request (HTTP ${res.status}) — check the access/secret keys and the region host (LSQ_API_HOST). ${body}`.trim() };
  } catch (err) {
    return { ok: false, detail: `Couldn't reach LeadSquared — verify LSQ_API_HOST region. ${errorMessage(err)}` };
  }
}
