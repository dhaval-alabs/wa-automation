// Asking Mindbird's customers how it is going, and turning the happy ones into
// public reviews.
//
// Nothing in the portal asked a business for a rating or a review, so the only
// reviews Mindbird could get were the ones somebody went out of their way to
// write. This asks the people who decide (a workspace's admins), only once the
// workspace has had real value from Mindbird, and then:
//
//   9–10  (promoters)  → a link to leave a public review, and "may we quote you?"
//   7–8   (passives)   → "what would make it a 10?"
//   0–6   (detractors) → "what went wrong?", which reaches the owner portal so a
//                        person can follow up. Unhappy customers are never sent
//                        to a public review site.
//
// Identity (business and person) always comes from the signed-in session,
// never from the request body.

import { serviceDb } from "./supabase";

export const FEEDBACK_TABLE = "wa_feedback";

/** A workspace must be this old, and have answered this many messages, before anyone is asked. */
export const MIN_WORKSPACE_DAYS = 7;
export const MIN_REPLIES = 40;
/** After an answer, don't ask the same person again for this long. */
export const ASK_AGAIN_AFTER_ANSWER_DAYS = 90;
/** After "not now", wait this long. */
export const ASK_AGAIN_AFTER_DISMISS_DAYS = 30;
export const MAX_TEXT = 1000;

export type Bucket = "promoter" | "passive" | "detractor";

export function bucketOf(score: number): Bucket {
  return score >= 9 ? "promoter" : score >= 7 ? "passive" : "detractor";
}

/** Net Promoter Score: % promoters minus % detractors, -100…100. Null with no answers. */
export function npsOf(scores: number[]): number | null {
  if (!scores.length) return null;
  const p = scores.filter(s => s >= 9).length, d = scores.filter(s => s <= 6).length;
  return Math.round(((p - d) / scores.length) * 100);
}

export interface AskInput {
  role: string;
  isOwner: boolean;
  impersonating: boolean;
  workspaceCreatedAt: string | null;
  replies: number;
  /** This person's latest answer or dismissal, if any. */
  last: { at: string; answered: boolean } | null;
  now?: number;
}

/**
 * Whether to ask this person now. Pure, so the rules are testable without a
 * database. Fails closed: anything unknown means "don't ask".
 */
export function shouldAsk(a: AskInput): boolean {
  const now = a.now ?? Date.now();
  const DAY = 86_400_000;
  if (a.role !== "admin" || a.isOwner || a.impersonating) return false;
  const born = a.workspaceCreatedAt ? Date.parse(a.workspaceCreatedAt) : NaN;
  if (!Number.isFinite(born) || now - born < MIN_WORKSPACE_DAYS * DAY) return false;
  if (!(a.replies >= MIN_REPLIES)) return false;
  if (a.last) {
    const at = Date.parse(a.last.at);
    if (!Number.isFinite(at)) return false;
    const wait = (a.last.answered ? ASK_AGAIN_AFTER_ANSWER_DAYS : ASK_AGAIN_AFTER_DISMISS_DAYS) * DAY;
    if (now - at < wait) return false;
  }
  return true;
}

/** Cleans free text: trimmed, bounded, control characters out. */
export function cleanText(v: unknown): string {
  return String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, MAX_TEXT);
}

/** A score from a request: an integer 0–10, or null for anything else. */
export function parseScore(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 0 && n <= 10 ? n : null;
}

/** The public review page promoters are sent to. Unset = only the quote is asked for. */
export function reviewUrl(): string | null {
  const u = (process.env.MINDBIRD_REVIEW_URL ?? "").trim();
  try { return u && new URL(u).protocol === "https:" ? u : null; } catch { return null; }
}

// ── Storage ──────────────────────────────────────────────────────────────────

export interface FeedbackRow {
  id: string;
  tenant_id: string;
  email: string;
  score: number | null;          // null = "not now"
  comment: string;
  quote: string;
  quote_ok: boolean;
  review_clicked_at: string | null;
  created_at: string;
}

