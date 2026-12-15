// The daily digest — one email a morning to a workspace's admins.
//
// The portal already holds the numbers that say whether the team is keeping up
// (chats waiting on a reply, escalations nobody picked up, yesterday's leads),
// and the Executive brief turns them into a read — but only when somebody opens
// Analytics and asks. This sends both, once a business day, unasked.
//
// ── Decisions ────────────────────────────────────────────────────────────────
//
//   • OFF until an admin switches it on. It emails people, so it should be a
//     decision, made after seeing who it would go to.
//   • Recipients are the active ADMINS of the workspace whose numbers these
//     are. Never the platform owner by fallback: this runs inside each
//     workspace's cron pass, and another business's backlog must not land in
//     the operator's inbox because that business has no admin with an email.
//   • The day is the BUSINESS day (businessclock.ts). Vercel runs on UTC, and
//     a digest due "at 9" must mean 9 in India.
//   • Stamped before it is sent, like the escalation sweep: a provider that
//     keeps failing costs one missed digest, not an attempt every minute.
//   • The numbers are counted, never generated. The AI read is added when it
//     comes back and left out when it does not, so a busy model never stops
//     the email.

import { getSetting, setSetting } from "./store";
import { listUsers } from "./team";
import { sendMail } from "./mail";
import { generateExecutiveBrief } from "./llm";
import { partsIn } from "./businessclock";
import { siteUrl, usableOrigin } from "./links";
import { gatherDigest, type DigestNumbers } from "./digestdata";
import { workspaceId } from "./workspace";

export type { DigestNumbers };

export interface DigestConfig { enabled: boolean; hour: number }

const CONFIG_KEY = "daily_digest";
const LAST_DAY_KEY = "daily_digest_last_day";
const DEFAULT_HOUR = 9;

const businessDay = (at: number): string => {
  const w = partsIn(new Date(at));
  return `${w.year}-${String(w.month).padStart(2, "0")}-${String(w.day).padStart(2, "0")}`;
};

export async function getDigestConfig(): Promise<DigestConfig> {
  const raw = await getSetting<Partial<DigestConfig>>(CONFIG_KEY, {});
  const hour = Number(raw?.hour);
  return {
    enabled: raw?.enabled === true,
    hour: Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : DEFAULT_HOUR,
  };
}

export async function setDigestConfig(patch: Partial<DigestConfig>): Promise<DigestConfig> {
  const cur = await getDigestConfig();
  const hour = patch.hour === undefined ? cur.hour : Number(patch.hour);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error("Hour must be a whole number from 0 to 23.");
  const next = { enabled: patch.enabled ?? cur.enabled, hour };
  await setSetting(CONFIG_KEY, next);
  return next;
}

/** Due once the business-day hour has passed, if today has not gone out yet. */
export function digestDue(cfg: DigestConfig, lastDay: string, now: number): boolean {
  if (!cfg.enabled) return false;
  if (partsIn(new Date(now)).hour < cfg.hour) return false;
  return lastDay !== businessDay(now);
}

export async function digestRecipients(): Promise<string[]> {
  // workspace.ts: the company's pass can see every business's users.
  const tid = workspaceId();
  const users = await listUsers();
  return [...new Set(users
    .filter(u => u.tenantId === tid && u.active && u.role === "admin" && /@/.test(u.email ?? ""))
    .map(u => u.email.trim().toLowerCase()))];
}

type AiRead = { headline: string; steps: { action: string; why: string }[] };

/** The figures as plain lines — the email body, and what the AI read is given. */
function factLines(n: DigestNumbers): string[] {
  const lines: string[] = [];
  lines.push(`${n.waiting.total} chats waiting on our reply${n.waiting.oldestHours != null ? ` — the oldest for ${age(n.waiting.oldestHours)}` : ""}`);
  for (const o of n.waiting.byOwner) lines.push(`  ${o.name}: ${o.count}`);
  lines.push(`${n.escalatedStale} escalated more than a day ago and still escalated`);
  lines.push(`Yesterday (${n.day}): ${n.yesterday.newLeads} new leads, ${n.yesterday.aiReplies} AI replies, ${n.yesterday.escalations} escalations, ${n.yesterday.optOuts} opt-outs, ${n.yesterday.failedSends} failed sends`);
  lines.push(`${n.inDrips} people in drips right now`);
  return lines;
}

