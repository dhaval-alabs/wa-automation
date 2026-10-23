// Who is allowed to put this site in an iframe.
//
// Frame protection is applied by EXCLUSION: one rule in next.config.ts covers
// every path except the two pages built to be embedded. That is a security
// header whose correctness lives entirely in a regex, and a regex nobody tests
// is how a whole portal quietly becomes frameable — the failure is invisible,
// because a missing X-Frame-Options breaks nothing and shows nowhere.
//
// So this compiles the real `source` string with the matcher Next itself uses,
// and states which paths come out protected.
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import nextConfig from "../../../next.config";

// Next compiles a header `source` with its own bundled path-to-regexp, which
// ships no types. Reaching for it through require, rather than reimplementing
// the conversion here, is the whole point: a test that re-derives the regex
// would only prove this file agrees with itself.
const { pathToRegexp } = createRequire(import.meta.url)("next/dist/compiled/path-to-regexp") as {
  pathToRegexp: (source: string) => RegExp;
};

async function frameMatcher(): Promise<RegExp> {
  const rules = await nextConfig.headers!();
  const rule = rules.find(r => r.headers.some(h => h.key === "X-Frame-Options"));
  expect(rule, "no rule sets X-Frame-Options at all").toBeTruthy();
  expect(rule!.headers.find(h => h.key === "X-Frame-Options")!.value).toBe("DENY");
  // Both halves must travel together: X-Frame-Options is the old header some
  // browsers still honour, frame-ancestors is the one the modern ones read.
  expect(rule!.headers.find(h => h.key === "Content-Security-Policy")!.value)
    .toMatch(/^frame-ancestors 'none'(;|$)/);
  return pathToRegexp(rule!.source);
}

describe("frame protection", () => {
  it("covers the portal, the public routes and the legal pages", async () => {
    const re = await frameMatcher();
    for (const p of [
      "/", "/admin", "/admin/settings", "/login", "/signup",
      "/legal/privacy", "/s/emailtemplates", "/r/abc123", "/g/masterclass",
      "/api/contacts", "/crm", "/crm/insights", "/crm/broadcast",
    ]) {
      expect(re.test(p), `${p} MUST be frame-protected`).toBe(true);
    }
  });

  it("exempts exactly the two pages that exist to be embedded", async () => {
    // /crm/chat is iframed by LeadSquared. /chat is the WhatsApp bridge handed
    // out in email templates and ad destinations, where whatever receives the
    // link renders it — and a wa.me URL cannot be rendered, because wa.me
    // refuses framing itself.
    const re = await frameMatcher();
    for (const p of ["/chat", "/chat/", "/crm/chat", "/crm/chat/anything"]) {
      expect(re.test(p), `${p} must stay frameable`).toBe(false);
    }
  });

  it("does not leak the exemption to a path that merely starts the same way", async () => {
    // The reason the pattern is anchored with (?:/|$). Unanchored, every one of
    // these would inherit the exemption the day somebody added the route, and
    // nothing would say so.
    const re = await frameMatcher();
    for (const p of ["/chatbot", "/chats", "/chat-admin", "/crm/chatx", "/crm/chats"]) {
      expect(re.test(p), `${p} must NOT inherit the exemption`).toBe(true);
    }
  });

  it("keeps the baseline headers on everything, including the frameable pages", async () => {
    // Dropping frame protection must not drop nosniff or HSTS with it.
    const rules = await nextConfig.headers!();
    const base = rules.find(r => r.headers.some(h => h.key === "Strict-Transport-Security"))!;
    const re = pathToRegexp(base.source);
    for (const p of ["/chat", "/crm/chat", "/admin", "/"]) {
      expect(re.test(p), `${p} must keep the baseline headers`).toBe(true);
    }
    expect(base.headers.map(h => h.key)).toContain("X-Content-Type-Options");
  });
});
