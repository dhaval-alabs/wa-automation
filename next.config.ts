import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Allow remote images (uploaded header/banner images on Supabase storage).
  images: { remotePatterns: [{ protocol: "https", hostname: "**" }] },
};

export default nextConfig;