const COLS = "id, tenant_id, email, score, comment, quote, quote_ok, review_clicked_at, created_at";

/** This person's most recent row in this workspace, or null. Throws if the table can't be read. */
export async function latestFor(tenantId: string, email: string): Promise<FeedbackRow | null> {
  const { data, error } = await serviceDb().from(FEEDBACK_TABLE).select(COLS)
    .eq("tenant_id", tenantId).eq("email", email.toLowerCase())
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as FeedbackRow | null) ?? null;
}

/** How many replies (AI or team) this workspace has sent. Null if it can't be counted. */
export async function repliesSent(tenantId: string): Promise<number | null> {
  const { count, error } = await serviceDb().from("wa_conv_messages")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId).eq("role", "assistant");
  return error ? null : count ?? 0;
}

export async function workspaceCreatedAt(tenantId: string): Promise<string | null> {
  const { data, error } = await serviceDb().from("tenants").select("created_at").eq("id", tenantId).maybeSingle();
  return error ? null : ((data?.created_at as string | undefined) ?? null);
}

export async function insertFeedback(row: { tenantId: string; email: string; score: number | null; comment?: string }): Promise<string> {
  const { data, error } = await serviceDb().from(FEEDBACK_TABLE).insert({
    tenant_id: row.tenantId, email: row.email.toLowerCase(), score: row.score, comment: cleanText(row.comment),
  }).select("id").single();
  if (error) throw new Error(error.message);
  return (data as { id: string }).id;
}

/**
 * Adds a quote or a review click to the person's own latest ANSWER. Matched on
 * tenant + email from the session as well as the id, so nobody can write to
 * another person's row by guessing an id.
 */
export async function updateOwnLatest(tenantId: string, email: string, patch: { quote?: string; quote_ok?: boolean; review_clicked_at?: string }): Promise<boolean> {
  const last = await latestFor(tenantId, email);
  if (!last || last.score === null) return false;
  const { error } = await serviceDb().from(FEEDBACK_TABLE).update(patch)
    .eq("id", last.id).eq("tenant_id", tenantId).eq("email", email.toLowerCase());
  if (error) throw new Error(error.message);
  return true;
}

// ── The owner's view ─────────────────────────────────────────────────────────

export interface FeedbackReport {
  available: boolean;
  problem: string | null;
  nps: number | null;
  answered: number;
  promoters: number;
  passives: number;
  detractors: number;
  reviewClicks: number;
  rows: (FeedbackRow & { business: string; bucket: Bucket })[];
}

const PAGE = 1000;

/** Every answer across every business. Owner-only: only an owner-gated route may call it. */
export async function feedbackReport(names: Map<string, string>): Promise<FeedbackReport> {
  const all: FeedbackRow[] = [];
  for (let from = 0; ; from += PAGE) {
    // Paged: PostgREST returns at most 1,000 rows per request.
    const { data, error } = await serviceDb().from(FEEDBACK_TABLE).select(COLS)
      .not("score", "is", null).order("created_at", { ascending: false }).range(from, from + PAGE - 1);
    if (error) return { available: false, problem: `Couldn't read feedback (${FEEDBACK_TABLE}): apply migration 0118.`, nps: null, answered: 0, promoters: 0, passives: 0, detractors: 0, reviewClicks: 0, rows: [] };
    const rows = (data ?? []) as FeedbackRow[];
    all.push(...rows);
    if (rows.length < PAGE) break;
  }
  const scores = all.map(r => r.score as number);
  return {
    available: true, problem: null,
    nps: npsOf(scores),
    answered: all.length,
    promoters: scores.filter(s => s >= 9).length,
    passives: scores.filter(s => s >= 7 && s <= 8).length,
    detractors: scores.filter(s => s <= 6).length,
    reviewClicks: all.filter(r => r.review_clicked_at).length,
    rows: all.map(r => ({ ...r, business: names.get(r.tenant_id) ?? "Unknown business", bucket: bucketOf(r.score as number) })),
  };
}
