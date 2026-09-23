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
// referrer leakage). Frame protection is applied separately so the embeddable
// /crm/chat panel can still be iframed by the CRM.
const BASE_HEADERS = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
];
const FRAME_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
];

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
      // Frame protection everywhere EXCEPT the embeddable CRM chat panel.
      { source: "/((?!crm/chat).*)", headers: FRAME_HEADERS },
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
