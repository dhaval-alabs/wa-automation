// How much of today's send limit broadcasts must leave for automatic messages.
//
// Broadcasts and API-rule messages (welcome, reminders, "starting now") share
// one daily limit. A broadcast used to take all of it: on a day with a big
// send, the reminders queued for that evening found no room, waited, and a
// reminder timed before an event was then dropped as "too late". The 22 Nov
// masterclass retarget went to 6,057 people on a session day, over the whole
// limit, so this is not hypothetical.
//
// So a broadcast's room is the limit, minus what was sent today, minus:
//   • every rule message already queued to go out before the day ends, and
//   • a small share for ones that will be queued later today (someone who
//     registers this afternoon still gets their confirmation today).
// The rule drain itself keeps using the whole limit: it is what this reserves for.

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { startOfDayIn } from "./businessclock";

/** Share of the daily limit kept for rule messages not queued yet. */
export const LATE_AUTOMATION_SHARE = 0.05;

/** Rule messages due before the business's day ends, plus the share for later ones. */
export async function automationReserve(cap: number, now = new Date()): Promise<number> {
  const buffer = Math.ceil(Math.max(0, cap) * LATE_AUTOMATION_SHARE);
  const dayEnd = new Date(startOfDayIn(now).getTime() + 86_400_000);
  try {
    const { count, error } = await ownRows(db().from("wa_rule_sends").select("id", { count: "exact", head: true }))
      .in("status", ["pending", "sending"]).lt("send_after", dayEnd.toISOString());
    if (error) return buffer;
    return (count ?? 0) + buffer;
  } catch {
    return buffer;   // no table / no database: the share alone
  }
}
