// Every public entry point must decide which tenant its work belongs to.
//
// These routes are the ones with NO authenticated caller: a webhook signed by
// Meta, a website widget holding only a site key, a cron ping. Nothing about
// the request carries a tenant, so each one has to resolve it from the channel
// the event arrived on and open a context — otherwise db() falls back to the
// service client, reads return every tenant's rows, and writes are attributed
// by a column default that currently answers "the company" for everyone.
//
// The important half of this test is the DIRECTORY SCAN. Wiring the five that
// exist today is a one-off; the failure mode is the sixth webhook, added months
// from now by someone who has never read tenantcontext.ts and whose route works
// perfectly in every test because there is only one tenant to get wrong. That
// route appears here as a failure the day it is committed.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join } from "path";

const API = join(__dirname, "../../app/api");

// Directories whose routes are reached WITHOUT a portal session.
const CLAIMLESS_DIRS = ["webhooks", "widget", "cron"];

// Routes exempt from opening a context, each with the reason. A route belongs
// here only when it touches no tenant data at all, or when it handles many
// tenants' rows in one pass and therefore scopes per row instead.
const EXEMPT: Record<string, string> = {
  "widget/[siteKey]/loader.js/route.ts":
    "serves the widget JavaScript; reads the channel to embed the site key and writes nothing",
  "webhooks/resend/route.ts":
    "updates wa_email_log, a PLATFORM table with RLS on and no policy (like wa_login_attempts). " +
    "There is no tenant to resolve: the event carries only a provider message id, and much of the " +
    "mail it describes — login codes, verification — belongs to no tenant at all. A tenant-confined " +
    "client would see zero rows here and silently apply nothing.",
};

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

const claimless = CLAIMLESS_DIRS.flatMap(routesUnder);
const source = (rel: string) => readFileSync(join(API, rel), "utf8");

// A route "opens a context" if it calls the switch-guarded wrapper or the raw
// one. Matching the call, not the import, so an unused import cannot satisfy it.
const OPENS = /\b(withTenantIfEnabled|runAsTenant)\s*\(/;

describe("claimless entry points", () => {
  it("there are entry points to check — the control", () => {
    // Without this, deleting the api directory would make every assertion pass.
    expect(claimless.length).toBeGreaterThanOrEqual(7);
  });

  it("every one either opens a tenant context or is exempt with a reason", () => {
    const unwired = claimless
      .filter(r => !(r in EXEMPT))
      .filter(r => !OPENS.test(source(r)));

    expect(unwired, [
      "These entry points have no authenticated caller and never resolve a tenant:",
      ...unwired.map(r => `  - api/${r}`),
      "",
      "Every db() call they make will use the SERVICE client, which bypasses RLS:",
      "reads return every tenant's rows and writes are attributed by the column",
      "default rather than by whose event this was. Nothing detects it — the route",
      "works, and it works for the wrong tenant.",
      "",
      "Resolve the tenant from the channel the event arrived on and wrap the work:",
      "  const channel = await getChannelBy…(id);   // unscoped: this IS the lookup",
      "  return withTenantIfEnabled(channel.tenantId, async () => { … });",
      "",
      "If the route genuinely handles no tenant data, or sweeps many tenants and",
      "scopes per row, add it to EXEMPT in this test with the reason.",
    ].join("\n")).toEqual([]);
  });

  it("no exemption names a route that no longer exists", () => {
    // A stale exemption is worse than none: it silently excuses a path that was
    // moved or rewritten, and reads as though somebody checked it.
    const stale = Object.keys(EXEMPT).filter(r => !claimless.includes(r));
    expect(stale, `EXEMPT lists routes that are not there: ${stale.join(", ")}`).toEqual([]);
  });

  it("resolves the tenant from the channel, not from a hardcoded constant", () => {
    // Scoping a channel-bearing route to COMPANY_TENANT_ID would pass the test
    // above while confining every tenant's traffic to the company. Only the
    // LeadSquared route may do that, because its auth secret is global and the
    // company is provably the only business that can reach it.
    const CONSTANT_OK = new Set(["webhooks/leadsquared/route.ts"]);
    const offenders = claimless
      .filter(r => !(r in EXEMPT) && !CONSTANT_OK.has(r))
      .filter(r => {
        const s = source(r);
        return OPENS.test(s) && /withTenantIfEnabled\(\s*COMPANY_TENANT_ID/.test(s);
      });

    expect(offenders, [
      "These routes pin their tenant to the company constant:",
      ...offenders.map(r => `  - api/${r}`),
      "",
      "The event arrived on a channel, and the channel knows its tenant. Pinning",
      "the constant means a second tenant's inbound messages would be written as",
      "company data and their replies read from company rows.",
    ].join("\n")).toEqual([]);
  });
});
