// Outbound HTTP to somebody else's server, with a deadline.
//
// ── Why this exists ─────────────────────────────────────────────────────────
//
// Node's fetch has no default timeout. A socket that opens and then goes quiet
// does not fail — it waits, and the caller waits with it, until the platform
// kills the whole invocation.
//
// That is a different and worse problem here than it is in a long-running
// server, because of where these calls sit. The inbound webhook pushes the
// CRM activity from inside after(), which runs once the customer's reply has
// already been sent: a hung LeadSquared socket therefore costs nothing the
// customer can see, and quietly holds a serverless invocation open until it is
// killed — taking the unfinished work with it. The activity is not pushed, and
// because the code never reached its own error handler, it is not queued for
// retry either. The timeline entry is simply gone, and the logs say nothing,
// because nothing threw.
//
// The same shape applies to the cron drains and to every Graph call: a
// provider that is slow rather than down is the case that skips the retry
// logic written to handle a provider being down.
//
// The codebase already knew this in one place — findLeadId carries
// `AbortSignal.timeout(8000)` with the comment "a hung LSQ socket must not
// stall webhooks/cron". This is that decision applied everywhere instead of
// once.
//
// ── Choosing a number ───────────────────────────────────────────────────────
//
// Too short is its own outage: a legitimately slow template list or a large
// media upload cut off mid-flight fails work that would have succeeded. So the
// defaults are generous and graded by what the call actually is, rather than
// one number applied to everything.
//
// A caller that passes its own `signal` is left alone — it has already decided,
// and overriding that would silently break an abort the caller is managing.

export const TIMEOUT = {
  /** A cheap lookup that the caller is waiting on. */
  fast: 8_000,
  /** The default: a send, a read, an API write. */
  normal: 20_000,
  /** Media bytes on the wire, where slow is normal rather than broken. */
  upload: 60_000,
} as const;

/**
 * fetch() that cannot hang forever.
 *
 * Identical to fetch in every other respect, including that it rejects rather
 * than returning a falsy value — every call site here is already inside a
 * try/catch or a .catch(), and a timeout should look to them exactly like the
 * network failure it is. The only visible difference is the error: "The
 * operation was aborted due to timeout" instead of an invocation that ends
 * with no explanation at all.
 */
export function extFetch(url: string | URL, init?: RequestInit, ms: number = TIMEOUT.normal): Promise<Response> {
  if (init?.signal) return fetch(url, init);
  return fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
}
