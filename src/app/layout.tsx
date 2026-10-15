import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Mindbird — WhatsApp Platform",
  description: "WhatsApp platform — broadcasts, AI replies, flows, forms, and ads",
  // Paired with the X-Robots-Tag header in next.config.ts, which does the
  // real work. This is here for the crawlers that read the markup and not
  // the headers, so the two signals cannot disagree.
  //
  // Inherited by every page. A page that sets its own `robots` REPLACES this
  // rather than merging with it, so a page turning indexing back on would be
  // silent — see robots-noindex.test.ts, which asserts none does.
  robots: {
    index: false,
    follow: false,
    googleBot: { index: false, follow: false },
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
