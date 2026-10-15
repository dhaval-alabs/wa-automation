// Keeping this subdomain out of Google.
//
// waba.analytixlabs.co.in is an internal platform that was ranking under the
// AnalytixLabs brand. Deindexing it is three signals that must agree, and
// every one of them fails silently:
//
//   · a header that stops being applied
//   · a page that sets robots: { index: true } and overrides the layout
//   · a robots.txt that blocks the crawl
//
// The third is the trap, and it is the one a well-meaning person reaches for
// first. The pages are ALREADY indexed, and Google must crawl a page to learn
// it should drop it. "Disallow: /" prevents the crawl, so the noindex is
// never read and the pages stay in the index indefinitely as "Indexed, though
// blocked by robots.txt" — strictly worse than doing nothing, and the symptom
// is that nothing happens for months.
//
// Nobody notices any of these from inside the app. Hence a test.
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import nextConfig from "../../../next.config";

const { pathToRegexp } = createRequire(import.meta.url)("next/dist/compiled/path-to-regexp") as {
  pathToRegexp: (source: string) => RegExp;
};

const ROOT = path.resolve(__dirname, "../../..");

describe("the X-Robots-Tag header", () => {
  it("is set, and says noindex", async () => {
    const rules = await nextConfig.headers!();
    const rule = rules.find(r => r.headers.some(h => h.key === "X-Robots-Tag"));
    expect(rule, "nothing sets X-Robots-Tag — the site is indexable").toBeTruthy();
    expect(rule!.headers.find(h => h.key === "X-Robots-Tag")!.value).toMatch(/noindex/);
  });

  it("covers every route, including the ones a meta tag cannot reach", async () => {
    // The whole reason for a header rather than only the markup: an API
    // response, an uploaded PDF and an image have no <head> to put a tag in,
    // and all three are served from this domain.
    const rules = await nextConfig.headers!();
    const rule = rules.find(r => r.headers.some(h => h.key === "X-Robots-Tag"))!;
    const re = pathToRegexp(rule.source);
    for (const p of [
      "/", "/admin", "/admin/settings", "/login", "/signup", "/chat",
      "/crm/chat", "/r/abc123", "/s/emailtemplates", "/legal/privacy",
      "/api/contacts", "/api/widget/message",
    ]) {
      expect(re.test(p), `${p} would still be indexable`).toBe(true);
    }
  });
});

describe("the root layout", () => {
  // Read as source rather than imported: layout.tsx is a React component and
  // this suite has no JSX transform. The metadata export is a plain literal,
  // so the text is a fair reading of it — and what matters is that the keys
  // are present and false, which is exactly what a careless edit removes.
  const layout = fs.readFileSync(path.join(ROOT, "src/app/layout.tsx"), "utf8");

  it("declares noindex in the markup too", () => {
    expect(layout).toMatch(/robots:\s*\{/);
    expect(layout).toMatch(/index:\s*false/);
    expect(layout).toMatch(/follow:\s*false/);
  });

  it("names googleBot explicitly", () => {
    expect(layout).toMatch(/googleBot:\s*\{[^}]*index:\s*false/);
  });
});

describe("nothing quietly turns indexing back on", () => {
  const pageFiles = (dir: string): string[] => {
    const out: string[] = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...pageFiles(full));
      else if (/^(page|layout)\.tsx?$/.test(e.name)) out.push(full);
    }
    return out;
  };

  it("no page or layout sets index: true", () => {
    // A page's own `robots` REPLACES the layout's rather than merging, so one
    // of these would deindex everything except itself — and look like nothing.
    const offenders = pageFiles(path.join(ROOT, "src/app"))
      .filter(f => /index:\s*true/.test(fs.readFileSync(f, "utf8")))
      .map(f => path.relative(ROOT, f));
    expect(offenders, `these re-enable indexing: ${offenders.join(", ")}`).toEqual([]);
  });
});

describe("crawling stays allowed, which is what makes the noindex work", () => {
  const robotsFiles = [
    "public/robots.txt",
    "src/app/robots.ts", "src/app/robots.tsx", "src/app/robots.js",
  ].map(f => path.join(ROOT, f)).filter(f => fs.existsSync(f));

  it("no robots file blocks the crawler", () => {
    // Adding "Disallow: /" here is the one change that would undo all of the
    // above — Google would stop crawling, never read the noindex, and leave
    // the pages in the index. If a robots file is ever added for some other
    // reason, it must not disallow everything.
    for (const f of robotsFiles) {
      const body = fs.readFileSync(f, "utf8");
      expect(/disallow:\s*\/\s*$/im.test(body), `${path.relative(ROOT, f)} blocks the crawl, so the noindex will never be seen`).toBe(false);
    }
  });

  it("records that there is currently no robots file at all", () => {
    // Absent is the state we want and the state the fix assumes. If this
    // fails, the test above becomes the thing that matters.
    expect(robotsFiles.map(f => path.relative(ROOT, f))).toEqual([]);
  });
});

describe("vercel.json does not contradict the header", () => {
  it("sets no X-Robots-Tag of its own", () => {
    const f = path.join(ROOT, "vercel.json");
    if (!fs.existsSync(f)) return;
    expect(fs.readFileSync(f, "utf8")).not.toMatch(/x-robots-tag/i);
  });
});
