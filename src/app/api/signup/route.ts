import { NextResponse, after } from "next/server";
import { createSession, SESSION_COOKIE, SESSION_COOKIE_OPTIONS } from "@/lib/auth";
import { signup, signupOpen, SignupError, type SignupInput } from "@/lib/signup";
import { otherBusinessesAllowed, BUSINESS_UNAVAILABLE_MESSAGE } from "@/lib/tenantcontext";
import { loginThrottle, recordLoginFailure } from "@/lib/loginthrottle";
import { sendVerification } from "@/lib/emailverify";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// Step 2: check the code, create the business, and sign the person in.
//
// Not wrapped in a tenant scope, and that is not an oversight — this is the
// request that CREATES the tenant. There is nothing to confine it to until it
// has run, and the writes it makes name their tenant explicitly.

function clientKey(req: Request): string {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim()
    || req.headers.get("x-real-ip") || "unknown";
  return `signup:${ip}`;
}

// Is signup open? Public and deliberately says nothing else — the login page
// uses it to decide whether to offer a "create an account" link, and a
// marketing page could do the same.
export async function GET() {
  return NextResponse.json({ open: signupOpen() && otherBusinessesAllowed() });
}

export async function POST(req: Request) {
  if (!signupOpen()) return NextResponse.json({ error: "Signup is closed at the moment" }, { status: 403 });
  // Every signup creates a business other than the company, and with business
  // separation switched off on this deployment no such business may operate
  // (tenantcontext.ts otherBusinessesAllowed). Refused before a code is sent
  // or anything is created.
  if (!otherBusinessesAllowed()) return NextResponse.json({ error: BUSINESS_UNAVAILABLE_MESSAGE }, { status: 403 });

  const key = clientKey(req);
  const gate = await loginThrottle(key);
  if (!gate.allowed) {
    return NextResponse.json(
      { error: `Too many attempts. Try again in ${gate.retryAfterSec ?? 60}s.` },
      { status: 429 },
    );
  }

  let body: SignupInput;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  try {
    const { tenant, user } = await signup(body);
    // The address's attempts are NOT cleared on success. They are also the
    // count of WhatsApp codes it was sent, and clearing them would let anyone
    // with one real phone reset the code limits (audit WABA-002).

    // Prove the address. Deliberately AFTER the business exists and outside
    // anything that could undo it: the account is created, the phone is
    // already proved, and a mail provider having a bad minute must not cost
    // somebody the signup they just completed. sendVerification never throws;
    // an unproved address simply stays unproved and shows on the owner board.
    after(() => sendVerification(user.email, user.name, tenant.id).catch(() => {}));

    // Signed in immediately. Asking somebody to type the password they chose
    // ninety seconds ago, on the next screen, is a step that exists only
    // because it was easier to build.
    const token = await createSession({
      email: user.email, name: user.name, role: "admin", tenantId: tenant.id,
    });
    const res = NextResponse.json({ ok: true, tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug } });
    res.cookies.set(SESSION_COOKIE, token, SESSION_COOKIE_OPTIONS);
    return res;
  } catch (e) {
    if (e instanceof SignupError) {
      // A wrong code is a failure worth counting; a taken email is not, since
      // repeating it is what an honest person does after a typo.
      if (e.field === "code") await recordLoginFailure(key);
      return NextResponse.json({ ...errorBody(e.message), field: e.field }, { status: e.status });
    }
    console.error("[signup]", e);
    return NextResponse.json({ error: "Could not complete signup — try again" }, { status: 500 });
  }
}
