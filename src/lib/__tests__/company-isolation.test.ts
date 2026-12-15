// The company's own screens must show the company's rows and nobody else's.
//
// 9 Dec 2026: Analytix Labs → Settings → Team listed MindBird.in's and Alabs AI
// Pvt Ltd's people. Two causes:
//   1. the Team route showed every business's staff to the platform owner,
//      inside a business's own workspace (the 2FA list had the same exception
//      and was fixed by moving the cross-business view to Owner → Security);
//   2. the company ran on the unconfined service client by design, so ANY
//      company query that forgot its own tenant filter read every business.
//      With the isolation switch off, so did every other business's.
//
// The fix for 2 is in db() itself: inside any business's context it scopes
// every query on a business-owned table to that business, and refuses a write
// that names another one. These tests use the REAL client library and read
// the request it would send, so no network is involved and nothing is mocked
// between db() and the wire.
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";

const sent: { method: string; url: URL; body: unknown }[] = [];

beforeAll(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://db.invalid");
  vi.stubEnv("SUPABASE_SERVICE_KEY", "service-key-for-tests");
  vi.stubEnv("MINDBIRD_TENANT_DB", "");
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    sent.push({ method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  });
});
afterAll(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function lastRequestOf<T>(fn: () => Promise<T>) {
  sent.length = 0;
  await fn();
  return sent[sent.length - 1];
}

describe("db() inside a business's context", async () => {
  // Loading tenantcontext registers the resolvers db() consults (server only).
  await import("../tenantcontext");
  const { db } = await import("../supabase");
  const { callerStore, tenantStore, runUnscoped } = await import("../tenantstore");
  const { serviceDb } = await import("../supabase");

  it("the company's Team list asks for the company's people only (isolation switch off)", async () => {
    const { listUsers } = await import("../team");
    const r = await lastRequestOf(() => callerStore.run(COMPANY, () => listUsers()));
    expect(r.url.pathname).toBe("/rest/v1/wa_users");
    expect(r.url.searchParams.getAll("tenant_id")).toContain(`eq.${COMPANY}`);
  });

  it("the company's Team list asks for the company's people only (isolation switch on)", async () => {
    const { listUsers } = await import("../team");
    const r = await lastRequestOf(() => tenantStore.run({ tenantId: COMPANY, client: serviceDb() }, () => listUsers()));
    expect(r.url.searchParams.getAll("tenant_id")).toContain(`eq.${COMPANY}`);
  });

  it("another business is scoped to itself, not to the company", async () => {
    const r = await lastRequestOf(() => callerStore.run(B, async () => { await db().from("contacts").select("*"); }));
    expect(r.url.searchParams.getAll("tenant_id")).toEqual([`eq.${B}`]);
  });

  it("updates and deletes are scoped too", async () => {
    const u = await lastRequestOf(() => callerStore.run(COMPANY, async () => { await db().from("wa_channels").update({ name: "x" }).eq("id", "c1"); }));
    expect(u.method).toBe("PATCH");
    expect(u.url.searchParams.getAll("tenant_id")).toContain(`eq.${COMPANY}`);
    const d = await lastRequestOf(() => callerStore.run(COMPANY, async () => { await db().from("wa_channels").delete().eq("id", "c1"); }));
    expect(d.method).toBe("DELETE");
    expect(d.url.searchParams.getAll("tenant_id")).toContain(`eq.${COMPANY}`);
  });

  it("a new row is filed under the business doing the work", async () => {
    const r = await lastRequestOf(() => callerStore.run(B, async () => { await db().from("wa_quick_replies").insert({ label: "Hi" }); }));
    expect(r.body).toEqual({ label: "Hi", tenant_id: B });
    const many = await lastRequestOf(() => callerStore.run(B, async () => { await db().from("wa_quick_replies").upsert([{ label: "a" }, { label: "b", tenant_id: B }]); }));
    expect(many.body).toEqual([{ label: "a", tenant_id: B }, { label: "b", tenant_id: B }]);
  });

  it("a write naming ANOTHER business is refused before it is sent", async () => {
    sent.length = 0;
    expect(() => callerStore.run(COMPANY, () => db().from("wa_users").insert({ email: "x@y.z", tenant_id: B }))).toThrow(/another business/i);
    expect(() => callerStore.run(COMPANY, () => db().from("wa_users").update({ tenant_id: B }))).toThrow(/another business/i);
    expect(() => callerStore.run(COMPANY, () => db().from("wa_users").upsert([{ email: "a" }, { email: "b", tenant_id: B }]))).toThrow(/another business/i);
    expect(sent).toHaveLength(0);
  });

  it("platform tables with no business column are left alone", async () => {
    const r = await lastRequestOf(() => callerStore.run(COMPANY, async () => { await db().from("wa_login_attempts").select("*"); }));
    expect(r.url.searchParams.has("tenant_id")).toBe(false);
  });

  it("outside any business (cron housekeeping, owner console, sign-in) nothing is added", async () => {
    const r = await lastRequestOf(async () => { await db().from("wa_users").select("*"); });
    expect(r.url.searchParams.has("tenant_id")).toBe(false);
  });

  it("runUnscoped is the one named way out, and a business opened inside it is scoped again", async () => {
    const out = await lastRequestOf(() => callerStore.run(COMPANY, () => runUnscoped(async () => { await db().from("wa_users").select("*"); })));
    expect(out.url.searchParams.has("tenant_id")).toBe(false);
    const back = await lastRequestOf(() => callerStore.run(COMPANY, () => runUnscoped(() => callerStore.run(B, async () => { await db().from("wa_users").select("*"); }))));
    expect(back.url.searchParams.getAll("tenant_id")).toEqual([`eq.${B}`]);
  });

  it("serviceDb() is never scoped — it is the explicit, greppable cross-business client", async () => {
    const r = await lastRequestOf(() => callerStore.run(COMPANY, async () => { await serviceDb().from("wa_users").select("*"); }));
    expect(r.url.searchParams.has("tenant_id")).toBe(false);
  });
});

describe("the Team screen", () => {
  const route = readFileSync("src/app/api/admin/team/route.ts", "utf8");
  const get = route.slice(route.indexOf("export const GET"), route.indexOf("export const POST"));

  it("shows the workspace's own people, the platform owner included", () => {
    // The owner's every-account view is Owner → Security, as for the 2FA list.
    expect(get).not.toMatch(/isPlatformOwner\(\)\)\s*\?\s*all/);
    expect(get).toMatch(/\.filter\(u => u\.tenantId === me\?\.tenantId\)/);
  });
});

