// Turning a chat's bot back on once the team has gone quiet.
//
// A person replying in a chat turns its bot off (Live Chat, the CRM panel, or
// the WhatsApp Business app on a linked number), and only a person pressing
// "Turn bot on" turned it back on. So a chat handed to someone who then moved
// on stayed silent for good: the customer wrote again days later and nobody,
// human or bot, answered.
//
// Now, once neither the team nor anything else has sent a message in the chat
// for `afterHours`, and the bot has been off at least that long, it comes back
// on. ON by default (12 hours); Settings → Automatic messages changes or stops it.
//
// What a resumed bot does, and what it doesn't:
//   - it answers the customer's next message, and a message still waiting
//     inside Meta's 24-hour window (the normal reply path);
//   - it does NOT start anything on its own. AI follow-ups and inactivity
//     drips skip a resumed chat until the customer writes again
//     (resumedQuiet below), so bringing old chats back can never message
//     a list of past leads.
// Chats on a personal (manual-mode) number are left alone: no bot runs there.

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { getSetting, setSetting } from "./store";
import { listChannels, noAutomation } from "./channels";
import { logActivity } from "./team";

const SETTING_KEY = "bot_auto_resume";
const LAST_COUNT_KEY = "bot_auto_resume_last";
const MAX_PER_RUN = 200;

export interface BotResumeSetting {
  enabled: boolean;
  afterHours: number;
}
export const BOT_RESUME_DEFAULTS: BotResumeSetting = { enabled: true, afterHours: 12 };
export const MIN_HOURS = 1;
export const MAX_HOURS = 168;   // a week

/** A usable whole number of hours, or the default. Zero or junk never means "immediately". */
export function clampHours(v: unknown): number {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < MIN_HOURS) return BOT_RESUME_DEFAULTS.afterHours;
  return Math.min(MAX_HOURS, n);
}

export async function getBotResume(): Promise<BotResumeSetting> {
  const s = await getSetting<Partial<BotResumeSetting>>(SETTING_KEY, {});
  return { enabled: s.enabled !== false, afterHours: clampHours(s.afterHours ?? BOT_RESUME_DEFAULTS.afterHours) };
}

export async function setBotResume(v: Partial<BotResumeSetting>): Promise<BotResumeSetting> {
  const next = { enabled: v.enabled !== false, afterHours: clampHours(v.afterHours) };
  await setSetting(SETTING_KEY, next);
  return next;
}

/**
 * Pure: should this bot-off chat come back on now? Both the moment the bot was
 * turned off and the last message sent must be older than the cutoff. A chat
 * with no bot_off_at (before migration 0119) is never touched: its age is
 * unknown, and guessing would wake chats someone just took over.
 */
export function isDue(c: { bot_off_at: string | null; last_outbound_at: string | null; channel_id: string | null }, cutoffMs: number, manualChannels: Set<string>): boolean {
  if (!c.bot_off_at) return false;
  if (c.channel_id && manualChannels.has(c.channel_id)) return false;
  const off = Date.parse(c.bot_off_at);
  if (!Number.isFinite(off) || off > cutoffMs) return false;
  if (c.last_outbound_at) {
    const out = Date.parse(c.last_outbound_at);
    if (!Number.isFinite(out) || out > cutoffMs) return false;
  }
  return true;
}

/**
 * Pure: a chat whose bot came back on by itself and whose customer has not
 * written since. Proactive automations leave these alone.
 */
export function resumedQuiet(c: { bot_resumed_at?: string | null; last_inbound_at?: string | null }): boolean {
  if (!c.bot_resumed_at) return false;
  if (!c.last_inbound_at) return true;
  return Date.parse(c.last_inbound_at) <= Date.parse(c.bot_resumed_at);
}

async function manualChannelIds(): Promise<Set<string>> {
  const chans = await listChannels().catch(() => []);
  return new Set(chans.filter(c => noAutomation(c)).map(c => c.id));
}

