// "Book a slot": a customer books a time on the business's Google Calendar
// from inside a chat.
//
// Two taps. The free days come first as a list menu (WhatsApp lists hold ten
// rows), then the free times on the chosen day, then the booking. Every list is
// read live from the calendar, and the chosen time is checked again just
// before it is booked, because the list may be minutes old and someone else
// may have taken it.
//
// The flow engine (flowengine.ts) owns the session: this module says what to
// send and what the customer's reply meant. Nothing here trusts the reply to
// name a time: a reply is matched only against the options this session was
// actually shown, stored server-side in the session.

import { callerTenantId } from "./tenantstore";
import { isolationOn } from "./ai-tenant";
import { COMPANY_TENANT_ID } from "./tenant";
import { getIntegrationWithSecrets } from "./integrations/store";
import { bookingSettings, liveSlots, bookSlot, slotLabels, type BookingSettings } from "./integrations/google/calendar";
import type { FlowSender } from "./flowengine";

export interface BookOption { id: string; title: string; description?: string; iso?: string; day?: string }

/** What the session remembers between the customer's taps. */
export interface BookState {
  phase: "day" | "time";
  /** The days offered, as shown. */
  days: BookOption[];
  /** The times offered right now (phase "time"), plus the "later" / "another day" rows. */
  options: BookOption[];
  day?: string;
  page?: number;
}

export const LATER = "Later times";
export const ANOTHER_DAY = "Another day";

/**
 * The business whose calendar this chat books into. Server-derived only: the
 * tenant context of the webhook or the signed-in simulator. With isolation off
 * there is one business, the company. With it on and no context, nobody's.
 */
export function bookingTenant(): string | null {
  return callerTenantId() ?? (isolationOn() ? null : COMPANY_TENANT_ID);
}

/** The connected calendar's settings, or null when there is no usable connection. */
export async function connectedCalendar(): Promise<BookingSettings | null> {
  const tenantId = bookingTenant();
  if (!tenantId) return null;
  const conn = await getIntegrationWithSecrets(tenantId, "google_calendar").catch(() => null);
  if (!conn || conn.row.status !== "connected") return null;
  return bookingSettings(conn.row.config).settings;
}

/** The free days, at most ten, each with how many times are free. Pure. */
export function dayOptions(slots: Date[]): BookOption[] {
  const byDay = new Map<string, { title: string; n: number }>();
  for (const s of slots) {
    const l = slotLabels(s);
    const d = byDay.get(l.dayKey) ?? { title: l.day, n: 0 };
    d.n++;
    byDay.set(l.dayKey, d);
  }
  return [...byDay.entries()].slice(0, 10).map(([key, d]) => ({
    id: `day:${key}`, title: d.title.slice(0, 24), day: key, description: `${d.n} time${d.n === 1 ? "" : "s"} free`,
  }));
}

/**
 * The time rows for one day, ten at most: a page of times, then "Later times"
 * when the day has more, then "Another day" when there are other days. Pure.
 */
export function timeOptions(daySlots: Date[], page: number, otherDays: boolean): BookOption[] {
  const room = otherDays ? 9 : 10;   // rows left after "Another day"
  const pageSize = room - 1;          // a full page leaves one row for "Later times"
  const start = Math.max(0, page) * pageSize;
  const size = daySlots.length - start <= room ? room : pageSize;
  const shown = daySlots.slice(start, start + size);
  const rows: BookOption[] = shown.map(s => {
    const l = slotLabels(s);
    return { id: `time:${s.toISOString()}`, title: l.time.slice(0, 24), description: l.day, iso: s.toISOString() };
  });
  if (start + size < daySlots.length) rows.push({ id: "later", title: LATER, description: "See the times after these" });
  if (otherDays) rows.push({ id: "another", title: ANOTHER_DAY, description: "Choose a different day" });
  return rows;
}

const norm = (s: string) => (s ?? "").toLowerCase().replace(/[^a-z0-9:]/g, "");