describe("the owner's account is shown to the owner's own business", () => {
  it("not to Analytix Labs, which has been a customer since 9 Dec 2026", () => {
    for (const f of ["src/app/api/admin/team/route.ts", "src/app/api/admin/team/members/route.ts", "src/app/api/admin/2fa/route.ts"]) {
      const s = readFileSync(f, "utf8");
      expect(s, f).not.toMatch(/me\?\.tenantId === COMPANY_TENANT_ID/);
      expect(s, f).toMatch(/me\?\.tenantId === ownerTenantId\(\)/);
    }
  });
});

describe("every table the code touches is classified", () => {
  it("as business-owned (scoped by db()) or platform-wide (left alone)", async () => {
    const { BUSINESS_TABLES, PLATFORM_TABLES } = await import("../scopedclient");
    const files: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) { if (f !== "__tests__") walk(p); } else if (/\.(ts|tsx)$/.test(f)) files.push(p); } };
    walk("src");
    const used = new Set<string>();
    for (const f of files) for (const m of readFileSync(f, "utf8").matchAll(/\.from\("([a-z_0-9]+)"\)/g)) used.add(m[1]);
    // Literals that are not tables (string helpers, Buffer.from("…"), Array.from).
    const notTables = new Set(["tampered", "x"]);
    const unclassified = [...used].filter(t => !notTables.has(t) && !BUSINESS_TABLES.has(t) && !PLATFORM_TABLES.has(t));
    expect(unclassified).toEqual([]);
    for (const t of BUSINESS_TABLES) expect(PLATFORM_TABLES.has(t)).toBe(false);
  });
});

