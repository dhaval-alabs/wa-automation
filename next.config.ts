import type { NextConfig } from "next";

// Allowed remote-image hosts for the Next image optimizer: the project's
// Supabase storage host (derived from the env URL) plus Meta CDNs (IG profile
// pics). Replaces a wildcard "**" that made /_next/image an open proxy.
const supabaseHost = (() => {
  try { return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").hostname || undefined; }
  catch { return undefined; }
})();
const IMAGE_HOSTS = [
  ...(supabaseHost ? [{ protocol: "https" as const, hostname: supabaseHost }] : []),
  { protocol: "https" as const, hostname: "**.cdninstagram.com" },
  { protocol: "https" as const, hostname: "**.fbcdn.net" },
];

// Baseline security headers (clickjacking, MIME sniffing, transport pinning,
// referrer leakage). Frame protection is applied separately so two pages that
// are MEANT to be embedded still can be — see FRAMEABLE below.
const BASE_HEADERS = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
  // Keep this subdomain out of Google. It is an internal platform that was
  // ranking under the AnalytixLabs brand in site: queries.
  //
  // ── Why a header and not robots.txt ───────────────────────────────────────
  //
  // The instinct is Disallow: / , and it is the one move that cannot work
  // here. The pages are ALREADY indexed, and Google has to crawl a page to
  // see that it should drop it. Disallow stops the crawl, so the instruction
  // is never read and the pages sit in the index indefinitely, labelled
  // "Indexed, though blocked by robots.txt". There is deliberately no
  // robots.txt in this repo; leaving it absent is what lets this work.
  //
  // ── Why a header and not only the meta tag ────────────────────────────────
  //
  // The root layout carries the meta tag too, and the two are not redundant:
  // a meta tag exists only in HTML. This header also covers API responses,
  // uploaded PDFs and images served from this domain, which a meta tag can
  // never reach.
  //
  // nofollow is safe here — an internal tool has no link equity to pass.
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
];
const FRAME_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
];

// The two pages that exist to be embedded, and therefore cannot carry frame
// protection. Everything else does.
//
//   /crm/chat   the conversation panel, iframed inside LeadSquared.
//   /chat       the WhatsApp bridge. It is the link we hand out for email
//               templates, ad destinations and anywhere else that is not a
//               browser address bar, because those places follow a link and
//               render what comes back. A wa.me URL cannot survive that —
//               wa.me returns X-Frame-Options: DENY of its own, so an email
//               builder previewing the destination shows "wa.me refused to
//               connect" and the marketer concludes the link is broken. This
//               page is the on-domain answer: it renders, and the person taps
//               through themselves.
//
// Framing it is safe in a way that framing the portal is not. There is no
// session here, nothing to authorise and nothing to change: the only action on
// the page is a link to WhatsApp, and the worst a clickjack achieves is
// opening WhatsApp with a message addressed to the business that published the
// link. Every byte of it is already served to anyone who asks.
//
// Anchored with (?:/|$) so the exemption covers the page and its sub-paths and
// NOTHING ELSE. Unanchored, a future /chatbot or /crm/chats would inherit the
// exemption silently and be frameable without anybody deciding that — which is
// why frame-headers.test.ts exists.
const FRAMEABLE = ["crm/chat", "chat"];
const FRAME_PROTECTED = `/((?!${FRAMEABLE.map(p => `${p}(?:/|$)`).join("|")}).*)`;

