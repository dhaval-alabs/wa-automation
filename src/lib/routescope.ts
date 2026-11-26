// Confine a portal route to the signed-in member's tenant.
//
// The webhooks resolve a tenant from the channel an event arrived on. A portal
// request already knows its tenant — it is on the session — but nothing was
// doing anything with it, so every one of the 111 admin routes ran on the
// service client and saw every tenant's rows. The database wall built in 0085
// existed; the portal walked around it.
//
// ── Why every route is wrapped, rather than one clever place ─────────────────
//
// There is no chokepoint. The routes reach for three different auth gates and
// 28 of them have none at all, so no single function is on every path.
//
// The tempting fix is als.enterWith() inside the gate: one edit, and every
// route downstream becomes scoped without being touched. It was measured on
// Node before being rejected. Concurrent requests stayed correctly separated,
// but the store LEAKED into the calling context and persisted there after the
// handler returned — so a later request sharing that frame would run under an
// earlier request's tenant. That is precisely the bug this is meant to prevent,
// so the saving is not worth it.
//
// als.run(), which is what withTenantIfEnabled uses, restores the previous
// store when the callback returns or throws. It cannot leak, but it has to wrap
// something — hence a wrapper per handler, and a guard test that every handler
// has one. Verbose and verifiable beats concise and subtle for the boundary
// that decides whether one customer sees another's messages.
//
// ── What this does NOT do ────────────────────────────────────────────────────
//
// Owner routes are deliberately not wrapped. They are cross-tenant by purpose:
// the board reads every tenant's stats through db(), and confining those reads
// to the owner's own tenant would empty the screen.
//
// Platform tables are unaffected either way — wa_user_2fa, wa_user_passkeys,
// wa_login_attempts and the rest are reached through serviceDb(), which ignores
// the context, and a guard test keeps it that way. That is what lets login,
// 2FA and passkey routes be wrapped uniformly rather than carved out: before a
// session exists currentUser() returns null, the wrapper passes straight
// through, and the request behaves exactly as it does today.
import { featureGate } from "./featuregate";
import { NextResponse } from "next/server";
import { currentUser } from "./auth";
import { withTenantIfEnabled, businessUnavailableReason } from "./tenantcontext";
import { businessBlockedReason } from "./sendgate";
import { callerStore } from "./tenantstore";
import { SESSIONLESS_AUTH_PATHS, LOGOUT_PATH } from "./sessionless";
import { COMPANY_TENANT_ID } from "./tenant";
import { resolveApiKey, type ApiScope } from "./apikeys";
import { rateLimit, apiPerKey } from "./ratelimit";

/**
 * Wrap a route handler so every db() call inside it is confined to the caller's
 * tenant.
 *
 * Inert until enforcement is switched on, and inert for an unauthenticated
 * request, in both cases by calling the handler directly.
 */
export function scoped<A extends unknown[], R>(
  handler: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  return async (...args: A): Promise<R> => {
    // currentUser() is React-cached per request, so a route that also calls it
    // for its own auth check pays for one session read, not two.
    //
    // A failure here must not take the route down: reading a session can fail
    // for reasons that have nothing to do with tenancy, and the handler's own
    // gate is what decides whether the request is allowed. Falling through
    // unscoped is the same behaviour as today.
    let tenantId: string | null = null;
    let impersonating = false;
    try {
      const u = await currentUser();
      tenantId = u?.tenantId ?? null;
      impersonating = !!u?.impersonating;
    } catch {
      tenantId = null;
    }

    // ── No live session, no admin route ────────────────────────────────────────
    //
    // Middleware only checks that the cookie is signed and unexpired. Whether
    // the person is still active, still in the role, and not signed out by a
    // password change is verifySession's job — and about twenty routes never
    // called it, trusting middleware alone. A deactivated member's cookie
    // (valid for up to seven days) still worked on them, and worse, ran them
    // UNSCOPED: no user meant no tenant, so db() was the service client and
    // the reads covered every workspace.
    //
    // So a signed-in admin route with no live user stops here. The sign-in
    // steps are exempt by the same list middleware uses, and so is logout:
    // clearing a dead cookie is exactly what someone with a dead session needs
    // to do, and refusing it left them unable to sign out or back in.
    if (!tenantId) {
      const req = args.find((a): a is Request => typeof Request !== "undefined" && a instanceof Request);
      const path = req ? new URL(req.url).pathname : "";
      if (path.startsWith("/api/admin") && !SESSIONLESS_AUTH_PATHS.has(path) && path !== LOGOUT_PATH) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 }) as unknown as R;
      }
    }

    // ── Impersonation is READ-ONLY ─────────────────────────────────────────────
    //
    // A write made while the owner is viewing a customer's workspace lands in
    // that customer's data looking exactly like something their own team did.
    // Their audit trail cannot tell the difference, so the platform operator
    // could alter a customer's records with no way for the customer to see it.
    //
    // Enforced here rather than in middleware because middleware runs on Edge
    // and the impersonation key is derived with node:crypto's HKDF, which is
    // not available there. Enforced at all rather than trusted to a banner
    // because "please remember you are impersonating" is not a control.
    //
    // The method is read off the Request. A handler that takes no Request is
    // treated as a read: POST/PATCH/DELETE handlers need the body or the params
    // and so always receive one, while GETs frequently do not. That inference
    // is load-bearing, so a test enumerates the handlers and checks it holds.
    if (impersonating) {
      const req = args.find((a): a is Request => typeof Request !== "undefined" && a instanceof Request);
      const method = (req?.method ?? "GET").toUpperCase();
      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        // A 403 with a reason, not a thrown error: throwing would surface as an
        // opaque 500 and in production the message would not reach the screen
        // at all, so a deliberate policy refusal would read as a crash.
        return NextResponse.json(
          { error: "Read-only while viewing as the platform owner. Leave impersonation to make changes." },
          { status: 403 },
        ) as unknown as R;
      }
    }

    const run = () => withTenantIfEnabled(tenantId, () => handler(...args));
    // Recorded even when isolation is off, so platformcreds.ts can tell a
    // tenant's request from the company's. It does not touch db().
    return tenantId ? callerStore.run(tenantId, run) : run();
  };
}

