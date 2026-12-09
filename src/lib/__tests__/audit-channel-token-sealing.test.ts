// Backend audit, 9 Dec 2026 (WABA-012).
//
// Every number's Meta access token sat in wa_channels.access_token as plain
// text, so a database or backup leak handed over live tokens for every
// business. Tokens are now sealed (AES-256-GCM) with CHANNEL_TOKEN_KEY, a key
// of its own rather than one derived from ADMIN_JWT_SECRET (audit WABA-032).
//
// Rolled out without a flag day: with no key set nothing changes; once the
// key is set, new and re-saved tokens are sealed and old plain ones still read
// until scripts/seal-channel-tokens.mjs seals them.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { sealToken, openToken } from "../channeltoken";

const KEY = "test-key-0123456789abcdef0123456789abcdef";
let saved: string | undefined;
beforeEach(() => { saved = process.env.CHANNEL_TOKEN_KEY; });
afterEach(() => { if (saved === undefined) delete process.env.CHANNEL_TOKEN_KEY; else process.env.CHANNEL_TOKEN_KEY = saved; });

describe("sealing", () => {
  it("with a key, a token is stored sealed and reads back the same", () => {
    process.env.CHANNEL_TOKEN_KEY = KEY;
    const s = sealToken(" EAAGtoken123 ");
    expect(s.startsWith("ct1.")).toBe(true);
    expect(s).not.toContain("EAAGtoken123");
    expect(openToken(s)).toBe("EAAGtoken123");
  });

  it("two seals of one token differ (fresh IV each time)", () => {
    process.env.CHANNEL_TOKEN_KEY = KEY;
    expect(sealToken("abc")).not.toBe(sealToken("abc"));
  });

  it("without a key, nothing changes: tokens stay plain", () => {
    delete process.env.CHANNEL_TOKEN_KEY;
    expect(sealToken("EAAGtoken")).toBe("EAAGtoken");
    expect(openToken("EAAGtoken")).toBe("EAAGtoken");
  });

  it("an old plain token still reads once the key is set", () => {
    process.env.CHANNEL_TOKEN_KEY = KEY;
    expect(openToken("EAAGplain")).toBe("EAAGplain");
  });

  it("a sealed token with no key or the wrong key reads as no token, never as garbage", () => {
    process.env.CHANNEL_TOKEN_KEY = KEY;
    const s = sealToken("EAAGtoken");
    delete process.env.CHANNEL_TOKEN_KEY;
    expect(openToken(s)).toBe("");
    process.env.CHANNEL_TOKEN_KEY = "a-different-key-entirely-0000000000";
    expect(openToken(s)).toBe("");
  });

  it("an empty token stays empty (the web-chat row)", () => {
    process.env.CHANNEL_TOKEN_KEY = KEY;
    expect(sealToken("")).toBe("");
  });
});

describe("wiring", () => {
  const ch = readFileSync(`${process.cwd()}/src/lib/channels.ts`, "utf8");
  it("the one read goes through openToken", () => {
    expect(ch).toMatch(/token: openToken\(r\.access_token as string/);
  });
  it("no token is written unsealed", () => {
    expect(ch).not.toMatch(/access_token: input\.token\.trim\(\)/);
    expect(ch).not.toMatch(/access_token: token\.trim\(\)/);
  });
});

describe("the script twin agrees with the app", () => {
  it("a token sealed by the app opens in the script, and the other way round", async () => {
    const twin = await import("../../../scripts/lib/channeltoken.mjs");
    process.env.CHANNEL_TOKEN_KEY = KEY;
    expect(twin.openToken(sealToken("EAAGapp"), KEY)).toBe("EAAGapp");
    expect(openToken(twin.sealToken("EAAGscript", KEY))).toBe("EAAGscript");
  });
});
