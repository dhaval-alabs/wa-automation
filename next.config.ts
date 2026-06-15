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

const nextConfig: NextConfig = {
  poweredByHeader: false,    // don't advertise the framework/version
  async headers() {
    return [
      { source: "/:path*", headers: BASE_HEADERS },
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
