import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { exchangeSignupCode, exchangeForLongLivedToken, resolveAdAccounts } from "@/lib/embeddedsignup";
import { ADS_LOGIN, ADS_LOGIN_PENDING, checkAdAccountWith, setAdsAccountId } from "@/lib/ads";
import { signInSecret, setSignInSecret, clearSignInSecret, secretBusinessId } from "@/lib/tenantsecrets";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TAG = "[ads-onboarding]";
const PENDING_MS = 15 * 60_000;

type Account = { id: string; name: string; currency?: string };
type Pending = { token: string; accounts: Account[]; by: string; at: number };

const fail = (error: string, status: number) => NextResponse.json({ ...errorBody(error) }, { status });

// A configuration issuing a USER access token answers the code exchange with a
// redirect_uri error that reads like a domain problem. Only the System-user
// access token option issues a code we can redeem with the app secret alone.
function exchangeError(raw: string): string {
  return /redirect_uri/i.test(raw)
    ? "Meta's sign-in setup for ads gives a login the portal can't use. On the Meta app, create the ads configuration with the \"System-user access token\" option (Facebook Login for Business → Configurations), then put its ID in NEXT_PUBLIC_META_ADS_CONFIG_ID and redeploy."
    : raw;
}

// POST — connect THIS business's own Meta ad account.
//
//   { code } or { token }        the Facebook popup just finished. We turn it into
//                                a long-lived login, list the ad accounts it can
//                                reach, park it sealed for 15 minutes and ask which
//                                account — ALWAYS, even for one. While an earlier
//                                approval stands, Facebook returns a login when the
//                                popup is merely closed, so a login alone must
//                                never connect anything.
//   { accountId }                the admin picked one. Only the admin who signed
//                                in, only within 15 minutes, only an account
//                                Facebook listed. Checked with Meta BEFORE saving.
//   { manualToken, accountId }   fallback: an ad account outside the admin's
//                                Facebook login. Also checked before saving.
//
// The login is stored sealed under the business (tenantsecrets.ts) and never
// returned to the browser.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return fail("Admins only", 403);
  // Whose ad account this becomes. Unknown business → refuse rather than guess.
  if (!secretBusinessId()) return fail("Could not tell which business this is. Sign in again.", 401);
  const me = await currentUser();
  const actor = me?.email ?? "";
  if (!actor) return fail("Could not tell who is signed in. Sign in again.", 401);

  let body: { code?: string; token?: string; accountId?: string; manualToken?: string };
  try { body = await req.json(); } catch { return fail("Invalid JSON", 400); }
  const accountId = (body.accountId ?? "").replace(/^act_/, "").trim();

  try {
    // ── Fallback: a pasted token for one ad account ──
    if (body.manualToken?.trim()) {
      if (!/^\d{5,30}$/.test(accountId)) return fail("Enter the numeric ad account ID (the number after act_ in Ads Manager's address).", 400);
      const check = await checkAdAccountWith(body.manualToken.trim(), accountId);
      if (!check.ok) return fail(`Meta did not accept that token for act_${accountId}: ${check.error}`, 502);
      await setSignInSecret(ADS_LOGIN, body.manualToken.trim(), actor);
      await setAdsAccountId(accountId);
      await clearSignInSecret(ADS_LOGIN_PENDING);
      logActivity(me, "ads.connect", `act_${accountId} with a pasted token`);
      return NextResponse.json({ success: true, connected: true, accountId, account: check.account ?? null });
    }

    // ── The popup just finished ──
    if (body.code || body.token) {
      let login = body.token?.trim() ?? "";
      if (body.code) {
        const ex = await exchangeSignupCode(body.code);
        if (!ex.ok || !ex.token) {
          console.error(TAG, "code exchange failed");
          return fail(exchangeError(ex.error || "Facebook sign-in failed"), 502);
        }
        login = ex.token;
      }
      // A user login dies in about an hour; upgrade it. A no-op for a login that
      // is already long-lived, and never a reason to fail the connect.
      const long = await exchangeForLongLivedToken(login).catch(() => ({ ok: false } as const));
      if ("token" in long && long.ok && long.token) login = long.token;

      const res = await resolveAdAccounts(login);
      if (!res.ok || !res.accounts?.length) return fail(res.error || "No ad account found", 502);

      const pending: Pending = { token: login, accounts: res.accounts, by: actor, at: Date.now() };
      await setSignInSecret(ADS_LOGIN_PENDING, JSON.stringify(pending), actor);
      return NextResponse.json({ needsAccountChoice: true, accounts: res.accounts.map(a => ({ id: a.id, name: a.name, currency: a.currency })) });
    }

    // ── The admin picked an account ──
    if (!accountId) return fail("Pick an ad account.", 400);
    let pending: Pending | null = null;
    try { pending = JSON.parse(await signInSecret(ADS_LOGIN_PENDING, { fresh: true }) || "null"); } catch { pending = null; }
    if (!pending?.token || pending.by !== actor || Date.now() - pending.at > PENDING_MS) {
      return fail("That sign-in expired. Click Connect with Facebook again.", 410);
    }
    if (!pending.accounts.some(a => a.id === accountId)) return fail("That ad account wasn't in the list Facebook gave us. Pick one from the list.", 400);

    const check = await checkAdAccountWith(pending.token, accountId);
    if (!check.ok) {
      await clearSignInSecret(ADS_LOGIN_PENDING);
      return fail(`Meta did not let this login read act_${accountId}: ${check.error}`, 502);
    }
    await setSignInSecret(ADS_LOGIN, pending.token, actor);
    await setAdsAccountId(accountId);
    await clearSignInSecret(ADS_LOGIN_PENDING);
    logActivity(me, "ads.connect", `act_${accountId} via Facebook login`);
    console.log(TAG, "connected", { accountId });
    return NextResponse.json({ success: true, connected: true, accountId, account: check.account ?? null });
  } catch (e) {
    console.error(TAG, "connect failed", e instanceof Error ? e.message : "unknown");
    return NextResponse.json({ ...errorBody(e instanceof Error ? e.message : "Couldn't connect the ad account.") }, { status: 500 });
  }
});

// DELETE — disconnect this business's ad account: its own login, any half-done
// sign-in and the saved account id. Other businesses are untouched.
export const DELETE = scoped(async () => {
  if (!(await requireRoleAdmin())) return fail("Admins only", 403);
  if (!secretBusinessId()) return fail("Could not tell which business this is. Sign in again.", 401);
  try {
    await clearSignInSecret(ADS_LOGIN);
    await clearSignInSecret(ADS_LOGIN_PENDING);
    await setAdsAccountId("");
    logActivity(await currentUser(), "ads.disconnect", "ad account disconnected");
    return NextResponse.json({ success: true });
  } catch (e) {
    return NextResponse.json({ ...errorBody(e instanceof Error ? e.message : "Couldn't disconnect.") }, { status: 500 });
  }
});