type Row = { id: string; phone: string | null; bot_off_at: string | null; last_outbound_at: string | null; channel_id: string | null };

// Filtered in the query, not after: a capped read of the oldest bot-off chats
// would otherwise fill up with personal-line or recently active chats and
// never reach the ones that are due.
async function candidates(cutoffIso: string, manual: Set<string>): Promise<Row[]> {
  // ownRows: the cron's company pass is unconfined; without it the company's
  // setting turned the bot back on in every business's chats.
  let q = ownRows(db().from("wa_conversations")
    .select("id, phone, bot_off_at, last_outbound_at, channel_id"))
    .eq("bot_enabled", false)
    .lte("bot_off_at", cutoffIso)
    .or(`last_outbound_at.is.null,last_outbound_at.lte.${cutoffIso}`);
  if (manual.size) q = q.or(`channel_id.is.null,channel_id.not.in.(${[...manual].join(",")})`);
  const { data, error } = await q.order("bot_off_at", { ascending: true }).limit(MAX_PER_RUN);
  if (error) throw new Error(error.message);
  return (data ?? []) as Row[];
}

export interface BotResumeStatus extends BotResumeSetting {
  available: boolean;     // false until migration 0119
  botOff: number | null;  // chats with the bot off right now
  dueNow: number | null;  // how many the next pass would turn back on
  lastRun: { at: string; resumed: number } | null;
}

export async function botResumeStatus(now = Date.now()): Promise<BotResumeStatus> {
  const cfg = await getBotResume();
  const lastRun = await getSetting<{ at: string; resumed: number } | null>(LAST_COUNT_KEY, null);
  try {
    const cutoff = now - cfg.afterHours * 3_600_000;
    const manual = await manualChannelIds();
    const [rows, off] = await Promise.all([
      candidates(new Date(cutoff).toISOString(), manual),
      ownRows(db().from("wa_conversations").select("id", { count: "exact", head: true })).eq("bot_enabled", false),
    ]);
    return { ...cfg, available: true, botOff: off.count ?? null, dueNow: rows.filter(r => isDue(r, cutoff, manual)).length, lastRun };
  } catch {
    return { ...cfg, available: false, botOff: null, dueNow: null, lastRun };
  }
}

/** One pass, from the every-minute cron (per workspace). Returns how many came back on. */
export async function drainBotResume(now = Date.now()): Promise<{ resumed: number; reason?: string }> {
  const cfg = await getBotResume();
  if (!cfg.enabled) return { resumed: 0, reason: "disabled" };
  const cutoff = now - cfg.afterHours * 3_600_000;
  const manual = await manualChannelIds();
  let rows: Row[];
  try { rows = await candidates(new Date(cutoff).toISOString(), manual); }
  catch { return { resumed: 0, reason: "unavailable" }; }   // before 0119: nothing to do
  if (!rows.length) return { resumed: 0 };
  const due = rows.filter(r => isDue(r, cutoff, manual));
  if (!due.length) return { resumed: 0 };

  // Conditional on the bot still being off: a person who turned it on (or a
  // reply that just landed) in the meantime is not overwritten.
  const { data, error } = await db().from("wa_conversations")
    .update({ bot_enabled: true, bot_resumed_at: new Date(now).toISOString() })
    .in("id", due.map(r => r.id))
    .eq("bot_enabled", false)
    .lte("bot_off_at", new Date(cutoff).toISOString())
    .select("id, phone");
  if (error) return { resumed: 0, reason: "update failed" };
  const done = (data ?? []) as { id: string; phone: string | null }[];
  if (done.length) {
    await setSetting(LAST_COUNT_KEY, { at: new Date(now).toISOString(), resumed: done.length }).catch(() => {});
    logActivity(null, "inbox.bot_auto_resume",
      `bot back on in ${done.length} chat(s) after ${cfg.afterHours}h with no reply from the team`);
  }
  return { resumed: done.length };
}
