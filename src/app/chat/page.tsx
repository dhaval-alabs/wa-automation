import type { Metadata } from "next";
import { MessageSquare } from "lucide-react";
import { resolveBridgeTarget } from "@/lib/handlehub";

export const dynamic = "force-dynamic";

// Thin ad-destination page — useful to real visitors, but nothing we want
// competing in organic search.
export const metadata: Metadata = {
  title: "Chat with AnalytixLabs on WhatsApp",
  description: "Start a WhatsApp conversation with AnalytixLabs — our assistant replies instantly and the team picks up from there.",
  robots: { index: false, follow: false },
};

// GET /chat?src=<ref code | label slug> — the bridge between an ad and WhatsApp.
//
// DO NOT turn this into a redirect. The sibling public routes (/r/[code],
// /g/[slug]) 302 straight to their target, and that is exactly what this one
// must not do: Google Ads requires the destination to stay on a domain you own
// and treats an automatic bounce to wa.me as a destination mismatch, which
// gets the ad disapproved. The customer has to tap through themselves. That tap
// is also what carries the invisible ref code into WhatsApp, so ad traffic
// arrives attributed instead of anonymous.
type Param = string | string[] | undefined;

type ChatParams = {
  src?: Param; sclx?: Param; gclid?: Param;
  // What the ad platforms append. Read here because this page is the LAST
  // place they exist: the visitor's next hop is WhatsApp, which carries
  // nothing but the prefilled text. Anything not captured on this line is
  // gone for good (0108).
  utm_source?: Param; utm_medium?: Param; utm_campaign?: Param;
  utm_term?: Param; utm_content?: Param; fbclid?: Param;
};

export default async function ChatBridgePage({ searchParams }: { searchParams: Promise<ChatParams> }) {
  // Next hands back string[] when a param is repeated (?src=a&src=b) — anyone
  // can append one, so treating it as a string would throw and render this paid
  // destination as an error page. Take the first value.
  const sp = await searchParams;
  const one = (v: Param) => (Array.isArray(v) ? v[0] : v) ?? "";
  const raw = one(sp.src);

  // Session-level attribution (0078). The landing page forwards this visitor's
  // sclx_id and GCLID; carrying them into WhatsApp is what lets the lead be
  // graded by Google Ads bidding instead of arriving anonymous.
  //
  // Bounded before storage: these arrive on a public URL, so an over-long or
  // junk value must cost a truncated column value and nothing more. Whatever
  // happens, the visitor still gets a working link — a lead that arrives
  // ungraded is vastly better than a visitor who bounces.
  // Bounded here rather than in the column, so a hostile URL costs a
  // truncated string and never a rejected insert — a visitor must not lose
  // their way to WhatsApp over a tracking value.
  const cap = (v: Param, n = 256) => one(v).slice(0, n) || null;

  const target = await resolveBridgeTarget(raw, {
    sclxId: one(sp.sclx).slice(0, 64) || null,
    gclid: one(sp.gclid).slice(0, 200) || null,
    pagePath: "/chat",
    utm: {
      source: cap(sp.utm_source), medium: cap(sp.utm_medium),
      campaign: cap(sp.utm_campaign), term: cap(sp.utm_term),
      content: cap(sp.utm_content), fbclid: cap(sp.fbclid),
    },
  }).catch(() => null);

  // A tracked source that doesn't resolve still opens a working chat (just
  // unattributed), so the ad is never wasted — but it means an ad URL is
  // pointing at a source that no longer exists, which is worth knowing.
  if (raw && target && !target.source) {
    // raw is attacker-controlled: strip everything outside printable ASCII so
    // control chars / zero-widths can't forge or hide log lines.
    console.warn(`[chat] no Handle Hub source matches src="${raw.replace(/[^\x20-\x7e]/g, "?").slice(0, 80)}" — chat opens unattributed`);
  }

  return (
    <main className="min-h-screen flex items-center justify-center px-4 py-10 bg-canvas">
      <div className="w-full max-w-sm space-y-4">
        <div className="bg-white rounded-card border border-line p-7 space-y-6 text-center">
          <div className="flex flex-col items-center gap-3">
            <div className="w-12 h-12 rounded-control bg-gradient-to-br from-brand-600 to-brand-900 flex items-center justify-center">
              <MessageSquare className="w-6 h-6 text-white" />
            </div>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wide text-ink-600">AnalytixLabs</p>
              <h1 className="text-xl font-bold text-ink-900 mt-0.5">Chat with us on WhatsApp</h1>
              {/* Honest about the AI: isAiEnabled() defaults ON, so the first
                  reply is the assistant's, not a person's. */}
              <p className="text-sm text-ink-600 mt-1">
                Our assistant replies instantly, and the team picks up from there.
              </p>
            </div>
          </div>

          {target ? (
            <>
              <a
                href={target.link}
                className="w-full py-3 rounded-control bg-brand-700 hover:bg-brand-900 text-white font-semibold flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-700 focus-visible:ring-offset-2"
              >
                <MessageSquare className="w-4 h-4" /> Start the chat
              </a>
              {/* Desktop, in-app webviews and phones without WhatsApp never
                  follow the deep link — leave them something to act on. */}
              <p className="text-[11px] text-ink-600">
                Opens in WhatsApp. Or message us at{" "}
                <span className="font-mono font-semibold text-ink-900">+{target.entryPoint.number}</span>
              </p>
            </>
          ) : (
            // No usable entry point — say so plainly rather than render a dead button.
            <p className="text-sm text-ink-600">
              WhatsApp chat isn&apos;t set up yet. Please try again shortly.
            </p>
          )}
        </div>

        {/* Google reviews ad destinations for a recognisable business identity;
            a bare CTA with no owner reads as thin content. */}
        <p className="text-[11px] text-ink-600 text-center">
          AnalytixLabs ·{" "}
          <a href="https://www.analytixlabs.co.in" className="underline underline-offset-2 hover:text-ink-900">
            analytixlabs.co.in
          </a>
        </p>
      </div>
    </main>
  );
}