// The platform's health alert fell back to ANY business's number when the
// primary could not send, so a customer's WhatsApp number and token could
// carry Mindbird's own alerts.
describe("the platform health alert", () => {
  it("only ever falls back to the company's own numbers", () => {
    const health = readFileSync("src/lib/health.ts", "utf8");
    const senders = health.slice(health.indexOf("const senders"), health.indexOf("const alertSend"));
    expect(senders).toMatch(/c\.tenantId === COMPANY_TENANT_ID/);
  });
});

// With the switch off, withTenantIfEnabled(company) used to run the work with
// NO business recorded, so every API-key request and webhook for the company
// read every business's rows (scoped() recorded the caller; this did not).
describe("API-key and webhook work for the company, isolation switch off", async () => {
  await import("../tenantcontext");
  const { withTenantIfEnabled } = await import("../tenantcontext");
  const { db } = await import("../supabase");
  it("is confined to the company", async () => {
    const r = await lastRequestOf(() => withTenantIfEnabled(COMPANY, async () => { await db().from("contacts").select("*"); }));
    expect(r.url.searchParams.getAll("tenant_id")).toEqual([`eq.${COMPANY}`]);
  });
  it("and another business's to that business", async () => {
    const r = await lastRequestOf(() => withTenantIfEnabled(B, async () => { await db().from("contacts").select("*"); }));
    expect(r.url.searchParams.getAll("tenant_id")).toEqual([`eq.${B}`]);
  });
});

// tenantCache keyed its entries by the CONTEXT business, which only exists
// with the isolation switch on. With it off every business shared one entry,
// so whichever business warmed a cached setting served it to all the others.
describe("the per-business cache, isolation switch off", async () => {
  const { tenantCache } = await import("../tenantcache");
  const { callerStore } = await import("../tenantstore");
  it("keeps each business's value apart", () => {
    const c = tenantCache<string>(60_000);
    callerStore.run(COMPANY, () => c.set("company's value"));
    expect(callerStore.run(B, () => c.get())).toBeUndefined();
    callerStore.run(B, () => c.set("B's value"));
    expect(callerStore.run(COMPANY, () => c.get())).toBe("company's value");
    expect(callerStore.run(B, () => c.get())).toBe("B's value");
  });
  it("and work with no business does not read a business's entry", () => {
    const c = tenantCache<string>(60_000);
    callerStore.run(COMPANY, () => c.set("company's value"));
    expect(c.get()).toBeUndefined();
  });
});

// contextTenantId() (consent log, activity log, contact-by-phone, seen events)
// read the CONTEXT business only — none with the isolation switch off.
describe("the explicit business filter, isolation switch off", async () => {
  await import("../tenantcontext");
  const { contextTenantId } = await import("../tenantfilter");
  const { callerStore } = await import("../tenantstore");
  it("names the business doing the work", () => {
    expect(callerStore.run(B, () => contextTenantId())).toBe(B);
    expect(callerStore.run(COMPANY, () => contextTenantId())).toBe(COMPANY);
    expect(contextTenantId()).toBeNull();
  });
});

// Each business has its own LeadSquared account, but the module remembered
// lead ids and failure reasons by PHONE alone: business B could be handed
// business A's LeadSquared lead id, or A's error text, for the same number.
describe("LeadSquared's in-memory lookups", () => {
  it("are keyed by business as well as phone", () => {
    const lsq = readFileSync("src/lib/leadsquared.ts", "utf8");
    expect(lsq).toMatch(/function lsqKey\(digits: string\): string \{\s*return `\$\{scopeTenantId\(\) \?\? "-"\}:\$\{digits\.slice\(-10\)\}`;/);
    const create = lsq.slice(lsq.indexOf("export async function createOrUpdateLead("));
    expect(create.slice(0, 400)).toMatch(/const key = lsqKey\(digits\);/);
    const failure = lsq.slice(lsq.indexOf("export function leadCreateFailure("));
    expect(failure.slice(0, 200)).toMatch(/const key = lsqKey\(/);
  });
});
