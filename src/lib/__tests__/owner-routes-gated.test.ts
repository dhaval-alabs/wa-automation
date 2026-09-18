// Every /api/owner route must check isPlatformOwner() itself.
//
// The owner layout gates the PAGES, but these routes are addressable directly
// with a cookie and curl — a layout protects only what renders through it. So
// the gate cannot live in one place, and "I added the route and forgot the
// check" is the most ordinary way a cross-tenant endpoint becomes public.
//
// This reads the routes off disk rather than testing them one by one, so a
// route added next month is covered by a test written today. That is the same
// reasoning as auth-routes-reachable.test.ts, which exists because a
// middleware list and the routes on disk drifted apart and locked everybody
// out of the portal.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync } from "fs";
import { join } from "path";

const ROOT = join(__dirname, "../../..");
const OWNER_API = join(ROOT, "src/app/api/owner");

function routeFiles(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) routeFiles(p, acc);
    else if (e.name === "route.ts") acc.push(p);
  }
  return acc;
}

const HANDLERS = /export\s+async\s+function\s+(GET|POST|PATCH|PUT|DELETE)\b/g;

describe("/api/owner routes", () => {
  const files = routeFiles(OWNER_API);

  it("there are owner routes to check — the control for everything below", () => {
    // Without this, an empty directory would make every assertion below vacuous
    // and the file would pass while protecting nothing.
    expect(files.length).toBeGreaterThan(0);
  });

  it("every route calls isPlatformOwner", () => {
    const missing = files
      .filter(f => !readFileSync(f, "utf8").includes("isPlatformOwner"))
      .map(f => f.replace(ROOT + "/", ""));
    expect(missing, [
      "These owner routes never check platform ownership:",
      ...missing.map(f => `  - ${f}`),
      "",
      "Middleware confirms a valid SESSION for /api/owner, which any tenant",
      "admin has. It cannot confirm ownership — it runs on the edge with no",
      "database. Each route must check for itself.",
    ].join("\n")).toEqual([]);
  });

  it("every exported handler is gated, not just the first one in the file", () => {
    // A route with GET and DELETE where only GET checks is the shape that looks
    // fine in review: the file mentions isPlatformOwner, so a grep is satisfied.
    const bad: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      const names = [...src.matchAll(HANDLERS)].map(m => m[1]);
      for (const name of names) {
        const start = src.indexOf(`export async function ${name}`);
        // The next handler, or end of file — the body of this one.
        const rest = names
          .map(n => src.indexOf(`export async function ${n}`))
          .filter(i => i > start);
        const body = src.slice(start, rest.length ? Math.min(...rest) : undefined);
        if (!body.includes("isPlatformOwner")) bad.push(`${f.replace(ROOT + "/", "")} → ${name}`);
      }
    }
    expect(bad, `ungated handlers: ${bad.join(", ")}`).toEqual([]);
  });

  it("the gate is the first thing each handler does", () => {
    // A check that runs after the work has already read another tenant's data
    // is not a gate. This asserts nothing awaits before it.
    const late: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(HANDLERS)) {
        const body = src.slice(m.index!);
        const gate = body.indexOf("isPlatformOwner");
        const firstAwait = body.indexOf("await ");
        if (gate < 0) continue;
        // The gate itself is an await, so the FIRST await must be the gate's.
        if (firstAwait >= 0 && firstAwait < gate - "if (!(".length - 6) {
          late.push(`${f.replace(ROOT + "/", "")} → ${m[1]}`);
        }
      }
    }
    expect(late, `work happens before the gate in: ${late.join(", ")}`).toEqual([]);
  });
});
