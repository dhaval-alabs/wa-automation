import { NextResponse, after } from "next/server";
import { registerClick, siteUrl, safeRedirectTarget } from "@/lib/links";
import { isPersonalTarget } from "@/lib/personalchat";
import { personalChatTap } from "@/lib/personalchattap";

export const dynamic = "force-dynamic";

// GET /r/<code> — tracked short link from a template URL button.
// Registers the click and 302-redirects to the original target URL.
// Unknown/expired codes land on the site home instead of erroring.
export async function GET(_req: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const target = code ? await registerClick(code) : null;

  // A "Personal chat" button: not a web address but a WhatsApp chat with the
  // team member who owns this lead (personalchattap.ts). Worked out per tap,
  // so it is never cached, and any owner change runs after the redirect so
  // the lead is not kept waiting on it.
  if (isPersonalTarget(target)) {
    const tap = await personalChatTap(code, target).catch(() => null);
    if (tap?.followUp) {
      const followUp = tap.followUp;
      after(() => followUp().catch(e => console.error("[personal-chat] owner update failed", e instanceof Error ? e.message : e)));
    }
    const res = NextResponse.redirect(safeRedirectTarget(tap?.url) || siteUrl(), 302);
    res.headers.set("Cache-Control", "no-store, max-age=0");
    return res;
  }

  // The click is registered either way — a refused target is still a click,
  // and losing the count would hide exactly the link worth looking at.
  return NextResponse.redirect(safeRedirectTarget(target) || siteUrl(), 302);
}
