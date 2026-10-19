// Keeping the health page off Meta's rate limiter.
//
// ── What went wrong ────────────────────────────────────────────────────────
//
// runHealthChecks makes five or six Graph calls per WhatsApp channel. With
// twelve channels that is about seventy calls EVERY time somebody opens
// Settings — the page runs them on mount — so a refresh costs another
// seventy. On 16 Oct that tripped Meta's per-WABA limit and most of the page
// went red with "(#80008) There have been too many calls to this WhatsApp
// Business account", which reads as a platform fault rather than as us
// asking too often.
//
// ── Why caching is the right answer and not a shortcut ─────────────────────
//
// These checks answer "is this configured correctly?". A token does not
// expire between two refreshes; a webhook subscription does not come and go
// within a minute. Nearly every one of those seventy calls re-asked a
// question whose answer could not have changed. Ten minutes of cache loses
// nothing a person would notice and removes about 95% of the traffic.
//
// ── Why there is a floor under the manual re-check ─────────────────────────
//
// A "check again" button that bypasses the cache is a button that spends
// seventy API calls per click, which is one of the ways the limit was
// reached in the first place. Force skips a warm cache, not a fresh one.
//
// ── Why the backoff is separate from the cache ─────────────────────────────
//
// They fix different halves. The cache stops the ordinary refresh costing
// anything. The backoff stops an account that is ALREADY throttled being
// called again on the next load — which is what turns a short throttle into
// a long one, because every failed call still counts against it.

/** How long a set of answers stays good. */
export const CACHE_TTL_MS = 10 * 60_000;

/** The shortest gap between two hand-requested runs. */
export const FORCE_FLOOR_MS = 60_000;

/** How long to leave a rate-limited WhatsApp Business account alone. */
export const BACKOFF_MS = 15 * 60_000;

const ms = (iso: string | null | undefined): number => {
  if (!iso) return NaN;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : NaN;
};

/**
 * May we serve what we already have?
 *
 * `force` is a person pressing "check again", so it shortens the window
 * rather than removing it.
 */
/** Ordinary clock jitter between instances. Beyond this, the row is wrong. */
const SKEW_TOLERANCE_MS = 30_000;

export function cacheIsFresh(cachedAt: string | null | undefined, force: boolean): boolean {
  const t = ms(cachedAt);
  if (Number.isNaN(t)) return false;
  const age = Date.now() - t;
  // A timestamp from the future is not fresh, it is wrong.
  //
  // This used to return true for ANY negative age, meaning one skewed clock
  // on a writing instance froze the cache for ever — force included, since
  // force only shortens the window. Nothing would ever repair it, because
  // the write sits below the early return, and sinceWords rendered it as
  // "checked just now" so nothing on screen said why. A few seconds of jitter
  // is tolerated; a year is a broken row and must be re-run over.
  if (age < 0) return -age <= SKEW_TOLERANCE_MS;
  return age < (force ? FORCE_FLOOR_MS : CACHE_TTL_MS);
}

/**
 * Drop accounts whose cool-off has passed.
 *
 * The map was only ever added to, so a settings row grew by one entry for
 * every WABA ever rate-limited and kept them for ever. Harmless to
 * correctness — stillThrottled rejects a past timestamp — but it is
 * unbounded, and a corrupt entry is dropped here rather than carried.
 */
export function prunedThrottles(map: Record<string, string> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [waba, until] of Object.entries(map ?? {})) {
    if (stillThrottled(until)) out[waba] = until;
  }
  return out;
}

/**
 * Is this failure Meta telling us to slow down?
 *
 * Matched on the code with a boundary, so 80009 and an id that merely
 * contains the digits are not mistaken for it.
 */
export function isRateLimited(detail: string | null | undefined): boolean {
  return /(^|[^0-9])80008([^0-9]|$)/.test(String(detail ?? ""));
}

/** When a WABA that just answered #80008 may be called again. */
export const throttleUntil = (): string => new Date(Date.now() + BACKOFF_MS).toISOString();

/** Is this account still inside its cool-off? An unreadable record is not. */
export function stillThrottled(until: string | null | undefined): boolean {
  const t = ms(until);
  return !Number.isNaN(t) && t > Date.now();
}
