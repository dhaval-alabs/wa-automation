// Outbound calls that cannot hang forever.
//
// Node's fetch has no default timeout, and 45 of this codebase's 51 outbound
// call sites had none either. A provider that is SLOW rather than down is the
// case that skips the retry logic written for a provider being down: the
// invocation is killed before the code reaches its own error handler, so the
// CRM activity is neither pushed nor queued, and nothing is logged, because
// nothing threw.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { extFetch, TIMEOUT } from "../extfetch";

let seen: { url: string; init?: RequestInit }[] = [];

beforeEach(() => {
  seen = [];
  vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) => {
    seen.push({ url: String(url), init });
    return Promise.resolve(new Response("{}", { status: 200 }));
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("the deadline", () => {
  it("attaches one when the caller did not", async () => {
    await extFetch("https://example.test/x");
    expect(seen[0].init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("leaves the caller's own signal alone", async () => {
    // A caller managing its own abort has already decided. Overriding it would
    // silently break a cancellation the caller is driving.
    const ctrl = new AbortController();
    await extFetch("https://example.test/x", { signal: ctrl.signal });
    expect(seen[0].init?.signal).toBe(ctrl.signal);
  });

  it("keeps every other part of the request untouched", async () => {
    await extFetch("https://example.test/x", {
      method: "POST",
      headers: { Authorization: "Bearer t" },
      body: "hello",
    });
    expect(seen[0].init).toMatchObject({
      method: "POST",
      headers: { Authorization: "Bearer t" },
      body: "hello",
    });
  });

  it("grades the deadline by what the call is", async () => {
    // One number for everything is how a legitimately slow media upload gets
    // cut off mid-flight.
    expect(TIMEOUT.fast).toBeLessThan(TIMEOUT.normal);
    expect(TIMEOUT.normal).toBeLessThan(TIMEOUT.upload);
  });
});

describe("what a timeout looks like to the caller", () => {
  it("rejects, exactly like the network failure it is", async () => {
    // Every call site is already inside a try/catch or a .catch(). Returning
    // something falsy instead would slip past all of them.
    vi.unstubAllGlobals();
    vi.stubGlobal("fetch", (_u: string, init?: RequestInit) =>
      new Promise((_res, rej) => {
        init?.signal?.addEventListener("abort", () => rej(init.signal!.reason));
      }));
    await expect(extFetch("https://example.test/hangs", undefined, 10)).rejects.toThrow();
  });

  it("says it was a timeout, rather than ending with no explanation", async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal("fetch", (_u: string, init?: RequestInit) =>
      new Promise((_res, rej) => {
        init?.signal?.addEventListener("abort", () => rej(init.signal!.reason));
      }));
    await expect(extFetch("https://example.test/hangs", undefined, 10))
      .rejects.toMatchObject({ name: "TimeoutError" });
  });
});

describe("every outbound module goes through it", () => {
  it("leaves no bare fetch( behind in the modules that call other people", async () => {
    // The point of the wrapper is that it is not optional. A new bare fetch in
    // one of these files is a new call that can hang, and it would look
    // completely ordinary in review.
    const { readFileSync } = await import("fs");
    const { join } = await import("path");
    for (const f of ["leadsquared.ts", "whatsapp.ts", "instagram.ts", "messenger.ts", "ads.ts"]) {
      const src = readFileSync(join(__dirname, "..", f), "utf8");
      const bare = src.split("\n").filter(l => /(?<![\w.])fetch\(/.test(l) && !/extFetch\(/.test(l));
      expect(bare, `${f} has a bare fetch(): ${bare.join(" | ")}`).toEqual([]);
    }
  });

  it("found the call sites — the control", () => {
    // Without this, a regex that matches nothing passes the test above.
    const { readFileSync } = require("fs") as typeof import("fs");
    const { join } = require("path") as typeof import("path");
    const src = readFileSync(join(__dirname, "../whatsapp.ts"), "utf8");
    expect((src.match(/extFetch\(/g) ?? []).length).toBeGreaterThanOrEqual(20);
  });
});
