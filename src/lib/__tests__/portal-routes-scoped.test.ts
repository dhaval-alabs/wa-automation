// Every portal route must be confined to the caller's tenant.
//
// This is the boundary that decides whether one customer can see another's
// messages. The database refuses cross-tenant reads (0085), but only for a
// connection that carries a tenant claim — and a portal request carries one
// only if the route opened a context. A route that does not is not slightly
// wrong: it runs on the service client, which bypasses RLS entirely, and
// returns every tenant's rows while looking completely normal.
//
// It cannot be caught any other way. With one tenant a scoped route and an
// unscoped route return identical results, so no functional test, no manual
// check and no amount of using the product will reveal the difference. It shows
// up the day a second customer signs in, as their data appearing in yours.
//
// Hence a test that simply counts. Every handler exported from an admin route
// is wrapped, or this fails and names the file.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join } from "path";

const API = join(__dirname, "../../app/api");
const METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE", "HEAD", "OPTIONS"];

function routesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    const abs = join(API, rel);
    let entries: string[];
    try { entries = readdirSync(abs); } catch { return; }
    for (const e of entries) {
      const child = rel ? `${rel}/${e}` : e;
      if (statSync(join(API, child)).isDirectory()) walk(child);
      else if (e === "route.ts") out.push(child);
    }
  };
  walk(dir);
  return out.sort();
}

// Every route that touches tenant data. "admin" is the portal; the rest are
// machine-facing integration endpoints, each gated by ONE global env secret
// (BROADCAST_API_KEY, CRM_API_KEY, OTP_API_SECRET) — so they are single-tenant
// by construction and scope to the company. They are checked here too because
// the failure is identical: an unwrapped handler runs on the service client.
const SCOPED_DIRS = ["admin", "broadcast", "contacts", "events", "llm", "otp", "crm", "upload"];
const adminRoutes = SCOPED_DIRS.flatMap(routesUnder);
const source = (rel: string) => readFileSync(join(API, rel), "utf8");

// `export const GET = scoped(async (…)` — wrapped.
const WRAPPED = new RegExp(String.raw`export const (${METHODS.join("|")})\s*=\s*(?:scoped|companyScoped|keyScoped)\(`, "g");
// `export async function GET(` — the unwrapped shape.
const BARE = new RegExp(String.raw`export async function (${METHODS.join("|")})\s*\(`, "g");

describe("portal routes", () => {
  it("there are admin routes to check — the control", () => {
    // Without this a broken path would find nothing and pass everything.
    expect(adminRoutes.length).toBeGreaterThan(120);
  });

  it("every exported handler is confined to the caller's tenant", () => {
    const bare: string[] = [];
    for (const r of adminRoutes) {
      const src = source(r);
      for (const m of src.matchAll(BARE)) bare.push(`api/${r} → ${m[1]}`);
    }

    expect(bare, [
      "These portal handlers never open a tenant context:",
      ...bare.map(b => `  - ${b}`),
      "",
      "Every db() call they make runs on the SERVICE client, which bypasses",
      "RLS. They return every tenant's rows, and with one tenant that is",
      "indistinguishable from correct — which is why this is a test and not",
      "something anyone would notice.",
      "",
      "Wrap the handler:",
      '  import { scoped } from "@/lib/routescope";',
      "  export const GET = scoped(async (req: Request) => { … });",
    ].join("\n")).toEqual([]);
  });

  it("the wrapping is real — every route file that has handlers imports it", () => {
    // A file could satisfy the test above by having no handlers at all. This
    // checks the other direction: handlers exist, and they are wrapped.
    const missing: string[] = [];
    let total = 0;
    for (const r of adminRoutes) {
      const src = source(r);
      const n = [...src.matchAll(WRAPPED)].length;
      total += n;
      if (n > 0 && !src.includes('from "@/lib/routescope"')) missing.push(`api/${r}`);
    }
    expect(missing, `these use scoped() without importing it: ${missing.join(", ")}`).toEqual([]);
    expect(total, "no wrapped handlers found at all — the regex is probably wrong").toBeGreaterThan(190);
  });

  it("SIGNUP is deliberately NOT scoped", () => {
    // The request that CREATES a tenant cannot be confined to one: there is no
    // tenant until it has run. Wrapping it would look like a consistency fix
    // and would attribute the new business's first admin to whichever tenant
    // the wrapper resolved — in practice the company, via the column default.
    const wrongly = routesUnder("signup").filter(r => /\bscoped\(/.test(source(r)));
    expect(wrongly, [
      "These signup routes are tenant-scoped:",
      ...wrongly.map(w => `  - api/${w}`),
      "",
      "Signup creates the tenant. There is nothing to confine it to, and the",
      "writes it makes name their tenant explicitly.",
    ].join("\n")).toEqual([]);
  });

  it("the owner check still catches a genuinely scoped route — the control", () => {
    // This check was loosened so a comment could not trip it. That is exactly
    // the change that can quietly disable a guard, so the matcher is exercised
    // against both shapes here rather than trusted.
    const re = () => new RegExp(WRAPPED.source);
    expect(re().test('export const GET = scoped(async () => {});')).toBe(true);
    expect(re().test('export const POST = companyScoped(async () => {});')).toBe(true);
    expect(re().test('export const POST = keyScoped("broadcast", async () => {});')).toBe(true);
    expect(re().test('// Deliberately NOT wrapped in scoped() — owner routes are cross-tenant.')).toBe(false);
  });

  it("OWNER routes are deliberately NOT scoped", () => {
    // The owner board is cross-tenant by purpose: it reads every tenant's
    // stats through db(). Confining those reads to the owner's own tenant
    // would empty the screen, so scoping an owner route is a bug in the
    // opposite direction and is worth failing on.
    // Matched on the WRAPPED shape, not on the substring "scoped(". The loose
    // version could not tell code from prose, so an owner route whose comment
    // explained WHY it is not scoped failed this check — which trains people to
    // stop explaining. Same regex the positive check above uses, so there is one
    // definition of "wrapped" rather than two that can drift.
    const wrongly: string[] = [];
    for (const r of routesUnder("owner")) {
      if (new RegExp(WRAPPED.source).test(source(r))) wrongly.push(`api/${r}`);
    }
    expect(wrongly, [
      "These owner routes are tenant-scoped:",
      ...wrongly.map(w => `  - ${w}`),
      "",
      "The owner board reads across tenants. Confined to the owner's own",
      "tenant it would show one row and report the platform as nearly empty.",
    ].join("\n")).toEqual([]);
  });
});
