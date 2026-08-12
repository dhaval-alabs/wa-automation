// Monthly stale-escalation sweep.
//
// Escalated chats accumulate: the AI hands one off, or an agent hits Escalate,
// it gets dealt with, and nobody sets the status back. Months later the
// Escalated filter is a graveyard and the genuinely urgent ones are lost in it.
//
// Once every ~30 days this resets chats that have been escalated for at least
// STALE_AFTER_DAYS back to active AND turns the bot back on. Re-enabling matters:
// escalating alone never mutes the bot, but a human replying does — so a chat a
// human touched has the bot off. Flipping only the status would drop it out of
// the escalated queue while leaving the AI silent, i.e. nobody watching and
// nobody answering. Full reset or nothing.
//
// Driven by the every-minute cron, so the interval is enforced here rather than
// by a schedule (one less thing to keep in sync with vercel.json).

import { getSetting, setSetting, resetStaleEscalations } from "./store";
import { logActivity } from "./team";

const LAST_RUN_KEY = "escalation_sweep_last_run";
const EVERY_MS = 30 * 24 * 60 * 60_000;   // ~monthly
export const STALE_AFTER_DAYS = 30;       // only chats abandoned this long
const MAX_PER_RUN = 500;

export interface EscalationSweepResult {
  ran: boolean;      // false = not due yet
  reset: number;
}

export async function drainEscalationSweep(now = Date.now()): Promise<EscalationSweepResult> {
  const last = await getSetting<string>(LAST_RUN_KEY, "");
  if (last && now - new Date(last).getTime() < EVERY_MS) return { ran: false, reset: 0 };

  // Stamp BEFORE the work (same as the health sweep): if this throws, we wait
  // for the next window instead of retrying every minute for a month.
  await setSetting(LAST_RUN_KEY, new Date(now).toISOString());

  const reset = await resetStaleEscalations(STALE_AFTER_DAYS, MAX_PER_RUN);
  if (reset.length) {
    // Audit trail — a status change nobody made by hand should be explainable.
    logActivity(null, "inbox.escalation_sweep",
      `reset ${reset.length} chat(s) escalated ${STALE_AFTER_DAYS}+ days to active (bot re-enabled): ${reset.slice(0, 10).map(r => r.phone).join(", ")}${reset.length > 10 ? "…" : ""}`);
  }
  return { ran: true, reset: reset.length };
}
