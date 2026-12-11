// "Personal chat" template button — the rules, with no database in sight.
//
// A lead taps a button on a template and WhatsApp opens on the personal line of
// the team member who owns them, with a message already typed. Asked for on
// 11 Dec 2026 as "connect to counsellor": the company's counsellors each answer
// from their own WhatsApp (a coexistence line), and a lead who wants to talk
// should reach the person who owns them, not a shared campaign number.
//
// Who owns a lead is LeadSquared's answer (by person, OwnerIdEmailAddress). The
// portal knows lines, not people, so an admin links each personal line to its
// LeadSquared user once (Settings → Numbers). The tap is then resolved by
// choosePersonalLine below; personalchattap.ts does the reading and writing.
//
// Never an API number: only a team member's own WhatsApp line can be linked
// (isPersonalLine), so a tap can only ever open one of those.
import type { Team } from "./teams";
import { firstName } from "./leadtokens";

// ── The button's stored target ───────────────────────────────────────────────
// The template's URL button points at {SITE}/r/{{1}} like any tracked link, and
// wa_template_meta keeps what it really means. For this button that is not a
// web address but the message to type, behind a prefix no web link can have.

const PREFIX = "personal-chat:";

export function personalTarget(prefill: string): string {
  return PREFIX + encodeURIComponent((prefill ?? "").trim());
}

export function isPersonalTarget(t: string | null | undefined): t is string {
  return typeof t === "string" && t.startsWith(PREFIX);
}

export function prefillOf(t: string | null | undefined): string {
  if (!isPersonalTarget(t)) return "";
  try { return decodeURIComponent(t.slice(PREFIX.length)); } catch { return ""; }
}

/** How a tapped button's target is shown to people: a Personal chat button by name, a web link as itself. */
export function shownTarget(t: string | null | undefined): string | null {
  if (t == null) return null;
  return isPersonalTarget(t) ? "Personal chat" : t;
}

/** The longest message a button may type for the lead. */
export const PREFILL_MAX = 500;

// ── Which numbers can be personal lines ──────────────────────────────────────

/**
 * A team member's own WhatsApp: a coexistence line in "Personal line" mode
 * that is switched on and not on the API team. Everything else (campaign
 * numbers, the automatic numbers, anything on the API) is refused, which is
 * what keeps a tap from ever opening an API number.
 */
export function isPersonalLine(c: { kind?: string | null; active?: boolean | null; coex?: boolean | null; mode?: string | null; team?: string | null }): boolean {
  return (c.kind ?? "whatsapp") === "whatsapp" && c.active === true && c.coex === true && c.mode === "manual" && c.team !== "api";
}

/**
 * `source: "leadsquared"` marks a number taken from the person's LeadSquared
 * profile because WhatsApp couldn't say the line's own (a line that has
 * dropped off the account). Absent means WhatsApp reported it.
 */
export interface LinkedLine { email: string; number: string; source?: "leadsquared" }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The saved setting, keeping only well-formed rows: { channelId: { email, number } }. */
export function parseLines(raw: unknown): Record<string, LinkedLine> {
  const out: Record<string, LinkedLine> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!id || !v || typeof v !== "object") continue;
    const email = String((v as Record<string, unknown>).email ?? "").trim().toLowerCase();
    const number = String((v as Record<string, unknown>).number ?? "").replace(/\D/g, "");
    if (!EMAIL.test(email) || number.length < 10 || number.length > 15) continue;
    out[id] = (v as Record<string, unknown>).source === "leadsquared" ? { email, number, source: "leadsquared" } : { email, number };
  }
  return out;
}

// ── Suggesting who a line belongs to ─────────────────────────────────────────

export interface LsqUserLite { id: string; email: string; firstName: string; lastName: string; active: boolean }

const normName = (s: string | null | undefined) =>
  String(s ?? "").toLowerCase().replace(/\b(new|\d+)\b/g, " ").replace(/[^\p{L}\s]/gu, " ").replace(/\s+/g, " ").trim();

/**
 * The LeadSquared user a line's name points at, or null when it is not exactly
 * one active person. Lines are named after people ("Pooja Rawat 2", "Devaki
 * New"), so first name plus the start of the last name is enough — and a
 * guess that fits two people is no guess at all. Only a suggestion: the admin
 * confirms it before anything is saved.
 */
