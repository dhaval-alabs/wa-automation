// Times the person types are India time (IST, UTC+5:30), whatever zone the
// browser or the server is in: the server runs on UTC, and a sender abroad
// still means 10 AM in India. Shared by the broadcast composer and its tests.

/** "2026-11-28T10:00" from a datetime-local box, read as IST → ISO, or null. */
export function istToIso(local: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const t = Date.parse(`${local}:00+05:30`);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** "Sat, 28 Nov, 10:00 am" in IST. */
export const fmtIst = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** An hour of the day as "10 AM", "12 PM", "midnight" (24). */
export const hh = (h: string | number) => { const n = Number(h); return n === 24 ? "midnight" : `${n % 12 === 0 ? 12 : n % 12} ${n < 12 ? "AM" : "PM"}`; };
