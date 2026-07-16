import { describe, it, expect } from "vitest";
import { newOtpCode, hashOtp, safeEqual } from "../otp";

describe("otp primitives", () => {
  it("generates 6-digit codes (leading zeros kept)", () => {
    for (let i = 0; i < 200; i++) expect(newOtpCode()).toMatch(/^\d{6}$/);
  });

  it("hash is deterministic and keyed by phone, code, and secret", () => {
    const h = hashOtp("919876543210", "482913", "pepper");
    expect(h).toBe(hashOtp("919876543210", "482913", "pepper"));
    expect(h).not.toBe(hashOtp("919876543211", "482913", "pepper"));   // other phone
    expect(h).not.toBe(hashOtp("919876543210", "482914", "pepper"));   // other code
    expect(h).not.toBe(hashOtp("919876543210", "482913", "other"));    // other secret
    expect(h).toMatch(/^[0-9a-f]{64}$/);                               // sha256 hex
  });

  it("safeEqual: equal, unequal, and length-mismatch inputs", () => {
    expect(safeEqual("abc123", "abc123")).toBe(true);
    expect(safeEqual("abc123", "abc124")).toBe(false);
    expect(safeEqual("abc123", "abc1234")).toBe(false);
    expect(safeEqual("", "")).toBe(true);
  });
});