/** Which offered option a reply picks: its title, its id, or its number in the list. Pure. */
export function pickOption(options: BookOption[], text: string): BookOption | null {
  const t = norm(text);
  if (!t) return null;
  const exact = options.find(o => norm(o.title) === t || norm(o.id) === t);
  if (exact) return exact;
  if (/^\d{1,2}$/.test(t)) {
    const n = Number(t);
    if (n >= 1 && n <= options.length) return options[n - 1];
  }
  return null;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The node's wording, with defaults that read well as they are. */
export function bookTexts(d: Record<string, unknown>) {
  return {
    dayText: str(d.text).trim() || "Pick a day that suits you:",
    timeText: str(d.timeText).trim() || "Pick a time",
    confirmText: str(d.confirmText).trim() || "You're booked for {{booking_time}}. See you then!",
    noneText: str(d.noneText).trim() || "Sorry, there are no free times to book right now. Our team will message you to find a time.",
  };
}

async function sendDays(send: FlowSender, d: Record<string, unknown>, days: BookOption[]) {
  await send.list(bookTexts(d).dayText, "See days", [{ title: "Free days", rows: days.map(o => ({ id: o.id, title: o.title, description: o.description })) }]);
}

async function sendTimes(send: FlowSender, d: Record<string, unknown>, dayTitle: string, rows: BookOption[], lead = "") {
  const body = `${lead}${bookTexts(d).timeText} (${dayTitle}):`;
  await send.list(body, "See times", [{ title: dayTitle.slice(0, 24), rows: rows.map(o => ({ id: o.id, title: o.title, description: o.description })) }]);
}

const slotsOn = (slots: Date[], dayKey: string) => slots.filter(s => slotLabels(s).dayKey === dayKey);

export type BookStep =
  | { kind: "waiting"; state: BookState }
  | { kind: "booked"; when: ReturnType<typeof slotLabels>; iso: string; eventId: string }
  | { kind: "none"; reason: string }
  | { kind: "nomatch" };

/**
 * Start booking: send the free days (or, with only one day free, its times).
 * "none" when there is no calendar or nothing free; the caller sends the
 * node's no-times text through its "none" path.
 */
export async function startBooking(send: FlowSender, d: Record<string, unknown>): Promise<BookStep> {
  const settings = await connectedCalendar();
  if (!settings) return { kind: "none", reason: "no Google Calendar connected" };
  let slots: Date[];
  try { slots = await liveSlots(settings); }
  catch (err) { return { kind: "none", reason: err instanceof Error ? err.message : "calendar unreadable" }; }
  const days = dayOptions(slots);
  if (!days.length) return { kind: "none", reason: "no free times" };
  if (days.length === 1) {
    const options = timeOptions(slotsOn(slots, days[0].day!), 0, false);
    await sendTimes(send, d, days[0].title, options);
    return { kind: "waiting", state: { phase: "time", days, options, day: days[0].day, page: 0 } };
  }
  await sendDays(send, d, days);
  return { kind: "waiting", state: { phase: "day", days, options: days } };
}

/** The customer replied while a "Book a slot" step waits. */
export async function continueBooking(
  send: FlowSender, d: Record<string, unknown>, state: BookState, text: string,
  who: { name: string; phone: string; channel: string; isReal: boolean },
): Promise<BookStep> {
  // A day from the day list is accepted in either phase: customers scroll back
  // and tap the earlier list.
  const day = pickOption(state.days, text);
  const picked = state.phase === "time" ? pickOption(state.options, text) ?? day : day;
  if (!picked) return { kind: "nomatch" };

  const settings = await connectedCalendar();
  if (!settings) return { kind: "none", reason: "the Google Calendar connection was removed" };

  const showDay = async (dayKey: string, page: number, lead = ""): Promise<BookStep> => {
    const slots = await liveSlots(settings);
    const days = dayOptions(slots);
    const daySlots = slotsOn(slots, dayKey);
    if (!daySlots.length) {
      if (!days.length) return { kind: "none", reason: "no free times left" };
      await sendDays(send, d, days);
      return { kind: "waiting", state: { phase: "day", days, options: days } };
    }
    const title = days.find(x => x.day === dayKey)?.title ?? slotLabels(daySlots[0]).day;
    const options = timeOptions(daySlots, page, days.length > 1);
    await sendTimes(send, d, title, options, lead);
    return { kind: "waiting", state: { phase: "time", days, options, day: dayKey, page } };
  };

  try {
    if (picked.id === "another") {
      const days = dayOptions(await liveSlots(settings));
      if (!days.length) return { kind: "none", reason: "no free times left" };
      await sendDays(send, d, days);
      return { kind: "waiting", state: { phase: "day", days, options: days } };
    }
    if (picked.id === "later") return showDay(state.day ?? "", (state.page ?? 0) + 1);
    if (picked.day) return showDay(picked.day, 0);

    const start = new Date(picked.iso ?? "");
    if (Number.isNaN(start.getTime())) return { kind: "nomatch" };
    const when = slotLabels(start);
    if (!who.isReal) return { kind: "booked", when, iso: start.toISOString(), eventId: "simulator" };
    const booked = await bookSlot(settings, start, { name: who.name, phone: who.phone, channel: who.channel });
    if (!booked) return showDay(when.dayKey, 0, "That time was just taken. ");
    return { kind: "booked", when, iso: start.toISOString(), eventId: booked.eventId };
  } catch (err) {
    return { kind: "none", reason: err instanceof Error ? err.message : "calendar unreadable" };
  }
}
