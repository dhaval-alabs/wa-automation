// The widget renders on the CUSTOMER'S website. An attribute that can be
// escaped out of is an XSS on their origin, not ours.
//
// loader.js's existing esc() round-trips through textContent, which escapes
// & < > and nothing else — so it never escaped the double quote that seven
// quoted attributes depended on. These tests cover the replacement, and the
// parity block keeps the copy embedded in the generated JS honest.
import { describe, it, expect } from "vitest";
import { escAttr, ESC_ATTR_JS, safeUrl, SAFE_URL_JS } from "@/lib/widgetescape";

// The embedded source, brought to life so it can be tested as behaviour
// rather than as a string that merely looks right.
const embeddedEscAttr = new Function(`${ESC_ATTR_JS}; return escAttr;`)() as (s: unknown) => string;
const embeddedSafeUrl = new Function(`${SAFE_URL_JS}; return safeUrl;`)() as (s: unknown) => string;

describe("escAttr — a value cannot leave its attribute", () => {
  it("escapes the double quote that esc() let through", () => {
    expect(escAttr('a"b')).toBe("a&quot;b");
  });

  it("neutralises the real payload shape", () => {
    // Unescaped this closes src= and adds an event handler.
    const payload = 'https://x.test/a"onerror="alert(1)';
    const out = escAttr(payload);
    expect(out).not.toContain('"');
    expect(`<img src="${out}">`).toBe('<img src="https://x.test/a&quot;onerror=&quot;alert(1)">');
  });

  it("escapes the single quote too, for single-quoted attributes", () => {
    expect(escAttr("a'b")).toBe("a&#39;b");
  });

  it("escapes angle brackets", () => {
    expect(escAttr("<script>")).toBe("&lt;script&gt;");
  });

  it("escapes & FIRST so nothing is double-escaped", () => {
    // If & were escaped last, this would come back as &amp;amp; / &amp;quot;.
    expect(escAttr('&"')).toBe("&amp;&quot;");
    expect(escAttr("&amp;")).toBe("&amp;amp;");
  });

  it("leaves an ordinary URL untouched", () => {
    const u = "https://cdn.test/logo.png?v=2";
    expect(escAttr(u)).toBe(u);
  });

  it("handles null and undefined without throwing", () => {
    expect(escAttr(null)).toBe("");
    expect(escAttr(undefined)).toBe("");
  });
});

describe("safeUrl — escaping is not a scheme check", () => {
  it("passes http and https", () => {
    expect(safeUrl("https://a.test/x")).toBe("https://a.test/x");
    expect(safeUrl("http://a.test/x")).toBe("http://a.test/x");
  });

  it("rejects javascript:, which needs no quote to be dangerous", () => {
    expect(safeUrl("javascript:alert(1)")).toBe("");
    expect(safeUrl("JaVaScRiPt:alert(1)")).toBe("");
  });

  it("rejects data: and vbscript:", () => {
    expect(safeUrl("data:text/html,<script>alert(1)</script>")).toBe("");
    expect(safeUrl("vbscript:msgbox(1)")).toBe("");
  });

  it("rejects a leading-whitespace/control-char bypass", () => {
    // "\njavascript:..." is still executed by browsers after trimming.
    expect(safeUrl("\njavascript:alert(1)")).toBe("");
    expect(safeUrl("\u0001javascript:alert(1)")).toBe("");
  });

  it("rejects a protocol-relative URL", () => {
    expect(safeUrl("//evil.test/x")).toBe("");
  });

  it("accepts a whitespace-padded URL (trim is a convenience, not a control)", () => {
    // The anchored allowlist is what provides the security: leading junk
    // simply fails to match. trim() exists so a URL pasted with a stray
    // space or newline still works, and this pins that behaviour — without
    // it, nothing distinguished trim() from no trim() at all.
    expect(safeUrl("  https://cdn.test/logo.png  ")).toBe("https://cdn.test/logo.png");
    expect(safeUrl("\nhttps://cdn.test/logo.png")).toBe("https://cdn.test/logo.png");
  });
});

