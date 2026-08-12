// Stale-escalation sweep.
//
// Escalated chats accumulate: the AI hands one off, or an agent hits Escalate,
// it gets dealt with, and nobody sets the status back. Months later the
// Escalated filter is a graveyard and the genuinely urgent ones are lost in it.
//
// On a schedule this resets chats escalated for at least `staleAfterDays` back
// to active AND turns the bot back on. Re-enabling matters: escalating alone
// never mutes the bot, but a human replying does — so a chat a human touched has
// the bot off. Flipping only the status would drop it out of the escalated queue
// while leaving the AI silent, i.e. nobody watching and nobody answering. Full
// reset or nothing.
//
// OFF by default. It changes conversation status in bulk, so it should be an
// explicit decision, made after previewing what it would touch (previewStale).
//
// Driven by the every-minute cron; the interval is enforced here rather than by
// a schedule, so there's nothing to keep in sync with vercel.json.

import { getSetting, setSetting, resetStaleEscalations, countStaleEscalations } from "./store";
import { logActivity } from "./team";

const SETTING_KEY = "escalation_sweep";
const LAST_RUN_KEY = "escalation_sweep_last_run";
const MAX_PER_RUN = 500;

export interface EscalationSweepSetting {
  enabled: boolean;
  staleAfterDays: number;   // only reset chats escalated at least this long
  everyDays: number;        // how often the sweep runs
}
export const ESCALATION_SWEEP_DEFAULTS: EscalationSweepSetting = {
  enabled: false,
  staleAfterDays: 30,
  everyDays: 30,
};

// Anything not a usable positive number falls back to the default rather than
// being clamped up from zero. Number(null) is 0, so clamping would silently turn
// a missing value into "1 day" — i.e. a sweep running daily and resetting chats
// escalated only yesterday. Too-rare is harmless, so the ceiling just clamps.
const clampDays = (v: unknown, fallback: number) => {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(365, n);
};

export async function getEscalationSweep(): Promise<EscalationSweepSetting> {
  const s = await getSetting<Partial<EscalationSweepSetting>>(SETTING_KEY, {});
  return {
    enabled: s.enabled === true,   // absent → off
    staleAfterDays: clampDays(s.staleAfterDays, ESCALATION_SWEEP_DEFAULTS.staleAfterDays),
    everyDays: clampDays(s.everyDays, ESCALATION_SWEEP_DEFAULTS.everyDays),
  };
}

export async function setEscalationSweep(v: Partial<EscalationSweepSetting>): Promise<void> {
  await setSetting(SETTING_KEY, {
    enabled: v.enabled === true,
    staleAfterDays: clampDays(v.staleAfterDays, ESCALATION_SWEEP_DEFAULTS.staleAfterDays),
    everyDays: clampDays(v.everyDays, ESCALATION_SWEEP_DEFAULTS.everyDays),
  });
}

export interface EscalationSweepStatus extends EscalationSweepSetting {
  lastRunAt: string | null;
  lastResetCount: number | null;
  dueNow: number;        // how many WOULD be reset if it ran right now
  nextRunAt: string | null;
}

// Everything the settings card needs, including a dry-run count so enabling this
// is an informed decision rather than a leap.
export async function escalationSweepStatus(): Promise<EscalationSweepStatus> {
  const cfg = await getEscalationSweep();
  const lastRunAt = (await getSetting<string>(LAST_RUN_KEY, "")) || null;
  const lastResetCount = await getSetting<number | null>("escalation_sweep_last_count", null);
  const dueNow = await countStaleEscalations(cfg.staleAfterDays).catch(() => 0);
  return {
    ...cfg,
    lastRunAt,
    lastResetCount,
    dueNow,
    nextRunAt: lastRunAt ? new Date(new Date(lastRunAt).getTime() + cfg.everyDays * 86_400_000).toISOString() : null,
  };
}

export interface EscalationSweepResult {
  ran: boolean;      // false = disabled, or not due yet
  reset: number;
  reason?: "disabled" | "not_due";
}

// `force` runs regardless of the interval (the settings card's "Run now"), but
// still respects the enabled flag being off only when scheduled — a manual run
// is an explicit human action.
export async function drainEscalationSweep(opts: { now?: number; force?: boolean } = {}): Promise<EscalationSweepResult> {
  const now = opts.now ?? Date.now();
  const cfg = await getEscalationSweep();
  if (!cfg.enabled && !opts.force) return { ran: false, reset: 0, reason: "disabled" };

  if (!opts.force) {
    const last = await getSetting<string>(LAST_RUN_KEY, "");
    if (last && now - new Date(last).getTime() < cfg.everyDays * 86_400_000) {
      return { ran: false, reset: 0, reason: "not_due" };
    }
  }

  // Stamp BEFORE the work (same as the health sweep): if this throws, we wait
  // for the next window instead of retrying every minute for a month.
  await setSetting(LAST_RUN_KEY, new Date(now).toISOString());

  const reset = await resetStaleEscalations(cfg.staleAfterDays, MAX_PER_RUN);
  await setSetting("escalation_sweep_last_count", reset.length);
  if (reset.length) {
    // Audit trail — a status change nobody made by hand should be explainable.
    logActivity(null, "inbox.escalation_sweep",
      `reset ${reset.length} chat(s) escalated ${cfg.staleAfterDays}+ days to active (bot re-enabled)${opts.force ? " [manual run]" : ""}: ${reset.slice(0, 10).map(r => r.phone).join(", ")}${reset.length > 10 ? "…" : ""}`);
  }
  return { ran: true, reset: reset.length };
}
