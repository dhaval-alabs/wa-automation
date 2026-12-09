// Preflight for turning on MINDBIRD_TENANT_DB (database-level separation).
//
// Run BEFORE setting MINDBIRD_TENANT_DB=on + SUPABASE_JWT_SECRET in Vercel:
//   node scripts/tenant-db-preflight.mjs
//
// Reads NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_KEY, SUPABASE_JWT_SECRET (and
// NEXT_PUBLIC_SUPABASE_ANON_KEY if present) from .env.local or the environment.
// Signs tokens exactly like src/lib/tenantdb.ts and checks, against the live
// project, that:
//   1. a token signed with a WRONG secret is refused (the secret is really checked)
//   2. every business's token sees exactly its own rows — same counts as the
//      service client filtered to that business — and none of the company's
//   3. a token for a business that does not exist sees nothing
//   4. a business cannot insert a row stamped as another business
//   5. a business CAN insert its own row (tenant_id filled from the token) — then
//      the row is deleted again
// Prints counts and PASS/FAIL only — never the secret, keys, or any row content.
// Exit code 0 only if every check passes.
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { SignJWT } from "jose";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const TABLES = ["wa_users", "wa_channels", "wa_conversations", "contacts", "wa_quick_replies"];

function readEnv() {
  const env = { ...process.env };
  if (fs.existsSync(".env.local")) {
    for (const line of fs.readFileSync(".env.local", "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!m || env[m[1]]) continue;
      env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
  return env;
}

const env = readEnv();
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = env.SUPABASE_SERVICE_KEY?.trim();
const secret = env.SUPABASE_JWT_SECRET?.trim();
const gatewayKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() || env.SUPABASE_PUBLISHABLE_KEY?.trim() || serviceKey;

if (!url || !serviceKey) { console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_KEY"); process.exit(2); }
if (!secret) { console.error("SUPABASE_JWT_SECRET is not set — add it to .env.local (Supabase → Settings → JWT Keys → Legacy JWT Secret)"); process.exit(2); }
if (secret.length < 32) { console.error("SUPABASE_JWT_SECRET is shorter than 32 characters — wrong value copied?"); process.exit(2); }

const service = createClient(url, serviceKey, { auth: { persistSession: false } });

async function token(tenantId, key = secret) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ role: "authenticated", tenant_id: tenantId })
    .setProtectedHeader({ alg: "HS256" }).setIssuedAt(now).setExpirationTime(now + 300)
    .sign(new TextEncoder().encode(key));
}
async function clientFor(tenantId, key) {
  const t = await token(tenantId, key);
  return createClient(url, gatewayKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { apikey: gatewayKey, Authorization: `Bearer ${t}` } },
  });
}
async function count(client, table, tenantId) {
  let q = client.from(table).select("*", { count: "exact", head: true });
  if (tenantId) q = q.eq("tenant_id", tenantId);
  const { count: n, error, status } = await q;
  return { n: n ?? 0, error, status };
}

let failed = 0;
const pass = msg => console.log(`PASS  ${msg}`);
const fail = msg => { failed++; console.log(`FAIL  ${msg}`); };

// 1. Wrong secret must be refused.
{
  const bad = await clientFor(COMPANY, randomBytes(32).toString("hex"));
  const r = await count(bad, "wa_channels");
  if (r.error && (r.status === 401 || r.status === 403)) pass(`wrong secret refused (HTTP ${r.status})`);
  else fail(`a token signed with a WRONG secret was not refused (HTTP ${r.status}) — the database is not checking the secret`);
}

// 2. Each business sees exactly its own rows.
const { data: tenants, error: tErr } = await service.from("tenants").select("id, name");
if (tErr || !tenants?.length) { console.error("Could not read the business list"); process.exit(2); }
for (const t of tenants) {
  const c = await clientFor(t.id);
  for (const table of TABLES) {
    const mine = await count(c, table);
    const truth = await count(service, table, t.id);
    const label = `${t.name} · ${table}`;
    if (mine.error) { fail(`${label}: refused (HTTP ${mine.status}) — the portal would look EMPTY for this business`); continue; }
    if (mine.n !== truth.n) { fail(`${label}: sees ${mine.n} rows, owns ${truth.n}`); continue; }
    if (t.id !== COMPANY) {
      const other = await count(c, table, COMPANY);
      if (other.n > 0) { fail(`${label}: can see ${other.n} of the company's rows`); continue; }
    }
    pass(`${label}: sees its own ${mine.n} rows and nothing else`);
  }
}

// 3. A business that does not exist sees nothing.
{
  const ghost = await clientFor("ffffffff-ffff-4fff-8fff-ffffffffffff");
  for (const table of TABLES) {
    const r = await count(ghost, table);
    if (!r.error && r.n === 0) pass(`unknown business · ${table}: sees 0 rows`);
    else fail(`unknown business · ${table}: sees ${r.n} rows (HTTP ${r.status})`);
  }
}

// 4 + 5. Writes: refused when stamped as another business, accepted for its own.
const other = tenants.find(t => t.id !== COMPANY);
if (!other) console.log("SKIP  write checks — only one business exists");
else {
  const c = await clientFor(other.id);
  const shortcut = `zz-preflight-${randomBytes(4).toString("hex")}`;

  const cross = await c.from("wa_quick_replies").insert({ shortcut, body: "preflight check — safe to delete", tenant_id: COMPANY }).select("id");
  if (cross.error) pass(`${other.name} cannot write a row as the company (refused)`);
  else {
    fail(`${other.name} WROTE a row stamped as the company`);
    await service.from("wa_quick_replies").delete().eq("shortcut", shortcut);
  }

  const own = await c.from("wa_quick_replies").insert({ shortcut, body: "preflight check — safe to delete" }).select("id, tenant_id").single();
  if (own.error) fail(`${other.name} cannot save its own row (HTTP ${own.status}) — every save in the portal would fail`);
  else {
    if (own.data.tenant_id === other.id) pass(`${other.name} saves its own row, filed under itself`);
    else fail(`${other.name}'s new row was filed under a different business`);
    const del = await c.from("wa_quick_replies").delete().eq("id", own.data.id);
    if (del.error) { await service.from("wa_quick_replies").delete().eq("id", own.data.id); fail(`${other.name} cannot delete its own row`); }
    else pass(`${other.name} deletes its own row (test row removed)`);
  }
}

console.log(failed ? `\n${failed} check(s) FAILED — do NOT turn on MINDBIRD_TENANT_DB yet.` : "\nAll checks passed — safe to turn on MINDBIRD_TENANT_DB.");
process.exit(failed ? 1 : 0);
