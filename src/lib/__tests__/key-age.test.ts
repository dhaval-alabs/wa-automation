import { describe, it, expect } from "vitest";
import { keyWarnings, keyAgeDays, KEY_REPLACE_DAYS, KEY_IDLE_DAYS } from "../keyage";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-17T12:00:00.000Z");
const ago = (d: number) => new Date(NOW - d * DAY).toISOString();

describe("key age warnings", () => {
  it("uses 90 days to replace and 60 days unused", () => {
    expect(KEY_REPLACE_DAYS).toBe(90);
    expect(KEY_IDLE_DAYS).toBe(60);
  });

  it("a young key in use has nothing to say", () => {
    expect(keyWarnings({ createdAt: ago(10), lastUsedAt: ago(1), revokedAt: null }, NOW)).toEqual([]);
  });

  it("a key 90+ days old is due for replacement even while in use", () => {
    const w = keyWarnings({ createdAt: ago(91), lastUsedAt: ago(0), revokedAt: null }, NOW);
    expect(w.map(x => x.kind)).toEqual(["replace"]);
    expect(w[0].text).toMatch(/^91 days old\./);
  });

  it("a key unused for 60+ days, or never used once that old, is flagged as unused", () => {
    expect(keyWarnings({ createdAt: ago(70), lastUsedAt: ago(61), revokedAt: null }, NOW).map(x => x.kind)).toEqual(["idle"]);
    expect(keyWarnings({ createdAt: ago(61), lastUsedAt: null, revokedAt: null }, NOW)[0].text).toMatch(/^Never used in 61 days/);
    expect(keyWarnings({ createdAt: ago(59), lastUsedAt: null, revokedAt: null }, NOW)).toEqual([]);
  });

  it("an old unused key gets both; a revoked key gets none", () => {
    expect(keyWarnings({ createdAt: ago(200), lastUsedAt: ago(100), revokedAt: null }, NOW).map(x => x.kind)).toEqual(["replace", "idle"]);
    expect(keyWarnings({ createdAt: ago(200), lastUsedAt: null, revokedAt: ago(5) }, NOW)).toEqual([]);
  });

  it("an unreadable date gives no age and no false alarm", () => {
    expect(keyAgeDays({ createdAt: "not a date", lastUsedAt: null, revokedAt: null }, NOW)).toBeNull();
    expect(keyWarnings({ createdAt: "not a date", lastUsedAt: null, revokedAt: null }, NOW)).toEqual([]);
  });
});
