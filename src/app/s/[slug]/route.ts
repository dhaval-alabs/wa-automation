import { NextResponse, after } from "next/server";
import { resolveShortLink, recordShortClick } from "@/lib/handlehub";
import { withTenantIfEnabled } from "@/lib/tenantcontext";

export const dynamic = "force-dynamic";

// GET /s/<slug> — the short form of a Tracked Link.
//
// A tracked link is 532 characters because the invisible ref code percent-
// encodes to nine bytes per character (see 0091). This hands out a 38-character
// URL instead and 302s to the full one, payload intact, so the customer's
// WhatsApp opens with the same prefilled, attributed message.
//
// DO NOT point Google Ads here. /chat is the destination for that, and the
// comment on it explains why at length: Google requires the destination to stay
// on a domain you own and reads an automatic bounce to wa.me as a destination
// mismatch. This route is a 302 by design, which is precisely what gets an ad
// disapproved. It is for the places a bare wa.me link already goes — an
// Instagram bio, a poster, an email signature, a forwarded message.
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;

  // Unscoped by construction: there is no session here, and the slug is what
  // says which business this belongs to.
  const target = await resolveShortLink(slug).catch(() => null);
  if (!target) return new NextResponse("Link not found", { status: 404 });

  // Counted after the response, and inside the owning tenant's context. A
  // counter must never stand between a visitor and WhatsApp — and never throw
  // one away either, which is why it is after() rather than a floating promise.
  after(() => withTenantIfEnabled(target.tenantId, () => recordShortClick(target.source.id)));

  const res = NextResponse.redirect(target.link, 302);
  // The target is computed from the source on every request, so that an edit to
  // the greeting or the number reaches links already printed. A cached 302
  // would defeat exactly that, so say so rather than trusting a default.
  res.headers.set("Cache-Control", "no-store, max-age=0");
  return res;
}
