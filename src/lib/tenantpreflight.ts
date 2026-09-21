// Prove a tenant token actually works, before anything relies on one.
//
// ── The incident this exists for ─────────────────────────────────────────────
//
// On 2026-09-18 enforcement was switched on in production with a
// SUPABASE_JWT_SECRET that did not match the Supabase project. PostgREST could
// not verify the token, so current_tenant() was NULL, so every policy compared
// tenant_id to NULL, so every table read back EMPTY. The portal went blank with
// 22,819 messages sitting untouched in the database.
//
// Nothing raised. RLS denies by returning nothing, not by erroring, so there
// was no signal anywhere — no 500, no log line, no failed health check. The
// only way to discover the secret was wrong was to switch enforcement on and
// watch every screen empty.
//
// ── Why it probes a function instead of reading a row ────────────────────────
//
// The obvious check is "read a row you know exists". It fails twice:
//
//   • a brand-new tenant has no rows, so the check cannot validate the one
//     case that matters most — the first request of a customer's life
//   • an empty result means either "the token is broken" or "this tenant
//     genuinely has no data", and those are indistinguishable. That ambiguity
//     IS the incident; a check built on it inherits the bug it is meant to
//     catch.
//
// mindbird_tenant_probe() (migration 0092) reports what Postgres itself saw:
// the tenant claim and the role. Unambiguous, and it needs no data to exist.
//
// ── Why the probe tenant is synthetic ────────────────────────────────────────
//
// PROBE_TENANT_ID belongs to no tenant and never will. The probe reads no
// table, so there is nothing for it to return, but signing for a fake id means
// a bug here cannot read or write a real business's rows even in principle.
// What is being tested is the round trip — does the claim we sign arrive? —
// and a fake id tests that exactly as well as a real one.

// ── A live constraint on all of this ────────────────────────────────────────
//
// This project has migrated to ASYMMETRIC JWT signing keys: its current key is
// ECC P-256 (ES256) and the JWKS endpoint advertises only that. Supabase holds
// the private half, so nothing here can sign with it.
//
// The HS256 tokens this module and tenantDb mint verify against the LEGACY
// shared secret, which Supabase now lists under "Previously used keys" with
// the note "Revoke once all tokens have expired". They work today and will
// stop the day that key is revoked — and they will stop the same silent way,
// a 401 that reads as an empty table. Tenant isolation is therefore standing
// on a deprecated key until either an HS256 key is made current again or the
// tokens come from Supabase Auth instead.

import { SignJWT } from "jose";
import { tenantDbAvailable } from "./tenantdb";

// Deliberately not a real tenant, and deliberately not the company. If this
// ever matches a row in `tenants`, change it.
export const PROBE_TENANT_ID = "11111111-1111-1111-1111-111111111111";

export type Verdict =
  | { ok: true; role: string }
  | { ok: false; reason: string; fix: string };

// Positive results are cached longer than negative ones on purpose: a healthy
// system should not re-probe on every request, but a BROKEN one should notice
// the moment somebody corrects the secret, without waiting out a long TTL or
// needing a redeploy.
const OK_TTL_MS = 300_000;   // 5 minutes
const FAIL_TTL_MS = 30_000;  // 30 seconds

let cached: { verdict: Verdict; atMs: number } | null = null;
let inFlight: Promise<Verdict> | null = null;

/** Visible for tests, and for a deploy that has just rotated the secret. */
export function clearPreflightCache(): void {
  cached = null;
  inFlight = null;
}

