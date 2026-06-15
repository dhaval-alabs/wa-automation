import type { NextConfig } from "next";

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
  // Allow remote images (uploaded header/banner images on Supabase storage).
  images: { remotePatterns: [{ protocol: "https", hostname: "**" }] },
  // These do native/global work that breaks when webpack bundles them into a
  // server route — load them via Node's require at runtime instead.
  serverExternalPackages: ["pdf-parse", "pdfjs-dist", "mammoth", "cheerio"],
  // Ship the migration SQL files with the setup-diagnostics route so it can
  // read & offer them for copy-paste in production (not traced automatically).
  outputFileTracingIncludes: {
    "/api/admin/system/setup": ["./supabase/migrations/**"],
  },
};

export default nextConfig;
