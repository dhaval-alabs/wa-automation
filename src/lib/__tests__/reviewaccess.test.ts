// A deliberate hole in authentication, for Meta App Review.
//
// One named account may sign in with a password and no second factor, because
// a reviewer cannot complete a TOTP enrolment and the submission would
// otherwise fail on access rather than on merit.
//
// Everything below is about keeping the hole exactly one account wide. The
// realistic failures are not "it doesn't work" — they are "it quietly applies
// to more people than intended" and "it is still on six months later".
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const REVIEWER = "meta-reviewer@example.com";

beforeEach(() => { delete process.env.META_REVIEW_EMAIL; });

async function load() {
  return import("../reviewaccess");
}

describe("off by default", () => {
  it("exempts nobody when the variable is unset", async () => {
    const { isReviewExempt, reviewExemptEmail } = await load();
    expect(reviewExemptEmail()).toBeNull();
    expect(isReviewExempt(REVIEWER)).toBe(false);
    expect(isReviewExempt("owner@example.com")).toBe(false);
  });

  it("treats blank and whitespace as unset, not as a match for everyone", async () => {
    // "" == "" would exempt every account whose email is empty, and more to the
    // point a blank variable must never read as "configured".
    const { isReviewExempt, reviewExemptEmail } = await load();
    for (const v of ["", "   ", "\t"]) {
      process.env.META_REVIEW_EMAIL = v;
      expect(reviewExemptEmail(), JSON.stringify(v)).toBeNull();
      expect(isReviewExempt(""), JSON.stringify(v)).toBe(false);
      expect(isReviewExempt(REVIEWER), JSON.stringify(v)).toBe(false);
    }
  });
});

describe("exactly one account, and no more", () => {
  beforeEach(() => { process.env.META_REVIEW_EMAIL = REVIEWER; });

  it("exempts the named address", async () => {
    const { isReviewExempt } = await load();
    expect(isReviewExempt(REVIEWER)).toBe(true);
  });

  it("matches regardless of case or padding, on both sides", async () => {
    const { isReviewExempt } = await load();
    expect(isReviewExempt("Meta-Reviewer@Example.COM")).toBe(true);
    expect(isReviewExempt("  meta-reviewer@example.com  ")).toBe(true);
    process.env.META_REVIEW_EMAIL = "  Meta-Reviewer@EXAMPLE.com ";
    expect(isReviewExempt(REVIEWER)).toBe(true);
  });

  it("exempts NOBODY else — not the owner, not a lookalike", async () => {
    const { isReviewExempt } = await load();
    for (const other of [
      "owner@example.com",
      "meta-reviewer@example.com.evil.test",   // suffix
      "x-meta-reviewer@example.com",           // prefix
      "meta-reviewer@example.co",              // near miss
      "@example.com",                          // domain alone
      null, undefined, "",
    ]) {
      expect(isReviewExempt(other), String(other)).toBe(false);
    }
  });

  it("is not a list, a domain or a pattern", async () => {
    // A category is what gets forgotten. Widening this should be a decision
    // somebody makes on purpose, not something a comma silently achieves.
    process.env.META_REVIEW_EMAIL = "a@example.com,b@example.com";
    const { isReviewExempt } = await load();
    expect(isReviewExempt("a@example.com")).toBe(false);
    expect(isReviewExempt("b@example.com")).toBe(false);
  });
});

describe("it waives the SECOND factor only", () => {
  const login = readFileSync(join(__dirname, "../../app/api/admin/login/route.ts"), "utf8");

  it("sits AFTER the password check, never before it", () => {
    // If it ran earlier it would be a password bypass, which is a completely
    // different and unacceptable thing.
    // The CALL SITE, not the import — the first `isReviewExempt` in the file is
    // the import statement at the top, which is of course before everything and
    // would make this assertion pass no matter where the check actually ran.
    const creds = login.indexOf("Invalid credentials");
    const bypass = login.indexOf("isReviewExempt(user.email)");
    expect(creds).toBeGreaterThan(-1);
    expect(bypass).toBeGreaterThan(-1);
    expect(bypass).toBeGreaterThan(creds);
  });

  it("only applies where a second factor would otherwise be demanded", () => {
    // Both conditions must gate the same branch, in EITHER order. Pinning the
    // exact spelling made an equivalent reordering fail — a test that breaks on
    // a refactor it should not care about trains people to edit the test
    // instead of reading it.
    const line = login.split("\n").find(l => l.includes("isReviewExempt(user.email)"));
    expect(line, "no call site found").toBeTruthy();
    expect(line).toContain("status.available");
    expect(line).toContain("&&");   // BOTH required — || here would be a hole
  });

  it("logs every use, not just the moment it was switched on", () => {
    // How often it was used, and whether it is still being used after review
    // ended, are the questions worth being able to answer later.
    expect(login).toMatch(/META REVIEW BYPASS/);
    expect(login).toMatch(/logActivity\(user, "auth\.login", "signed in via the Meta review bypass/);
  });
});

describe("it cannot be quietly left on", () => {
  const health = readFileSync(join(__dirname, "../health.ts"), "utf8");

  it("shows on the health board for as long as it is set", () => {
    expect(health).toMatch(/meta-review-bypass/);
    expect(health).toMatch(/reviewExemptEmail\(\)/);
  });

  it("is a WARN and never silently ok", () => {
    // ok:true because it is deliberate, warn:true because it must stay visible.
    const at = health.indexOf("meta-review-bypass");
    const block = health.slice(at - 200, at + 600);
    expect(block).toMatch(/warn: true/);
  });

  it("names the account's role, because member and admin are different risks", () => {
    const at = health.indexOf("meta-review-bypass");
    expect(health.slice(at - 800, at + 600)).toMatch(/role/);
  });

  it("says how to turn it off", () => {
    const at = health.indexOf("meta-review-bypass");
    expect(health.slice(at, at + 600)).toMatch(/Remove META_REVIEW_EMAIL/);
  });
});
