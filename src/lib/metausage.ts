// Meta's application-level rate limit, watched from the responses we already get.
//
// On 23 Oct the app reached 100% of that limit and Meta blocked it, after a
// week at 60–95% with nothing in the portal saying so (health.ts was running
// once per workspace per hour, and the owner console's cache never hit). The
// limit is 200 calls × daily active users per rolling hour — a few hundred for
// an app that works through system users — and it is shared by every
// workspace connected through the app. See docs/meta-rate-limits.md.
//
// Meta reports the figure itself, as the X-App-Usage header, on every response
// that counts toward it. instrumentation.ts hands every Meta response here, so
// watching costs no calls and covers call sites nobody remembered to wire up.
// The reading is:
//
//   • kept in memory for this instance, and written to a platform setting at
//     most once a minute — or at once when it crosses the pause line, so every
//     instance learns of it;
//   • surfaced as a health check, which alerts like any other failing check;
//   • the gate for background Meta work (metaBackgroundAllowed): at PAUSE_AT
//     the work nobody is waiting on stops, so customer messages keep the
//     headroom. health.ts's number checks use it; any new background job that
//     calls Meta should too.
//
// A reading over an hour old is treated as unknown. The limit is a rolling
// hour, so whatever it said has drained since.

import { getPlatformSetting, setPlatformSetting } from "./platformsettings";

export const WARN_AT = 60;
export const PAUSE_AT = 85;
const KEY = "meta_app_usage";
const PERSIST_EVERY_MS = 60_000;
const STALE_MS = 60 * 60_000;
const META_HOSTS = new Set(["graph.facebook.com", "graph.instagram.com"]);

export interface MetaUsage { pct: number; at: string }

let latest: MetaUsage | null = null;
let lastPersistAt = 0;
let lastPersistedPct = -1;

/** Highest of call_count / total_time / total_cputime, or null when the response did not count. */
export function parseUsage(headers: Headers): number | null {
  const raw = headers.get("x-app-usage");
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as Record<string, unknown>;
    const nums = ["call_count", "total_time", "total_cputime"].map(k => Number(j[k])).filter(Number.isFinite);
    return nums.length ? Math.max(...nums) : null;
  } catch {
    return null;
  }
}

/** Called for every server-side fetch response. Never throws. */
export function observeMetaResponse(url: string | URL, res: Pick<Response, "headers">, now = Date.now()): void {
  try {
    if (!META_HOSTS.has(new URL(String(url)).hostname)) return;
    const pct = res.headers ? parseUsage(res.headers) : null;
    if (pct === null) return;
    latest = { pct, at: new Date(now).toISOString() };
    const crossed = (pct >= PAUSE_AT) !== (lastPersistedPct >= PAUSE_AT);
    if (crossed || now - lastPersistAt >= PERSIST_EVERY_MS) {
      lastPersistAt = now;
      lastPersistedPct = pct;
      void setPlatformSetting(KEY, latest).catch(() => undefined);
    }
  } catch { /* observing must never affect the call it observes */ }
}

/** The freshest reading this instance or any other has seen, or null if none in the last hour. */
export async function metaAppUsage(now = Date.now()): Promise<MetaUsage | null> {
  const stored = await getPlatformSetting<MetaUsage | null>(KEY, null).catch(() => null);
  const fresher = [latest, stored]
    .filter((u): u is MetaUsage => !!u && Number.isFinite(Date.parse(u.at)) && now - Date.parse(u.at) < STALE_MS)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return fresher[0] ?? null;
}

/** False once the app is at PAUSE_AT: background Meta work should wait. */
export async function metaBackgroundAllowed(now = Date.now()): Promise<boolean> {
  const u = await metaAppUsage(now);
  return !u || u.pct < PAUSE_AT;
}

/** Tests only. */
export function _resetMetaUsage(): void {
  latest = null; lastPersistAt = 0; lastPersistedPct = -1;
}

/**
 * Wrap the server's fetch so every Meta response passes through
 * observeMetaResponse. Called once from instrumentation.ts. Reads headers
 * only, after the response is back, and swallows its own errors: it cannot
 * change, delay or fail a call.
 */
export function installMetaObserver(): void {
  const original = globalThis.fetch as typeof fetch & { __metaObserved?: boolean };
  if (original.__metaObserved) return;
  const observed = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await original(input, init);
    try {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("graph.facebook.com") || url.includes("graph.instagram.com")) observeMetaResponse(url, res);
    } catch { /* never let observing affect the call */ }
    return res;
  }) as typeof fetch & { __metaObserved?: boolean };
  observed.__metaObserved = true;
  globalThis.fetch = observed;
}
