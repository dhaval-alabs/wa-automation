// A module-level cache in a file that reads tenant data is a cross-tenant leak.
//
// This is the quietest way multi-tenancy goes wrong. A `let cache` holding a
// value fetched through db() is perfectly correct while there is one business,
// and becomes a leak the moment there are two: whichever tenant warms it serves
// its answer to everybody else until the TTL expires. Nothing about the code
// looks wrong, no error is raised, and the value returned is a real value — just
// somebody else's.
//
// Three of these survived the portal being scoped, and none was found by
// reading the tenancy code, because none of them is in it: the WhatsApp daily
// cap override, the Meta messaging limits, and the LeadSquared pause switch.
// All three read tenant-scoped settings and cached them globally.
//
// So this test looks for the shape rather than the intent: a file that calls
// db() and also holds module-level mutable state that looks like a cache.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join } from "path";

const LIB = join(__dirname, "..");

function libFiles(dir = LIB, acc: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    if (e === "__tests__") continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) libFiles(p, acc);
    else if (e.endsWith(".ts")) acc.push(p);
  }
  return acc;
}

// Caches that are correct as they are, each with the reason.
const ALLOWED: Record<string, string> = {
  "tenantdb.ts": "the per-tenant client cache — keyed BY tenant id, which is the thing being cached",
  "tenantsecrets.ts": "keyed by `${tenantId}:${key}`",
  "tenantcache.ts": "the helper itself",
  "genai.ts": "keyed by the resolved API key, so a tenant with their own gets their own client",
  "supabase.ts": "the service client — one per process is the point, and it is never tenant-confined",
  "store.ts": "pageAll's column-support probe caches a SCHEMA fact (whether a column exists), identical for every tenant",
  "whatsapp.ts": "templateListCache holds Meta's approved template definitions (fetched from Graph, not db()), keyed by WABA id — a WABA belongs to exactly one tenant, so the key IS the tenant-confining dimension",
};

// Module-level MUTABLE state whose name suggests a cache. A `const X = 0.92`
// named CACHE_SIMILARITY is a threshold, not a cache, so the initializer has to
// look like storage: a reassignable `let`, or a Map/Set built once and filled.
const CACHE_DECL = new RegExp(
  [
    String.raw`^let\s+([A-Za-z_]*(?:cache|Cache|CACHE|memo|Memo)[A-Za-z_]*)\s*[:=]`,
    String.raw`^const\s+([A-Za-z_]*(?:cache|Cache|CACHE|memo|Memo)[A-Za-z_]*)\s*=\s*new\s+(?:Map|WeakMap|Set)\b`,
  ].join("|"),
  "gm",
);

describe("module-level caches", () => {
  const files = libFiles();

  it("there are lib files to scan — the control", () => {
    expect(files.length).toBeGreaterThan(30);
  });

  it("no file that reads tenant data caches it for the whole process", () => {
    const offenders: string[] = [];
    for (const f of files) {
      const name = f.slice(LIB.length + 1);
      const base = name.split("/").pop()!;
      if (base in ALLOWED) continue;

      const src = readFileSync(f, "utf8");
      // Only files that actually read through the tenant-confined client can
      // leak tenant data. serviceDb() is platform-level by definition.
      if (!/(?<!service)\bdb\(\)/.test(src)) continue;

      for (const m of src.matchAll(CACHE_DECL)) {
        // tenantCache() is the approved form.
        const line = src.slice(m.index!, src.indexOf("\n", m.index!));
        if (line.includes("tenantCache")) continue;
        offenders.push(`${name} → ${m[1] ?? m[2]}`);
      }
    }

    expect(offenders, [
      "These modules read tenant data through db() and cache it for the whole",
      "process:",
      ...offenders.map(o => `  - ${o}`),
      "",
      "With one tenant that is correct. With two, whichever tenant warms the",
      "cache serves its value to every other tenant until the TTL expires —",
      "a real value, belonging to somebody else, with nothing logged.",
      "",
      "Use the per-tenant helper:",
      '  import { tenantCache } from "./tenantcache";',
      "  const thing = tenantCache<Shape>(30_000);",
      "  const hit = thing.get(); if (hit !== undefined) return hit;",
      "  return thing.set(await read());",
      "",
      "If the cached value is genuinely identical for every tenant — a schema",
      "fact, a process-wide client — add the file to ALLOWED with the reason.",
    ].join("\n")).toEqual([]);
  });

  it("no exemption names a file that no longer exists", () => {
    const present = new Set(files.map(f => f.split("/").pop()!));
    const stale = Object.keys(ALLOWED).filter(f => !present.has(f));
    expect(stale, `ALLOWED excuses files that are gone: ${stale.join(", ")}`).toEqual([]);
  });
});