const age = (h: number) => (h < 48 ? `${h}h` : `${Math.round(h / 24)} days`);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function renderDigest(n: DigestNumbers, ai?: AiRead | null, portalUrl?: string | null): { subject: string; text: string; html: string } {
  const subject = `Daily digest — ${n.waiting.total} waiting on a reply, ${n.yesterday.newLeads} new leads yesterday`;
  const facts = factLines(n);
  const text = [
    ...facts,
    ...(ai ? ["", "AI read:", ai.headline, ...ai.steps.map(s => `- ${s.action} (${s.why})`)] : []),
    ...(portalUrl ? ["", `Open the portal: ${portalUrl}/admin`] : []),
  ].join("\n");
  const html = [
    `<div style="font-family:Inter,Arial,sans-serif;font-size:14px;color:#0f172a;line-height:1.5">`,
    `<p style="font-size:18px;font-weight:700;margin:0 0 4px">${n.waiting.total} waiting on a reply</p>`,
    n.waiting.oldestHours != null ? `<p style="margin:0 0 8px;color:#64748b">The oldest has waited ${age(n.waiting.oldestHours)}.</p>` : "",
    n.waiting.byOwner.length ? `<ul style="margin:0 0 12px;padding-left:18px">${n.waiting.byOwner.map(o => `<li>${esc(o.name)}: <b>${o.count}</b></li>`).join("")}</ul>` : "",
    `<p style="margin:0 0 12px"><b>${n.escalatedStale}</b> escalated more than a day ago and still escalated.</p>`,
    `<p style="margin:0 0 4px;font-weight:700">Yesterday (${esc(n.day)})</p>`,
    `<p style="margin:0 0 12px">${n.yesterday.newLeads} new leads · ${n.yesterday.aiReplies} AI replies · ${n.yesterday.escalations} escalations · ${n.yesterday.optOuts} opt-outs · ${n.yesterday.failedSends} failed sends</p>`,
    `<p style="margin:0 0 12px">${n.inDrips} people in drips right now.</p>`,
    ai ? `<p style="margin:16px 0 4px;font-weight:700">AI read</p><p style="margin:0 0 6px">${esc(ai.headline)}</p><ul style="margin:0;padding-left:18px">${ai.steps.map(s => `<li>${esc(s.action)} <span style="color:#64748b">— ${esc(s.why)}</span></li>`).join("")}</ul>` : "",
    portalUrl ? `<p style="margin:16px 0 0"><a href="${esc(portalUrl)}/admin">Open the portal</a></p>` : "",
    `</div>`,
  ].join("");
  return { subject, text, html };
}

export interface DigestResult { sent: number; reason?: string }

export async function drainDailyDigest(opts: { now?: number; force?: boolean } = {}): Promise<DigestResult> {
  const now = opts.now ?? Date.now();
  const cfg = await getDigestConfig();
  if (!opts.force) {
    const last = await getSetting<string>(LAST_DAY_KEY, "");
    if (!digestDue(cfg, last, now)) return { sent: 0, reason: cfg.enabled ? "not due" : "disabled" };
  }

  const to = await digestRecipients();
  if (!to.length) return { sent: 0, reason: "No admin in this workspace has an email address." };

  // Stamped first (see the header). A forced send does not stamp: the test
  // button must not swallow that morning's real digest.
  if (!opts.force) await setSetting(LAST_DAY_KEY, businessDay(now));

  const numbers = await gatherDigest(workspaceId(), now);
  const ai = await generateExecutiveBrief(factLines(numbers).join("\n"))
    .then(b => ({ headline: b.headline, steps: b.steps.slice(0, 3) }))
    .catch(() => null);
  const origin = siteUrl();
  const mail = renderDigest(numbers, ai, usableOrigin(origin) ? origin : null);

  let sent = 0;
  for (const addr of to) {
    const r = await sendMail({ to: addr, subject: mail.subject, text: mail.text, html: mail.html, kind: "alert", tenantId: workspaceId() }).catch(() => null);
    if (r?.ok) sent++;
  }
  return { sent, ...(sent < to.length ? { reason: `${to.length - sent} of ${to.length} could not be sent.` } : {}) };
}