async function probe(): Promise<Verdict> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "");
  if (!url) {
    return { ok: false, reason: "NEXT_PUBLIC_SUPABASE_URL is not set", fix: "Set it in the deployment environment." };
  }
  const secret = process.env.SUPABASE_JWT_SECRET?.trim();
  if (!secret || secret.length < 32) {
    return {
      ok: false,
      reason: "SUPABASE_JWT_SECRET is missing or shorter than 32 characters",
      fix: "It is on Settings → JWT Keys → **Legacy JWT Secret**. Note a Key ID from the 'JWT Signing Keys' tab is 36 characters and would pass this length check while never verifying.",
    };
  }

  let token: string;
  try {
    const now = Math.floor(Date.now() / 1000);
    // Same claims tenantDb() signs. If these two ever diverge the preflight
    // stops testing the thing it is meant to test, so they are asserted equal
    // by a test rather than kept in step by hand.
    token = await new SignJWT({ role: "authenticated", tenant_id: PROBE_TENANT_ID })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt(now)
      .setExpirationTime(now + 60)
      .sign(new TextEncoder().encode(secret));
  } catch (e) {
    return { ok: false, reason: `Could not sign a probe token: ${e instanceof Error ? e.message : String(e)}`, fix: "Check SUPABASE_JWT_SECRET." };
  }

  let res: Response;
  try {
    // apikey must be a key the Supabase GATEWAY recognises; the tenant token
    // goes in Authorization, where PostgREST reads it for RLS. Sending the
    // token as apikey gets 401 "Invalid API key" from the gateway before
    // PostgREST sees anything — which is the bug that emptied the portal on
    // 18 Sep, and which this preflight would itself have reproduced.
    const gatewayKey =
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
      process.env.SUPABASE_PUBLISHABLE_KEY?.trim() ||
      process.env.SUPABASE_SERVICE_KEY?.trim();
    if (!gatewayKey) {
      return {
        ok: false,
        reason: "No Supabase API key configured for the gateway",
        fix: "Set NEXT_PUBLIC_SUPABASE_ANON_KEY (preferred) or SUPABASE_SERVICE_KEY.",
      };
    }
    res = await fetch(`${url}/rest/v1/rpc/mindbird_tenant_probe`, {
      method: "POST",
      headers: {
        apikey: gatewayKey,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: "{}",
      cache: "no-store",
    });
  } catch (e) {
    return { ok: false, reason: `Could not reach Supabase: ${e instanceof Error ? e.message : String(e)}`, fix: "Check the URL and network egress." };
  }

  if (res.status === 401 || res.status === 403) {
    // Two very different causes share this status, and telling them apart is
    // the difference between "rotate a secret" and "fix a header". Supabase's
    // gateway says "Invalid API key" when it does not recognise `apikey`;
    // PostgREST says PGRST301 / "wrong key type" when the JWT signature does
    // not verify. Blaming the secret for both is what sent the 18 Sep
    // diagnosis in the wrong direction for three days.
    const body = await res.text().catch(() => "");
    const gatewayRejected = /Invalid API key/i.test(body);
    return {
      ok: false,
      reason: gatewayRejected
        ? `Supabase's gateway rejected the apikey header (HTTP ${res.status})`
        : `Postgres could not verify the tenant token (HTTP ${res.status})`,
      fix: gatewayRejected
        ? "The apikey header must be the project's anon/publishable or service key, NOT the signed tenant token. Set NEXT_PUBLIC_SUPABASE_ANON_KEY."
        : "SUPABASE_JWT_SECRET does not match this project. It is on the **Legacy JWT Secret** tab of Settings → JWT Keys — NOT the 'JWT Signing Keys' tab, whose Key ID is a public identifier and not a secret. Paste it raw, with no quotes.",
    };
  }
  if (res.status === 404) {
    return {
      ok: false,
      reason: "mindbird_tenant_probe() does not exist",
      fix: "Apply migration 0092_tenant_preflight_probe.sql.",
    };
  }
  if (!res.ok) {
    return { ok: false, reason: `Probe failed with HTTP ${res.status}`, fix: (await res.text().catch(() => "")).slice(0, 200) || "Check the Supabase logs." };
  }

  let rows: { seen_tenant: string | null; seen_role: string | null }[];
  try {
    const body = await res.json();
    rows = Array.isArray(body) ? body : [body];
  } catch {
    return { ok: false, reason: "The probe returned something that was not JSON", fix: "Check the Supabase logs." };
  }

  const seenTenant = rows[0]?.seen_tenant ?? null;
  const seenRole = rows[0]?.seen_role ?? null;

  if (seenTenant === null) {
    // Exactly what happened on 18 Sep: the request arrived, the function ran,
    // and the claim was not there.
    return {
      ok: false,
      reason: "The tenant claim did not reach Postgres — current_tenant() was NULL",
      fix: "This is the 18 Sep failure. Every RLS policy would match nothing and every table would read back empty. Check SUPABASE_JWT_SECRET against the project.",
    };
  }
  if (seenTenant !== PROBE_TENANT_ID) {
    return {
      ok: false,
      reason: `Postgres saw tenant ${seenTenant}, not the one that was signed`,
      fix: "Something is rewriting the claim. Do not enable enforcement.",
    };
  }
  if (seenRole !== "authenticated") {
    // Subtle and serious. 0085's policies are granted TO authenticated; under
    // any other role they simply do not apply, so the connection would look
    // tenant-scoped while being subject to nothing.
    return {
      ok: false,
      reason: `The token ran as "${seenRole}", not "authenticated"`,
      fix: "0085's policies are granted to `authenticated`. Under another role they do not apply at all and the client is NOT confined.",
    };
  }

  return { ok: true, role: seenRole };
}

