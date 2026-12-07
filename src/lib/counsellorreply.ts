// A reply on a number nobody watches goes to the lead's counsellor.
//
// Campaigns, drips and API sends go out from SHARED numbers (Organic, PPC SM,
// Masterclass, the company's env number). Counsellors do not work those
// inboxes: they live in LeadSquared and on their own WhatsApp lines. So a lead
// answering a campaign — "Connect with Counselor" — was logged to the CRM's
// WhatsApp chat log, flagged in the portal, and then nobody followed up
// (reported 7 Dec 2026).
//
// Decided 7 Dec, following the 4 Dec RNR decision (a counsellor filters
// replies, the bot does not): ANY reply within 7 days of a send from us, and
// any explicit ask for a person, raises a LeadSquared task owned by the
// lead's LeadSquared owner — at most one per lead per business day — and the
// chat is flagged "escalated" so it also shows as waiting for a person.
//
// Not on a counsellor's own line (mode "manual"): the counsellor is the one
// reading it. Not when the RNR hand-off already raised a task for this very
// message. Never moves the chat or relabels its owner in the portal — that
// is handover.ts's decision (and the 24-hour window is per number); the task
// in LeadSquared IS the assignment, in the tool the counsellor works in.

import { HUMAN_REQUEST_RE } from "./humanrequest";
import { partsIn } from "./businessclock";

export const REPLY_WINDOW_DAYS = 7;
const NOTES_MAX = 1000;
const DUE_IN_MS = 30 * 60_000;

export interface AlertInput {
  /** The receiving number's mode; null = the env (company) number. */
  channelMode: string | null | undefined;
  text: string;
  /** The newest send from us to this person (any campaign, drip or API send). */
  lastSend: { sentAt: string; campaign: string | null } | null;
  now: Date;
  /** The RNR hand-off already raised a task for this message. */
  rnrTaskCreated: boolean;
  /** This message was an Opt-In tap: consent, not a question. */
  optedIn: boolean;
}

export function shouldAlertCounsellor(i: AlertInput): { alert: boolean; campaign: string | null } {
  const no = { alert: false, campaign: null };
  if (i.channelMode === "manual" || i.rnrTaskCreated || i.optedIn) return no;
  const text = (i.text ?? "").trim();
  if (!text) return no;
  const sentAt = i.lastSend ? Date.parse(i.lastSend.sentAt) : NaN;
  const age = i.now.getTime() - sentAt;
  const recentSend = Number.isFinite(sentAt) && age >= 0 && age <= REPLY_WINDOW_DAYS * 86_400_000;
  if (recentSend) return { alert: true, campaign: i.lastSend!.campaign ?? null };
  if (HUMAN_REQUEST_RE.test(text)) return { alert: true, campaign: null };
  return no;
}

/** The once-a-day claim: last 10 digits + the business-day date. */
export function counsellorAlertKey(phone: string, now: Date): string {
  const last10 = (phone ?? "").replace(/\D/g, "").slice(-10);
  const w = partsIn(now);
  const day = `${w.year}-${String(w.month).padStart(2, "0")}-${String(w.day).padStart(2, "0")}`;
  return `counsellor-alert:${last10}:${day}`;
}

export function replyTask(
  p: { text: string; campaign: string | null; numberName: string | null; name: string | null },
  now: Date,
): { name: string; notes: string; dueDate: string } {
  const who = (p.name ?? "").trim();
  const name = p.campaign
    ? `WhatsApp reply to ${p.campaign}${who ? `: ${who}` : ""}`
    : `WhatsApp reply: lead asked for a person`;
  const head = [
    p.campaign ? `Replied to: ${p.campaign}` : "Asked to talk to a person",
    p.numberName ? `On our number: ${p.numberName} (nobody watches this inbox, please follow up)` : "Please follow up",
    "They wrote:",
  ].join("\n");
  const room = Math.max(0, NOTES_MAX - head.length - 1);
  const said = p.text.trim();
  const notes = `${head}\n${said.length > room ? `${said.slice(0, Math.max(0, room - 1))}…` : said}`;
  return { name: name.slice(0, 200), notes, dueDate: new Date(now.getTime() + DUE_IN_MS).toISOString() };
}

// ── Doing it ────────────────────────────────────────────────────────────────
//
// Runs after the webhook has answered Meta, and never throws: a CRM that is
// down must not cost the message, and nothing here is worth a redelivery.

export async function alertCounsellorOnReply(p: {
  phone: string; text: string; conversationId: string; conversationStatus: string;
  channel: { id?: string; name?: string; mode?: string | null } | undefined;
  rnrTaskCreated: boolean; optedIn: boolean; profileName?: string; now?: Date;
}): Promise<{ alerted: boolean; taskCreated: boolean; reason: string }> {
  const now = p.now ?? new Date();
  try {
    if (p.channel?.mode === "manual" || p.rnrTaskCreated || p.optedIn || !p.text.trim()) {
      return { alerted: false, taskCreated: false, reason: "not for this message" };
    }
    const { latestSendTo, claimWebhookEvent, setConversationStatus } = await import("./store");
    const lastSend = await latestSendTo(p.phone).catch(() => null);
    const decision = shouldAlertCounsellor({
      channelMode: p.channel?.mode ?? null, text: p.text, lastSend, now,
      rnrTaskCreated: p.rnrTaskCreated, optedIn: p.optedIn,
    });
    if (!decision.alert) return { alerted: false, taskCreated: false, reason: "not a campaign reply" };

    // Flag it in the portal first: free, and true whatever LeadSquared does.
    if (p.conversationStatus !== "escalated") await setConversationStatus(p.conversationId, "escalated").catch(() => undefined);

    // One task per lead per day: a lead who sends five messages is one job.
    if (!(await claimWebhookEvent(counsellorAlertKey(p.phone, now)))) {
      return { alerted: true, taskCreated: false, reason: "already raised today" };
    }

    const { fetchLeadDetails, ensureLead, createLeadTask } = await import("./leadsquared");
    const lead = await fetchLeadDetails(p.phone);
    const leadId = lead?.id ?? await ensureLead(p.phone, p.profileName || undefined);
    if (!leadId) return { alerted: true, taskCreated: false, reason: "no LeadSquared lead" };

    const task = replyTask({ text: p.text, campaign: decision.campaign, numberName: p.channel?.name ?? null, name: p.profileName ?? null }, now);
    const taskCreated = await createLeadTask(leadId, { ...task, ownerEmail: lead?.ownerEmail ?? null });

    console.log(JSON.stringify({
      tag: "counsellor_alert", taskCreated, owner: !!lead?.ownerEmail,
      campaign: !!decision.campaign, number: p.channel?.name ?? "env", phone: p.phone.slice(-4),
    }));
    return { alerted: true, taskCreated, reason: taskCreated ? "task raised" : "LeadSquared refused the task" };
  } catch (e) {
    console.error(JSON.stringify({ tag: "counsellor_alert_failed", phone: p.phone.slice(-4), error: String(e).slice(0, 200) }));
    return { alerted: false, taskCreated: false, reason: "error" };
  }
}
