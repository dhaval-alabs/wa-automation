import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { igLoginReady, igLoginMissing, igRedirectUri, igAuthorizeUrl, signState, IG_SCOPES } from "@/lib/iglogin";
import { popupHtml } from "@/lib/igpopup";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — open Business Login for Instagram in a popup.
//
// Unlike WhatsApp this is NOT an FB.login() call: Instagram Login is a plain
// redirect flow, so the button opens this route in a popup and Meta sends the
// admin back to /callback. Building the URL server-side keeps the app id and the
// scope list out of the client bundle, and means the state can be signed with a
// server secret.
export const GET = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return fail("Admins only — ask the workspace owner to connect Instagram.");
  const me = await currentUser();
  // A GET, so scoped() lets it through while impersonating — but it exists only
  // to start a connect that WRITES a channel into the viewed workspace.
  if (me?.impersonating) return fail("Read-only while viewing as the platform owner. Leave impersonation to connect an account.");
  const actor = me?.email ?? "";

  if (!igLoginReady()) {
    return fail(`Instagram connect isn't switched on for this deployment yet — missing ${igLoginMissing().join(" + ")}. Use “Add manually” meanwhile.`);
  }

  const redirectUri = igRedirectUri(req.url);
  const url = igAuthorizeUrl(redirectUri, signState(actor, Date.now(), me?.tenantId ?? ""));
  console.log("[ig-login] start", { actor, redirectUri, scopes: IG_SCOPES });
  return NextResponse.redirect(url, 302);
});

// The popup has no React around it, so an error has to render as its own page —
// and hand the message back to the opener, which is where the admin is looking.
function fail(message: string): Response {
  return new Response(popupHtml({ ok: false, error: message }), {
    status: 200, headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}