/**
 * Can a tenant-confined client be trusted right now?
 *
 * Cached, and de-duplicated across concurrent callers so a burst of requests
 * costs one probe rather than one each.
 */
export async function verifyTenantDb(force = false): Promise<Verdict> {
  if (!force && cached) {
    const ttl = cached.verdict.ok ? OK_TTL_MS : FAIL_TTL_MS;
    if (Date.now() - cached.atMs < ttl) return cached.verdict;
  }
  if (!force && inFlight) return inFlight;

  const run = (async () => {
    const verdict = await probe();
    cached = { verdict, atMs: Date.now() };
    inFlight = null;
    if (!verdict.ok) console.error(`[tenant-preflight] ${verdict.reason} — ${verdict.fix}`);
    return verdict;
  })();
  if (!force) inFlight = run;
  return run;
}

/**
 * The same question, answered without a network call, for callers that cannot
 * await — returns null when nothing has been probed yet.
 */
export function lastVerdict(): Verdict | null {
  return cached?.verdict ?? null;
}

/** Whether a preflight is even worth running. */
export function preflightPossible(): boolean {
  return tenantDbAvailable() && !!process.env.NEXT_PUBLIC_SUPABASE_URL;
}

/**
 * How the isolation state should read on the owner's Health board.
 *
 * Pure, and separate from runHealthChecks(), so all four states can be tested
 * without standing up the rest of the health system. The states are not
 * symmetric and the wording matters:
 *
 *   verified + ON   → fine
 *   verified + OFF  → warn. Nothing is broken, but tenants are NOT confined,
 *                     and this is the gate on onboarding a second one.
 *   broken   + ON   → the 18 Sep state. Tenant requests are being refused.
 *   broken   + OFF  → warn. Harmless today, and the reason not to flip it.
 */
export function isolationCheck(verdict: Verdict, enforcementOn: boolean): { ok: boolean; warn: boolean; detail: string } {
  if (verdict.ok) {
    return enforcementOn
      ? { ok: true, warn: false, detail: "Enforcement ON and the tenant claim reaches Postgres." }
      : { ok: true, warn: true, detail: "Verified working — safe to set MINDBIRD_TENANT_DB=on. Currently OFF, so tenants are NOT confined." };
  }
  return enforcementOn
    ? { ok: false, warn: false, detail: `ENFORCEMENT IS ON AND BROKEN — tenant requests are being refused. ${verdict.reason}. ${verdict.fix}` }
    : { ok: false, warn: true, detail: `Would fail if switched on: ${verdict.reason}. ${verdict.fix}` };
}
