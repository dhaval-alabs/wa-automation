// A business's time zone and home country (for numbers typed without a code).
//
// Mindbird was built for India: every "10 AM" was India time and every
// 10-digit number got +91. A Dubai business needs Dubai time for its send
// windows, drips, digests and away hours, and its local numbers (050 123 4567)
// read as +971 50 123 4567 — not as an Indian number that reaches nobody.
//
// Pure and import-free, so the screens and the server read the same rules.
// Stored per business (setting "business_locale", businesstz.ts). With nothing
// chosen, a business is India, exactly as before.

export interface BusinessLocale { timeZone: string; countryCode: string }
export const LOCALE_SETTING = "business_locale";
export const LOCALE_DEFAULT: BusinessLocale = { timeZone: "Asia/Kolkata", countryCode: "91" };

/** The places Mindbird sells first, then a few common others. Any valid zone is accepted. */
export const TIME_ZONES: { tz: string; label: string; countryCode: string }[] = [
  { tz: "Asia/Kolkata", label: "India (IST)", countryCode: "91" },
  { tz: "Asia/Dubai", label: "United Arab Emirates (Dubai time)", countryCode: "971" },
  { tz: "Asia/Riyadh", label: "Saudi Arabia", countryCode: "966" },
  { tz: "Asia/Qatar", label: "Qatar", countryCode: "974" },
  { tz: "Asia/Bahrain", label: "Bahrain", countryCode: "973" },
  { tz: "Asia/Kuwait", label: "Kuwait", countryCode: "965" },
  { tz: "Asia/Muscat", label: "Oman", countryCode: "968" },
  { tz: "Asia/Singapore", label: "Singapore", countryCode: "65" },
  { tz: "Europe/London", label: "United Kingdom", countryCode: "44" },
  { tz: "America/New_York", label: "United States (Eastern)", countryCode: "1" },
];

/** Short name for a zone, for "10 AM IST" style labels. */
export function tzLabel(tz: string): string {
  const known: Record<string, string> = {
    "Asia/Kolkata": "IST", "Asia/Calcutta": "IST", "Asia/Dubai": "UAE time", "Asia/Riyadh": "Saudi time",
    "Asia/Qatar": "Qatar time", "Asia/Bahrain": "Bahrain time", "Asia/Kuwait": "Kuwait time", "Asia/Muscat": "Oman time",
  };
  if (known[tz]) return known[tz];
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date()).find(p => p.type === "timeZoneName")?.value ?? tz;
  } catch { return tz; }
}

export function validTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat("en-GB", { timeZone: tz }); return true; } catch { return false; }
}

export function parseLocale(raw: unknown): BusinessLocale {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const cc = typeof r.countryCode === "string" ? r.countryCode.replace(/\D/g, "") : "";
  return {
    timeZone: validTimeZone(r.timeZone) ? r.timeZone : LOCALE_DEFAULT.timeZone,
    countryCode: /^[1-9]\d{0,3}$/.test(cc) ? cc : LOCALE_DEFAULT.countryCode,
  };
}

export function validateLocale(raw: unknown): { ok: true; value: BusinessLocale } | { ok: false; error: string } {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  if (!validTimeZone(r.timeZone)) return { ok: false, error: "Choose a time zone from the list." };
  const cc = typeof r.countryCode === "string" ? r.countryCode.replace(/\D/g, "") : "";
  if (!/^[1-9]\d{0,3}$/.test(cc)) return { ok: false, error: "Enter your country's calling code, for example 971 for the UAE or 91 for India." };
  return { ok: true, value: { timeZone: r.timeZone as string, countryCode: cc } };
}

// ── Times typed into the screens ─────────────────────────────────────────────

function offsetMs(at: number, tz: string): number {
  const p: Record<string, number> = {};
  for (const x of new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(at))) {
    if (x.type !== "literal") p[x.type] = Number(x.value);
  }
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000;
}

/** "2026-11-28T10:00" from a datetime-local box, read in the business's zone → ISO, or null. */
export function localToIso(local: string, tz: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local ?? "");
  if (!m || !validTimeZone(tz)) return null;
  const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  let t = asUtc - offsetMs(asUtc, tz);
  t = asUtc - offsetMs(t, tz);   // second pass settles a daylight-saving edge
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** "Sat, 28 Nov, 10:00 am" in the business's zone. */
export function fmtIn(iso: string, tz: string): string {
  return new Date(iso).toLocaleString("en-IN", { timeZone: validTimeZone(tz) ? tz : LOCALE_DEFAULT.timeZone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

// ── Numbers typed without a country code ─────────────────────────────────────

/** National number length (without the trunk 0) where it is fixed. */
const NATIONAL_LEN: Record<string, number> = { "91": 10, "971": 9, "966": 9, "974": 8, "973": 8, "965": 8, "968": 8, "65": 8, "44": 10, "1": 10 };

/**
 * A number as WhatsApp needs it: country code + national number, digits only.
 * "00…" is an international prefix; a single leading 0 is the domestic trunk
 * prefix (India 0 98765…, UAE 050 123 4567) and is dropped before the
 * business's country code is added. A number that already carries a code is
 * left alone.
 */
export function withCountryCode(raw: string, countryCode: string): string {
  let d = (raw ?? "").replace(/\D/g, "");
  if (!d) return "";
  const cc = (countryCode ?? "").replace(/\D/g, "") || LOCALE_DEFAULT.countryCode;
  if (d.startsWith("00")) return d.slice(2);
  const len = NATIONAL_LEN[cc] ?? 10;
  if (d.startsWith("0") && d.length === len + 1) d = d.slice(1);
  if (d.startsWith("0" + cc) && d.length === cc.length + len + 1) d = d.slice(1);
  if (d.length === len) return cc + d;
  return d;
}

// ── UAE marketing hours ──────────────────────────────────────────────────────
//
// The UAE's telemarketing rules (Cabinet Resolution 56 of 2024) cover marketing
// sent through messaging apps, and limit marketing calls to 9 AM–6 PM. Whether
// that window binds messages too is not settled, so Mindbird WARNS rather than
// blocks: a UAE business sending a promotional message outside 9–6 UAE time is
// told so before it confirms. The window is a safe practice, not a hard rule.

export const UAE_MARKETING_HOURS = { start: 9, end: 18 } as const;

function hourAt(at: Date, tz: string): number {
  const h = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).formatToParts(at).find(p => p.type === "hour")?.value;
  return Number(h);
}

/**
 * The warning for a promotional broadcast from a UAE business that would go out
 * outside 9 AM–6 PM UAE time, or null. Checks the start time when scheduled,
 * the daily window when paced, and now otherwise.
 */
export function uaeMarketingHoursNote(p: {
  locale: BusinessLocale; marketing: boolean; startIso: string | null; window: { start: number; end: number } | null; now?: Date;
}): string | null {
  if (p.locale.countryCode !== "971" || !p.marketing) return null;
  const { start, end } = UAE_MARKETING_HOURS;
  const tz = "Asia/Dubai";
  const msg = "UAE rules on marketing messages: 9 AM to 6 PM UAE time is the safe window. This would go out outside it.";
  if (p.window) return p.window.start < start || p.window.end > end ? msg : null;
  const h = hourAt(p.startIso ? new Date(p.startIso) : (p.now ?? new Date()), tz);
  return h < start || h >= end ? msg : null;
}
