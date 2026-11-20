import type { NextConfig } from "next";

// Allowed remote-image hosts for the Next image optimizer: the project's
// Supabase storage host (derived from the env URL) plus Meta CDNs (IG profile
// pics). Replaces a wildcard "**" that made /_next/image an open proxy.
const supabaseHost = (() => {
  try { return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").hostname || undefined; }
  catch { return undefined; }
})();
// Our files' own domain on Cloudflare R2 (R2_PUBLIC_BASE_URL), when set.
const r2Host = (() => { try { return new URL((process.env.R2_PUBLIC_BASE_URL ?? "").trim()).hostname || null; } catch { return null; } })();
const IMAGE_HOSTS = [
  ...(supabaseHost ? [{ protocol: "https" as const, hostname: supabaseHost }] : []),
  ...(r2Host ? [{ protocol: "https" as const, hostname: r2Host }] : []),
  { protocol: "https" as const, hostname: "**.cdninstagram.com" },
  { protocol: "https" as const, hostname: "**.fbcdn.net" },
];

// helmet's CSP minus everything that would break Next.js (its script-src
// 'self' blocks Next's inline bootstrap). Plugins, and an injected <base>
// rewriting every relative URL, are refused outright. The rest of the policy
// runs report-only — see CSP_REPORT_ONLY.
const ENFORCED_CSP = "object-src 'none'; base-uri 'self'";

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
  // ── helmet()'s defaults ─────────────────────────────────────────────────
  //
  // This is Next.js, so there is no Express app to call app.use(helmet()) on;
  // these are the headers helmet would set, set here instead. HSTS, nosniff,
  // X-Permitted-Cross-Domain-Policies and the frame headers are above (ours
  // are stricter than helmet's). Three of helmet's defaults are deliberately
  // NOT copied as-is — see COOP, CORP and the CSP below.
  { key: "Origin-Agent-Cluster", value: "?1" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
  { key: "X-Download-Options", value: "noopen" },
  { key: "X-XSS-Protection", value: "0" },   // the old XSS auditor caused leaks; helmet turns it off
  // The enforced part of helmet's CSP that cannot break a page. The frame
  // rule below repeats it with frame-ancestors added: Next lets the later
  // rule's value win for the same header, it does not send both.
  { key: "Content-Security-Policy", value: ENFORCED_CSP },
];
const FRAME_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: `frame-ancestors 'none'; ${ENFORCED_CSP}` },
];

// helmet sends Cross-Origin-Opener-Policy: same-origin, which would break
// both popups the portal opens:
//
//   • the Facebook SDK (Embedded Signup, Messenger) — same-origin cuts the
//     popup off from the page that opened it. Meta's own guidance is
//     same-origin-allow-popups, which is what pages get here;
//   • the Instagram login popup, whose result page is an /api route that
//     reports back through window.opener (igpopup.ts). Any COOP on that
//     response severs window.opener, so /api gets none — COOP only means
//     something on pages anyway.
const PAGE_ONLY = "/((?!api/).*)";
const COOP_HEADERS = [{ key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" }];

// helmet also sends Cross-Origin-Resource-Policy: same-origin on everything.
// Site-wide that would block the web-chat widget's loader.js, which customer
// websites load with a plain <script src>. It is set only where it protects
// something: the signed-in APIs, so no other site can pull their responses
// into its own page.
const PRIVATE_API = "/api/(admin|owner)/:path*";
const CORP_HEADERS = [{ key: "Cross-Origin-Resource-Policy", value: "same-origin" }];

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
// Cloudflare R2: files are shown from our media domain, and the browser PUTs
// uploads straight to the private staging bucket on the account's S3 endpoint.
const R2_PUBLIC = /^https:\/\/[a-z0-9.-]+$/i.test((process.env.R2_PUBLIC_BASE_URL ?? "").trim().replace(/\/+$/, "")) ? [(process.env.R2_PUBLIC_BASE_URL ?? "").trim().replace(/\/+$/, "")] : [];
const R2_UPLOAD = /^[0-9a-f]{32}$/i.test((process.env.R2_ACCOUNT_ID ?? "").trim()) ? [`https://${(process.env.R2_ACCOUNT_ID ?? "").trim()}.r2.cloudflarestorage.com`] : [];

const CSP_REPORT_ONLY = [
  "default-src 'self'",
  "base-uri 'self'",                       // stops an injected <base> rewriting every relative URL
  "object-src 'none'",                     // no Flash/applet/embed, ever
  "form-action 'self'",                    // an injected form cannot post credentials off-site
  "frame-src 'none'",
  "script-src 'self' 'unsafe-inline'",     // 'unsafe-inline': Next's own bootstrap; see above
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  `img-src 'self' data: blob: https://*.basemaps.cartocdn.com ${[...SUPA.filter(u => u.startsWith("https")), ...R2_PUBLIC, ...META_CDN].join(" ")}`,
  `media-src 'self' data: blob: ${[...SUPA.filter(u => u.startsWith("https")), ...R2_PUBLIC].join(" ")}`,
  `connect-src 'self' ${[...SUPA, ...R2_UPLOAD].join(" ")}`,
  "report-uri /api/csp-report",
].join("; ");

const nextConfig: NextConfig = {
  poweredByHeader: false,    // don't advertise the framework/version
  async headers() {
    return [
      { source: "/:path*", headers: [...BASE_HEADERS, { key: "Content-Security-Policy-Report-Only", value: CSP_REPORT_ONLY }] },
      // Frame protection everywhere except the pages meant to be embedded.
      { source: FRAME_PROTECTED, headers: FRAME_HEADERS },
      { source: PAGE_ONLY, headers: COOP_HEADERS },
      { source: PRIVATE_API, headers: CORP_HEADERS },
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