// ── The two copies must never drift ─────────────────────────────────────────
//
// The loader is assembled as a string, so it embeds SOURCE rather than
// importing. This runs the embedded source and the module's own function over
// the same inputs and demands identical answers, so editing one without the
// other fails here rather than in a customer's page.
describe("the copy embedded in loader.js behaves identically", () => {
  const cases = [
    'a"b', "a'b", "<script>", "&", "&amp;", '&"<>\'',
    "https://cdn.test/logo.png?v=2",
    'https://x.test/a"onerror="alert(1)',
    "", "plain text", "already&quot;escaped",
    " nbsp", "emoji 🎉", "line\nbreak",
  ];

  for (const c of cases) {
    it(`escAttr parity: ${JSON.stringify(c)}`, () => {
      expect(embeddedEscAttr(c)).toBe(escAttr(c));
    });
  }

  it("escAttr parity on null/undefined", () => {
    expect(embeddedEscAttr(null)).toBe(escAttr(null));
    expect(embeddedEscAttr(undefined)).toBe(escAttr(undefined));
  });

  const urls = [
    "https://a.test/x", "http://a.test/x", "javascript:alert(1)",
    "JaVaScRiPt:alert(1)", "data:text/html,x", "//evil.test/x",
    "\njavascript:alert(1)", "\u0001javascript:alert(1)", "", "not a url",
    "  https://cdn.test/logo.png  ", "\nhttps://cdn.test/logo.png",
  ];

  for (const u of urls) {
    it(`safeUrl parity: ${JSON.stringify(u)}`, () => {
      expect(embeddedSafeUrl(u)).toBe(safeUrl(u));
    });
  }
});

// ── Defense in depth: the value is also refused on the way in ───────────────
//
// The loader escaping above is the fix. This is the second wall: a stored
// widget config should never HOLD a payload, so that a future call site which
// forgets to escape is not instantly exploitable.
describe("sanitizeWidgetConfig — an icon URL cannot carry a quote", () => {
  it("accepts an ordinary https icon", async () => {
    const { sanitizeWidgetConfig } = await import("@/lib/channels");
    expect(sanitizeWidgetConfig({ iconUrl: "https://cdn.test/logo.png" }).iconUrl)
      .toBe("https://cdn.test/logo.png");
  });

  it("rejects the attribute-breakout payload", async () => {
    const { sanitizeWidgetConfig } = await import("@/lib/channels");
    expect(sanitizeWidgetConfig({ iconUrl: 'https://x.test/a"onerror="alert(1)' }).iconUrl)
      .toBeUndefined();
  });

  it("rejects single quotes, angle brackets and backticks", async () => {
    const { sanitizeWidgetConfig } = await import("@/lib/channels");
    for (const bad of [
      "https://x.test/a'b",
      "https://x.test/<script>",
      "https://x.test/a`b",
      "https://x.test/a\\b",
    ]) {
      expect(sanitizeWidgetConfig({ iconUrl: bad }).iconUrl).toBeUndefined();
    }
  });

  it("still rejects a non-https scheme", async () => {
    const { sanitizeWidgetConfig } = await import("@/lib/channels");
    expect(sanitizeWidgetConfig({ iconUrl: "javascript:alert(1)" }).iconUrl).toBeUndefined();
    expect(sanitizeWidgetConfig({ iconUrl: "http://x.test/a.png" }).iconUrl).toBeUndefined();
  });

  it("still accepts query strings and encoded characters", async () => {
    const { sanitizeWidgetConfig } = await import("@/lib/channels");
    const u = "https://cdn.test/logo.png?v=2&size=64%20px";
    expect(sanitizeWidgetConfig({ iconUrl: u }).iconUrl).toBe(u);
  });
});
