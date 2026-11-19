// Platform tables must be reached through serviceDb(), never db().
//
// db() returns a TENANT-CONFINED client inside runAsTenant(). The seven tables
// below have no tenant_id, and RLS is enabled on them with no policy granting
// the `authenticated` role anything — so a confined client sees ZERO rows in
// them. Not an error. Zero rows.
//
// The consequences are specific and none of them look like a database problem:
//
//   wa_webhook_dedup   every inbound message looks unseen, so each one is
//                      processed twice — duplicate replies, duplicate CRM pushes
//   wa_login_attempts  the brute-force counter always reads zero, so throttling
//                      silently stops
//   wa_user_2fa        a second factor looks un-enrolled
//   wa_user_passkeys   a registered passkey looks absent
//   wa_user_recovery   a verified recovery number looks unset
//   tenants            a confined client could otherwise enumerate every other
//                      business on the platform
//   wa_plans           the catalogue reads as empty, so every tier looks unpriced
//   wa_rate_limits     every counter reads zero, so the limiter stops limiting
//                      while still appearing to run — the worst of both
//
// Each would appear only once an entry point opened a tenant context, which is a
// different commit from the one that introduced the call — so the failure and
// its cause would be far apart. Hence a test rather than a comment.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join } from "path";

const ROOT = join(__dirname, "../../..");
const SRC = join(ROOT, "src");

const PLATFORM_TABLES = [
  "wa_webhook_dedup",
  "wa_login_attempts",
  "wa_user_2fa",
  "wa_user_passkeys",
  "wa_user_recovery",
  "tenants",
  "wa_plans",
  "wa_addons",
  "tenant_audit",
  "wa_rate_limits",
];

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e === "__tests__") continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) sourceFiles(p, acc);
    else if (/\.tsx?$/.test(e)) acc.push(p);
  }
  return acc;
}

describe("platform tables", () => {
  const files = sourceFiles(SRC);

  it("there are source files to scan — the control", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it("are never read through the tenant-confined db()", () => {
    const offenders: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      for (const t of PLATFORM_TABLES) {
        // `db().from("x")` but not `serviceDb().from("x")`. The negative
        // lookbehind is what distinguishes them, since serviceDb ends in "db".
        const re = new RegExp(String.raw`(?<!service)\bdb\(\)\s*\.from\(["']${t}["']\)`, "g");
        for (const _ of src.matchAll(re)) offenders.push(`${f.replace(ROOT + "/", "")} → ${t}`);
      }
    }
    expect(offenders, [
      "These platform tables are reached through db(), which is tenant-confined",
      "inside runAsTenant() and would see zero rows in them:",
      ...offenders.map(o => `  - ${o}`),
      "",
      "Use serviceDb() instead. If the table SHOULD be tenant-scoped, give it a",
      "tenant_id and an RLS policy rather than reaching it with db().",
    ].join("\n")).toEqual([]);
  });

  it("the list here matches the one the tenancy guard calls platform-level", async () => {
    // Two lists naming the same seven tables will drift. This fails when they do,
    // rather than leaving one of them quietly wrong.
    const guard = readFileSync(join(SRC, "lib/__tests__/tenant-coverage.test.ts"), "utf8");
    const named = [...guard.matchAll(/^\s{2}([a-z_][a-z0-9_]*):\s/gm)].map(m => m[1]);
    expect(new Set(named)).toEqual(new Set(PLATFORM_TABLES));
  });
});