// ── Content-Security-Policy, in REPORT-ONLY mode ────────────────────────────
//
// Nothing here blocks anything yet. It is a separate header from the enforced
// `frame-ancestors 'none'` above, so the two coexist: that one is live, this
// one only reports. Turning it on in one step on a production portal, with no
// idea what it would break, is how a security header takes down a dashboard.
//
// ── What enforcing it would actually buy ────────────────────────────────────
//
// Not protection from XSS. This app has no nonce plumbing, and Next.js ships
// inline bootstrap scripts, so `script-src` has to keep 'unsafe-inline' and an
// injected <script> would still run. Saying otherwise would be the worst
// outcome here: a control that is believed and does not work.
//
// What it does buy is the SECOND half of almost every real XSS: the payload
// that loads its actual code from the attacker's domain, and the one that
// posts the stolen data back. `script-src 'self'` stops the first and
// `connect-src` stops the second, which turns most copy-pasted payloads into
// nothing. That is worth having, and it is worth being precise that it is a
// containment measure rather than a cure.
//
// ── The allowlist is what the app really loads ──────────────────────────────
//
//   fonts.googleapis / gstatic  globals.css imports Inter
//   basemaps.cartocdn           the radius map's tiles
//   supabase host               uploaded media, and the REST/realtime socket
//   cdninstagram / fbcdn        Instagram profile pictures in the inbox
//
// Anything reported that is NOT on this list is either a dependency nobody
// documented or somebody else's script, and both are worth a look.
const SUPA = supabaseHost ? [`https://${supabaseHost}`, `wss://${supabaseHost}`] : ["https://*.supabase.co", "wss://*.supabase.co"];
const META_CDN = ["https://*.cdninstagram.com", "https://*.fbcdn.net"];

const CSP_REPORT_ONLY = [
  "default-src 'self'",
  "base-uri 'self'",                       // stops an injected <base> rewriting every relative URL
  "object-src 'none'",                     // no Flash/applet/embed, ever
  "form-action 'self'",                    // an injected form cannot post credentials off-site
  "frame-src 'none'",
  "script-src 'self' 'unsafe-inline'",     // 'unsafe-inline': Next's own bootstrap; see above
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  `img-src 'self' data: blob: https://*.basemaps.cartocdn.com ${[...SUPA.filter(u => u.startsWith("https")), ...META_CDN].join(" ")}`,
  `media-src 'self' data: blob: ${SUPA.filter(u => u.startsWith("https")).join(" ")}`,
  `connect-src 'self' ${SUPA.join(" ")}`,
  "report-uri /api/csp-report",
].join("; ");

const nextConfig: NextConfig = {
  poweredByHeader: false,    // don't advertise the framework/version
  async headers() {
    return [
      { source: "/:path*", headers: [...BASE_HEADERS, { key: "Content-Security-Policy-Report-Only", value: CSP_REPORT_ONLY }] },
      // Frame protection everywhere except the pages meant to be embedded.
      { source: FRAME_PROTECTED, headers: FRAME_HEADERS },
    ];
  },
  // Verification builds (`NEXT_DIST_DIR=.next-build npm run build`) write to a
  // separate folder so they can't corrupt a running dev server's .next cache.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Scope the Next image optimizer to known hosts (Supabase storage for uploads,
  // Meta CDNs for IG profile pics) instead of "**", which turned /_next/image
  // into an open proxy for any host. The app renders images via plain <img>, so
  // this never affects rendering.
  images: { remotePatterns: IMAGE_HOSTS },
  // These do native/global work that breaks when webpack bundles them into a
  // server route — load them via Node's require at runtime instead.
  serverExternalPackages: ["pdf-parse", "pdfjs-dist", "mammoth", "cheerio"],
  // Ship the migration SQL files with the setup-diagnostics route so it can
  // read & offer them for copy-paste in production (not traced automatically).
  outputFileTracingIncludes: {
    "/api/admin/system/setup": ["./supabase/migrations/**"],
    // pdfjs (via pdf-parse) loads its worker with a DYNAMIC import that Next's
    // file-tracing can't follow, so the worker .mjs is missing from the Vercel
    // bundle → "Setting up fake worker failed: Cannot find module …pdf.worker
    // .mjs". Force-include the legacy build (worker + main) for the KB ingest.
    "/api/admin/kb": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"],
  },
};

export default nextConfig;
