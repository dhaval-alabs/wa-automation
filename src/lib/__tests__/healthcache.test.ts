// Not asking Meta the same question seventy times an hour.
//
// runHealthChecks makes 5-6 Graph calls per WhatsApp channel. With twelve
// channels that is ~70 calls EVERY time somebody opens Settings, and the
// page calls it on mount — so a refresh costs another seventy. On 16 Oct
// that tripped Meta's per-WABA limit and half the page went red with
// "(#80008) There have been too many calls to this WhatsApp Business
// account".
//
// The answers change on the timescale of days: a token does not expire
// between two refreshes and a webhook subscription does not come and go. So
// the calls were nearly all waste.
//
// Two rules here, and they solve different halves. The CACHE stops the
// ordinary refresh costing anything. The BACKOFF stops a WABA that is
// already rate-limited from being called again on the next page load, which
// is what turns a short throttle into a long one.
import { describe, it, expect } from "vitest";
import {
  CACHE_TTL_MS, FORCE_FLOOR_MS, BACKOFF_MS,
  cacheIsFresh, isRateLimited, throttleUntil, stillThrottled, prunedThrottles,
} from "../healthcache";

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

describe("when a cached answer is good enough", () => {
  it("serves a recent one", () => {
    expect(cacheIsFresh(ago(60_000), false)).toBe(true);
  });

  it("re-runs once it is stale", () => {
    expect(cacheIsFresh(ago(CACHE_TTL_MS + 1000), false)).toBe(false);
  });

  it("re-runs when there is nothing cached", () => {
    expect(cacheIsFresh(null, false)).toBe(false);
    expect(cacheIsFresh("not a date", false)).toBe(false);
  });
});

describe("asking for a fresh check by hand", () => {
  it("bypasses a cache that is merely warm", () => {
    expect(cacheIsFresh(ago(5 * 60_000), true)).toBe(false);
  });

  it("still refuses to re-run seconds after the last one", () => {
    // Otherwise the re-check button is a way to spend seventy API calls per
    // click, which is exactly how the limit was reached.
    expect(cacheIsFresh(ago(5_000), true)).toBe(true);
    expect(FORCE_FLOOR_MS).toBeGreaterThan(0);
  });

  it("allows one past the floor", () => {
    expect(cacheIsFresh(ago(FORCE_FLOOR_MS + 1000), true)).toBe(false);
  });
});

describe("recognising Meta's throttle", () => {
  it("spots #80008 in a detail string", () => {
    expect(isRateLimited("HTTP 400: (#80008) There have been too many calls to this WhatsApp Business account.")).toBe(true);
  });

  it("spots it when only the code is present", () => {
    expect(isRateLimited("error 80008")).toBe(true);
  });

  it("does not mistake an ordinary failure for it", () => {
    for (const d of ["(#132001) Template name does not exist", "HTTP 401 invalid token", "", "80009", "1800081"]) {
      expect(isRateLimited(d), d).toBe(false);
    }
  });
});

describe("leaving a throttled account alone", () => {
  it("holds off for the backoff window", () => {
    const until = throttleUntil();
    expect(stillThrottled(until)).toBe(true);
    expect(Date.parse(until) - Date.now()).toBeGreaterThan(BACKOFF_MS - 5_000);
  });

  it("resumes once the window passes", () => {
    expect(stillThrottled(new Date(Date.now() - 1000).toISOString())).toBe(false);
  });

  it("treats an absent or unreadable record as not throttled", () => {
    expect(stillThrottled(undefined)).toBe(false);
    expect(stillThrottled("whenever")).toBe(false);
  });
});

// QA, 19 Oct — a timestamp in the future froze the cache permanently.
//
// `if (age < 0) return true` was written as "a clock skew is not a reason to
// re-run". It also meant any `at` in the future was fresh for ever, force
// included, and sinceWords rendered it as "checked just now" so the screen
// gave no hint. Nothing rewrites the row, because the write sits below the
// early return — so one skewed clock on a writing instance would stop health
// checks and hourly alerting for good.
describe("a cached timestamp from the future", () => {
  const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();

  it("is treated as stale, not as eternally fresh", () => {
    expect(cacheIsFresh(ahead(365 * 86400_000), false)).toBe(false);
  });

  it("cannot be forced past either", () => {
    expect(cacheIsFresh(ahead(365 * 86400_000), true)).toBe(false);
  });

  it("still tolerates a second or two of ordinary clock jitter", () => {
    // Refusing the cache on every tiny skew would undo the whole point.
    expect(cacheIsFresh(ahead(2_000), false)).toBe(true);
  });
});

// QA #18 — the backoff map only ever grew.
describe("pruning the rate-limit record", () => {
  it("drops accounts whose cool-off has passed", () => {
    const past = new Date(Date.now() - 999 * 3600_000).toISOString();
    const live = new Date(Date.now() + 60_000).toISOString();
    expect(prunedThrottles({ old1: past, old2: past, current: live })).toEqual({ current: live });
  });

  it("survives a corrupt entry rather than throwing", () => {
    expect(prunedThrottles({ bad: "whenever" })).toEqual({});
  });

  it("handles an absent map", () => {
    expect(prunedThrottles(undefined)).toEqual({});
  });
});