export function suggestEmail(lineName: string, users: LsqUserLite[]): string | null {
  const [f, l] = normName(lineName).split(" ");
  if (!f) return null;
  const hits = users.filter(u => {
    if (!u.active) return false;
    const first = normName(u.firstName).split(" ");
    if (first[0] !== f) return false;
    return !l || normName(u.lastName).startsWith(l) || (first[1] ?? "").startsWith(l);
  });
  return hits.length === 1 ? hits[0].email.toLowerCase() : null;
}

// ── Who a tap goes to ────────────────────────────────────────────────────────

export interface PersonalLine {
  channelId: string;
  name: string;
  email: string;          // the LeadSquared user this line belongs to
  number: string;         // digits, as WhatsApp dials it
  team: Team | null;
}

/**
 * owner    — the lead's LeadSquared owner, on their line
 * chat     — the member whose line the lead already chats on
 * stored   — the member we gave this lead before
 * assigned — nobody owned the lead; the next sales member, by turn
 * covering — the owner has no linked line; a sales member answers, the owner stays
 */
export type PickWhy = "owner" | "chat" | "stored" | "assigned" | "covering";

export interface PersonalPick {
  line: PersonalLine;
  why: PickWhy;
  setOwner: boolean;      // make this member the lead's owner in LeadSquared
}

const lc = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

// Stable per lead, so a covering pick does not move on every tap.
function spread(phone: string, n: number): number {
  const key = (phone || "").replace(/\D/g, "").slice(-10);
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return n ? h % n : 0;
}

export function choosePersonalLine(p: {
  lines: PersonalLine[];
  chatChannelId: string | null;
  owner: { reached: boolean; email: string | null };   // reached = LeadSquared answered
  storedEmail: string | null;
  activeEmails: Set<string> | null;                     // null = the user list could not be read
  turn: number;
  phone: string;
}): PersonalPick | null {
  const active = p.activeEmails ? new Set([...p.activeEmails].map(lc)) : null;
  // Unknown counts as active: when we cannot tell, nobody's lead is taken.
  const isActive = (email: string) => !active || active.has(email);
  const ofEmail = (email: string) => p.lines.filter(l => lc(l.email) === email);
  const onChat = p.chatChannelId ? p.lines.find(l => l.channelId === p.chatChannelId) ?? null : null;

  // One place per person, sales only — the ops team never takes a new lead by
  // turn — and only people LeadSquared still lists as active.
  const pool = (() => {
    const seen = new Set<string>();
    return p.lines.filter(l => {
      const e = lc(l.email);
      if (l.team !== "sales" || seen.has(e) || !isActive(e)) return false;
      seen.add(e);
      return true;
    });
  })();

  const owner = p.owner.reached ? lc(p.owner.email) : "";
  if (owner) {
    const mine = ofEmail(owner);
    if (mine.length) return { line: mine.find(l => l.channelId === p.chatChannelId) ?? mine[0], why: "owner", setOwner: false };
    // A real owner without a linked line still owns the lead. Someone answers,
    // but nobody takes it from them.
    if (isActive(owner)) {
      if (onChat) return { line: onChat, why: "chat", setOwner: false };
      return pool.length ? { line: pool[spread(p.phone, pool.length)], why: "covering", setOwner: false } : null;
    }
  }

  // Nobody we can honour owns the lead. Owner changes only when LeadSquared
  // actually told us so — never on a guess made while it was unreachable.
  const setOwner = p.owner.reached;
  if (onChat) return { line: onChat, why: "chat", setOwner };
  const stored = lc(p.storedEmail);
  if (stored && isActive(stored)) {
    const s = ofEmail(stored);
    if (s.length) return { line: s[0], why: "stored", setOwner };
  }
  if (!pool.length) return null;
  const n = pool.length;
  return { line: pool[((Math.trunc(p.turn) % n) + n) % n], why: "assigned", setOwner };
}

// ── The link a tap opens ─────────────────────────────────────────────────────

/** wa.me on the member's number with the message typed, or null for a bad number. */
export function chatLink(number: string, prefill: string, leadName: string | null | undefined): string | null {
  const digits = (number ?? "").replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) return null;
  const text = (prefill ?? "")
    .replace(/\{name\}/gi, firstName(leadName))
    .replace(/[ \t]+/g, " ")
    .replace(/ ([,.!?;:])/g, "$1")
    .trim()
    .slice(0, PREFILL_MAX);
  return text ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}` : `https://wa.me/${digits}`;
}