/**
 * Wrap a route that is authenticated by a GLOBAL shared secret.
 *
 * The integration endpoints — /api/broadcast, /api/contacts, /api/events, the
 * CRM panel, OTP — are each gated by one environment variable:
 * BROADCAST_API_KEY, CRM_API_KEY, OTP_API_SECRET. One key means one caller,
 * and that caller is the company, so scoping these to the company tenant is
 * EXACT rather than a fallback.
 *
 * It is not a permanent answer. A second tenant cannot use any of these routes
 * at all today: they would have to be handed the company's key, which would let
 * them read and write company data. Per-tenant API keys are what changes that,
 * and when they land the tenant comes from the key rather than from here.
 *
 * Stated as its own function so the reasoning lives in one place instead of
 * being repeated at thirteen call sites — and so that grepping for it lists
 * exactly the routes that are still single-tenant.
 */
export function companyScoped<A extends unknown[], R>(
  handler: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  return async (...args: A): Promise<R> =>
    withTenantIfEnabled(COMPANY_TENANT_ID, () => handler(...args));
}

/**
 * The same thirteen routes, with the tenant taken FROM the credential.
 *
 * companyScoped above decides the tenant before anything has looked at the
 * request, which is why a second tenant cannot use those routes: the only
 * credential that works belongs to the company, and it grants the company's
 * data. Here the presented key finds its own row, and that row names the
 * tenant — so a customer's key reaches a customer's data and nothing else.
 *
 * ── Why this wrapper authenticates, when scoped() does not ──────────────────
 *
 * scoped() reads a session that some other gate already established, so it can
 * stay out of the auth question entirely. There is no such gate here: the
 * credential IS the request, and resolving it is the same act as deciding
 * which tenant to become. Splitting those apart would mean a window in which
 * the tenant is chosen but the caller is not yet known, which is the shape of
 * the bug this replaces.
 *
 * So handlers wrapped in this DO NOT repeat their own key check — the 401 is
 * returned here, before the handler runs at all. A behavioural test drives each
 * converted route with a missing key and a wrong key to prove that is true,
 * because "the wrapper does it" is exactly the assumption that is worth
 * checking rather than asserting.
 */
export function keyScoped<A extends [Request, ...unknown[]], R>(
  scope: ApiScope,
  handler: (...args: A) => Promise<R>,
): (...args: A) => Promise<R | NextResponse> {
  return async (...args: A): Promise<R | NextResponse> => {
    const req = args[0];
    const principal = await resolveApiKey(req, scope);
    if (!principal) {
      // The same body and status the handlers returned themselves, so an
      // existing integration sees no change in the failure it already handles.
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // A real key for a business that may not operate here. Two reasons, both
    // after authentication so neither tells an anonymous caller anything:
    //
    //   • isolation is switched off on this deployment, so there is nothing
    //     keeping this business's work apart from the company's — another
    //     business does not get to operate at all (tenantcontext.ts,
    //     otherBusinessesAllowed). The company's own keys are unaffected.
    //   • the business is suspended, cancelled or being deleted. Its sends
    //     were already refused one by one; its reads and writes were not.
    const unavailable = businessUnavailableReason(principal.tenantId)
      ?? await businessBlockedReason(principal.tenantId);
    if (unavailable) return NextResponse.json({ error: unavailable }, { status: 403 });

    // Authenticated, but not therefore unlimited. A leaked key that can
    // broadcast should not be able to empty an account before a person
    // notices, and a runaway integration should be slowed rather than left to
    // run. Counted per KEY, so one customer's loop cannot spend another's
    // allowance — and the platform's own credential gets its own bucket rather
    // than sharing one with every tenant.
    const who = principal.keyId ?? `env:${principal.tenantId}`;
    const gate = await rateLimit(`api:${who}:${scope}`, apiPerKey());
    if (!gate.allowed) {
      return NextResponse.json(
        { error: "Rate limit exceeded. Slow down and retry." },
        { status: 429, headers: { "Retry-After": String(gate.retryAfterSec) } },
      );
    }

    // Sending through the API (broadcast, events, OTP) is a Growth feature.
    // The platform's own credential is the company's, which has everything.
    const planGate = await featureGate("api", principal.tenantId);
    if (planGate) return planGate;

    return withTenantIfEnabled(principal.tenantId, () => handler(...args));
  };
}
