// A broadcast that goes out a little each day instead of all at once.
//
// Kept on the campaign's audience (wa_campaigns.audience, jsonb), so it needs
// no new column:
//   pacing:   { perDay: 2000, windowStartHour: 10, windowEndHour: 20 }
//             at most perDay messages per business day (IST), and only between
//             those hours, so a long list does not land after midnight or eat
//             the whole daily limit the rest of the work shares.
//   skipWhen: { key: "mc_session", value: "W014", label: "registered for W014" }
//             checked on each person just before they are sent to, so someone
//             who acted on the first day's message is not told to do it again
//             on the third.
// Anything malformed is ignored (the broadcast then behaves as before) rather
// than guessed at.

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { addDaysIn, atHourIn, hourIn, startOfDayIn, BUSINESS_TZ } from "./businessclock";
import { tzLabel } from "./businesslocale";

export interface Pacing { perDay: number; windowStartHour: number; windowEndHour: number }
export interface SkipWhen { key: string; value: string; label: string }

const KEY_RE = /^[A-Za-z0-9_]{1,64}$/;

export function pacingOf(audience: unknown): Pacing | null {
  const p = (audience as { pacing?: Record<string, unknown> } | null)?.pacing;
  if (!p || typeof p !== "object") return null;
  const perDay = Number(p.perDay), start = Number(p.windowStartHour ?? 0), end = Number(p.windowEndHour ?? 24);
  if (!Number.isInteger(perDay) || perDay < 1) return null;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > 24 || start >= end) return null;
  return { perDay, windowStartHour: start, windowEndHour: end };
}

export function skipWhenOf(audience: unknown): SkipWhen | null {
  const s = (audience as { skipWhen?: Record<string, unknown> } | null)?.skipWhen;
  if (!s || typeof s !== "object") return null;
  const key = String(s.key ?? "").trim(), value = String(s.value ?? "").trim();
  if (!KEY_RE.test(key) || !value) return null;
  return { key, value, label: String(s.label ?? "").trim() || `${key} is ${value}` };
}

const fmtHour = (h: number) => `${String(h % 24).padStart(2, "0")}:00`;

/** How many may go now, and if none, why and when it resumes. */
export function pacingRoom(p: Pacing, sentToday: number, now: Date): { room: number; reason: string | null } {
  const hour = hourIn(now);
  const hours = `${fmtHour(p.windowStartHour)}–${fmtHour(p.windowEndHour)}`;
  const zone = tzLabel(BUSINESS_TZ());   // the business's own time zone (businesslocale.ts)
  if (hour < p.windowStartHour) return { room: 0, reason: `Sends between ${hours} ${zone} only — resumes at ${fmtHour(p.windowStartHour)} today.` };
  if (hour >= p.windowEndHour) return { room: 0, reason: `Sends between ${hours} ${zone} only — resumes at ${fmtHour(p.windowStartHour)} tomorrow.` };
  const room = Math.max(0, p.perDay - sentToday);
  if (room === 0) return { room: 0, reason: `Today's ${p.perDay.toLocaleString("en-IN")} sent — resumes at ${fmtHour(p.windowStartHour)} tomorrow.` };
  return { room, reason: null };
}

/** When the next day's sending starts (for display). */
export function nextWindowStart(p: Pacing, now: Date): Date {
  const today = atHourIn(now, p.windowStartHour);
  return today.getTime() > now.getTime() ? today : atHourIn(addDaysIn(now, 1), p.windowStartHour);
}

/** Messages this campaign got to Meta today (the business's day). */
export async function campaignSentToday(campaignId: string, now = new Date()): Promise<number> {
  const { count } = await ownRows(db().from("wa_send_log").select("id", { count: "exact", head: true }))
    .eq("campaign_id", campaignId).gte("sent_at", startOfDayIn(now).toISOString())
    .in("status", ["sent", "delivered", "read"]);
  return count ?? 0;
}

/** Of these phones, the ones whose contact matches skipWhen now (by last 10 digits). */
export async function phonesMatching(phones: string[], s: SkipWhen): Promise<Set<string>> {
  const out = new Set<string>();
  const digits = [...new Set(phones.map(p => p.replace(/\D/g, "")).filter(Boolean))];
  for (let i = 0; i < digits.length; i += 200) {
    const { data, error } = await ownRows(db().from("contacts").select("phone"))
      .in("phone", digits.slice(i, i + 200)).eq(`attributes->>${s.key}`, s.value);
    if (error) throw error;
    for (const r of (data ?? []) as { phone: string }[]) out.add(r.phone.replace(/\D/g, "").slice(-10));
  }
  return out;
}
