// The record of what the platform emailed, and what became of it.
//
// Two halves that arrive at different times and must not be confused:
//
//   recordSend()    — we asked the provider to send. Synchronous, ours.
//   applyEmailEvent() — the provider tells us what the receiving server did.
//                       Later, by webhook, or never.
//
// Everything here is best-effort and never throws. A mail log that can break a
// signup is worse than no mail log: the whole point is to explain a failure
// after the fact, not to become one.

import { serviceDb } from "./supabase";

export type EmailKind = "login_code" | "verify" | "password_reset" | "onboarding" | "alert" | "campaign" | "other";

/** The provider event names we act on. Anything else is recorded and ignored. */
export const EMAIL_EVENTS = [
  "email.delivered", "email.opened", "email.bounced", "email.complained",
] as const;
export type EmailEvent = (typeof EMAIL_EVENTS)[number];

export interface EmailRow {
  id: string;
  providerId: string | null;
  to: string;
  subject: string;
  kind: EmailKind;
  tenantId: string | null;
  transport: string;
  sentAt: string;
  error: string | null;
  deliveredAt: string | null;
  openedAt: string | null;
  bouncedAt: string | null;
  complainedAt: string | null;
  lastEvent: string | null;
}

/**
 * What to show as this message's state, in one word.
 *
 * Deliberately ordered worst-first. A message that was delivered and then
 * bounced (a mailbox that accepted and then rejected) is a bounce, not a
 * delivery — reporting the happier of the two is how a broken address stays
 * invisible.
 */
export type EmailStatus = "failed" | "bounced" | "complained" | "opened" | "delivered" | "sent";

export function emailStatus(r: Pick<EmailRow, "error" | "bouncedAt" | "complainedAt" | "openedAt" | "deliveredAt">): EmailStatus {
  if (r.error) return "failed";
  if (r.bouncedAt) return "bounced";
  if (r.complainedAt) return "complained";
  if (r.openedAt) return "opened";
  if (r.deliveredAt) return "delivered";
  return "sent";
}

function mapRow(r: Record<string, unknown>): EmailRow {
  return {
    id: r.id as string,
    providerId: (r.provider_id as string | null) ?? null,
    to: (r.to_email as string) ?? "",
    subject: (r.subject as string) ?? "",
    kind: ((r.kind as EmailKind) ?? "other"),
    tenantId: (r.tenant_id as string | null) ?? null,
    transport: (r.transport as string) ?? "resend",
    sentAt: (r.sent_at as string) ?? "",
    error: (r.error as string | null) ?? null,
    deliveredAt: (r.delivered_at as string | null) ?? null,
    openedAt: (r.opened_at as string | null) ?? null,
    bouncedAt: (r.bounced_at as string | null) ?? null,
    complainedAt: (r.complained_at as string | null) ?? null,
    lastEvent: (r.last_event as string | null) ?? null,
  };
}

export interface RecordSendInput {
  providerId?: string | null;
  to: string;
  subject: string;
  kind?: EmailKind;
  tenantId?: string | null;
  transport?: string;
  error?: string | null;
}

/**
 * Record that we asked the provider to send something.
 *
 * A FAILED send is recorded too, with its error and no provider id. That is
 * the row somebody actually needs: "we tried, here is why it did not go" is
 * the answer to the support question, and a log that only holds successes
 * cannot give it.
 */
export async function recordSend(p: RecordSendInput): Promise<void> {
  try {
    await serviceDb().from("wa_email_log").insert({
      provider_id: p.providerId ?? null,
      to_email: (p.to ?? "").trim().slice(0, 320),
      subject: (p.subject ?? "").slice(0, 500),
      kind: p.kind ?? "other",
      tenant_id: p.tenantId ?? null,
      transport: p.transport ?? "resend",
      error: p.error ?? null,
    });
  } catch (e) {
    // Never throws. A logging failure must not fail the thing being logged.
    console.error(JSON.stringify({ tag: "email_log_write_failed", error: String(e) }));
  }
}

/** Column to stamp for each event we understand. */
const EVENT_COLUMN: Record<string, string> = {
  "email.delivered": "delivered_at",
  "email.opened": "opened_at",
  "email.bounced": "bounced_at",
  "email.complained": "complained_at",
};

/**
 * Apply a provider event to the row it belongs to.
 *
 * Matched on provider id, which is the only thing tying a webhook back to a
 * send. An event for an id we never recorded is dropped rather than inserted:
 * it means the send predates this table or belongs to another deployment
 * sharing the provider account, and inventing a row for it would put mail we
 * never sent into our own log.
 *
 * Returns whether a row was actually updated, so the webhook can say so
 * instead of always answering 200 and hiding a mismatch.
 */
export async function applyEmailEvent(providerId: string, event: string, atIso?: string): Promise<boolean> {
  const col = EVENT_COLUMN[event];
  const id = (providerId ?? "").trim();
  if (!id) return false;
  const at = atIso && !Number.isNaN(Date.parse(atIso)) ? new Date(atIso).toISOString() : new Date().toISOString();

  const patch: Record<string, unknown> = { last_event: event };
  // An unknown event still records that SOMETHING happened — the provider
  // adding a new event type should show up as activity, not as silence.
  if (col) patch[col] = at;

  try {
    const { data } = await serviceDb().from("wa_email_log")
      .update(patch).eq("provider_id", id).select("id");
    return (data?.length ?? 0) > 0;
  } catch (e) {
    console.error(JSON.stringify({ tag: "email_event_apply_failed", event, error: String(e) }));
    return false;
  }
}

export interface EmailListOpts {
  limit?: number;
  kind?: EmailKind | null;
  status?: EmailStatus | null;
  search?: string | null;
}

/** Recent mail, newest first. */
export async function listEmails(opts: EmailListOpts = {}): Promise<{ rows: EmailRow[]; total: number }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  try {
    let q = serviceDb().from("wa_email_log")
      .select("*", { count: "exact" })
      .order("sent_at", { ascending: false })
      .limit(limit);
    if (opts.kind) q = q.eq("kind", opts.kind);
    if (opts.search?.trim()) {
      // Quoted, for the same reason listContacts is: a comma in a search box
      // must not become a second filter term. See pgfilter.ts.
      const { pgILikeContains } = await import("./pgfilter");
      const pat = pgILikeContains(opts.search.trim());
      q = q.or(`to_email.ilike.${pat},subject.ilike.${pat}`);
    }
    const { data, count } = await q;
    let rows = (data ?? []).map(r => mapRow(r as Record<string, unknown>));
    // Status is derived, not stored, so it is filtered after the read. The
    // page size is small and bounded, so this costs nothing worth a column.
    if (opts.status) rows = rows.filter(r => emailStatus(r) === opts.status);
    return { rows, total: count ?? rows.length };
  } catch (e) {
    console.error(JSON.stringify({ tag: "email_list_failed", error: String(e) }));
    return { rows: [], total: 0 };
  }
}

/**
 * Is delivery tracking actually running?
 *
 * Without the webhook secret the provider cannot tell us anything, so every
 * row stays on "sent" forever. That reads exactly like a delivery problem, so
 * the page must say which it is looking at rather than leave the operator to
 * guess from a column of zeroes.
 */
export function deliveryTrackingOff(): string | null {
  if ((process.env.RESEND_WEBHOOK_SECRET ?? "").trim()) return null;
  return "Delivery tracking is off, so every message will stay on “Sent”. Add a webhook in the Resend dashboard pointing at /api/webhooks/resend, subscribe it to the email.* events, then set RESEND_WEBHOOK_SECRET and redeploy.";
}
