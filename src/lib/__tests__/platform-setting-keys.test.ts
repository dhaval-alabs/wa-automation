// A setting is either the platform's or a workspace's — never both.
//
// On 23 Oct Meta blocked the app because health.ts kept platform state (the
// hourly stamp, the every-number cache) in workspace-scoped settings: one copy
// per workspace, so the hourly check ran once per workspace and an unscoped
// read hit two rows and missed its cache every time. The fix moved those keys
// to platformsettings.ts. This keeps them there: a key read or written through
// getPlatformSetting/setPlatformSetting anywhere must not also be used through
// getSetting/setSetting, where it would quietly become per-workspace again.
//
// Asserted against the source, so it fails on the commit that mixes them.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(f => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === "__tests__" || f === "node_modules" ? [] : files(p);
    return /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
}

const SRC = files("src").map(p => ({ p, s: readFileSync(p, "utf8") }));
const keysOf = (re: RegExp) => {
  const out = new Map<string, string[]>();
  for (const { p, s } of SRC) for (const m of s.matchAll(re)) out.set(m[1], [...(out.get(m[1]) ?? []), p]);
  return out;
};

// Literal keys only — a key built at runtime can't be checked this way, and
// the ones that matter here are all literals or module constants.
const platform = keysOf(/(?:get|set)PlatformSetting(?:<[^>]*>)?\(\s*"([^"]+)"/g);
const scoped = keysOf(/\b(?:get|set)Setting(?:<[^>]*>)?\(\s*"([^"]+)"/g);

// Nothing is allowed both ways. alert_phone used to be: the company admin
// saved it with the workspace-scoped setSetting, which only worked because the
// company's row IS the one platformsettings pins. Once the owner moved to their
// own business that let an Analytix Labs admin redirect the platform's alerts,
// and the owner's own save went to a row nothing read (15 Dec 2026).
const ALLOWED_BOTH = new Set<string>([]);

describe("platform settings keys", () => {
  it("finds the platform keys it is meant to guard", () => {
    for (const k of ["health_last_check", "health_alert_state", "cron_last_tick"]) {
      expect(platform.has(k), `${k} should be a platform setting`).toBe(true);
    }
  });

  it("never uses a platform key through the workspace-scoped helpers", () => {
    const mixed = [...platform.keys()].filter(k => scoped.has(k) && !ALLOWED_BOTH.has(k))
      .map(k => `${k}: platform in ${platform.get(k)!.join(", ")}; workspace-scoped in ${scoped.get(k)!.join(", ")}`);
    expect(mixed).toEqual([]);
  });
});
