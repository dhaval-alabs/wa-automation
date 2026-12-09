// Sign-in security a person can manage themselves (9 Dec 2026).
//
// Two-factor could only be set up during a password sign-in, so someone whose
// 2FA was reset had no way to turn it back on from the portal. And a recovery
// number could not be changed at all: an unconfirmed one silently kept the old
// number whatever was typed, and a confirmed one needed an admin.
//
// Now: turning on 2FA and changing a confirmed number both need the password
// (a stolen open session alone is not enough), and a changed number only takes
// over once the NEW handset answers a code. The old one keeps working until then.
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  rows: new Map<string, Record<string, unknown>>(),
  sent: [] as string[],
  validCode: "123456",
  memberPassword: "right-password",
  throttled: false,
  failures: [] as string[],
}));

vi.mock("../supabase", () => {
  const table = () => {
    let filter: ((r: Record<string, unknown>) => boolean) = () => true;
    let patch: Record<string, unknown> | null = null;
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = (col: string, v: unknown) => {
      const prev = filter; filter = r => prev(r) && r[col] === v;
      if (patch) { for (const r of h.rows.values()) if (filter(r)) Object.assign(r, patch); return Promise.resolve({ error: null }); }
      return q;
    };
    q.not = (col: string) => { const prev = filter; filter = r => prev(r) && r[col] != null; return q; };
    q.maybeSingle = () => Promise.resolve({ data: [...h.rows.values()].find(filter) ?? null, error: null });
    q.then = (ok: (x: unknown) => unknown) => Promise.resolve(ok({ data: [...h.rows.values()].filter(filter), error: null }));
    q.upsert = (row: Record<string, unknown>) => { h.rows.set(row.email as string, { ...(h.rows.get(row.email as string) ?? {}), ...row }); return Promise.resolve({ error: null }); };
    q.update = (p: Record<string, unknown>) => { patch = p; return q; };
    return q;
  };
  const client = { from: () => table() };
  return { db: () => client, serviceDb: () => client };
});
vi.mock("../team", () => ({
  hashPassword: (s: string) => `h:${s}`,
  verifyTeamLogin: async (email: string, pw: string) => pw === h.memberPassword ? { email, name: "", role: "admin" } : null,
}));
vi.mock("../accountcodes", () => ({
  sendAccountCode: async (phone: string) => { h.sent.push(phone); return { success: true }; },
  checkAccountCode: async (_phone: string, code: string) => ({ valid: code === h.validCode }),
}));
vi.mock("../loginthrottle", () => ({
  loginThrottle: async () => ({ allowed: !h.throttled, retryAfterSec: 900 }),
  recordLoginFailure: async (k: string) => { h.failures.push(k); },
  clearLoginFailures: async () => undefined,
}));
vi.mock("../auth", () => ({ checkCredentials: () => false }));

process.env.ADMIN_JWT_SECRET ??= "x".repeat(40);

const recovery = await import("../recovery");
const { confirmPassword } = await import("../reauth");

const ME = "me@example.com";
const OLD = "919800000001";
const NEW = "919800000002";

beforeEach(() => {
  h.rows.clear(); h.sent = []; h.throttled = false; h.failures = [];
});

describe("an unconfirmed number can be corrected", () => {
  it("a number you entered yourself is replaced by the one you type now", async () => {
    h.rows.set(ME, { email: ME, phone: OLD, verified_at: null, set_by: "self" });
    const r = await recovery.startVerification(ME, NEW);
    expect(r.ok).toBe(true);
    expect(h.sent).toEqual([NEW]);
    expect(h.rows.get(ME)!.phone).toBe(NEW);
  });

  it("a number an admin entered stays the one that gets the code", async () => {
    h.rows.set(ME, { email: ME, phone: OLD, verified_at: null, set_by: "admin" });
    await recovery.startVerification(ME, NEW);
    expect(h.sent).toEqual([OLD]);
    expect(h.rows.get(ME)!.phone).toBe(OLD);
  });
});

describe("changing a confirmed number", () => {
  const confirmed = () => h.rows.set(ME, { email: ME, phone: OLD, verified_at: "2026-12-01T00:00:00Z", set_by: "self" });

  it("sends the code to the NEW number and leaves the old one in place", async () => {
    confirmed();
    const r = await recovery.startNumberChange(ME, NEW);
    expect(r.ok).toBe(true);
    expect(r.ticket).toBeTruthy();
    expect(h.sent).toEqual([NEW]);
    expect(h.rows.get(ME)!.phone).toBe(OLD);
    expect(h.rows.get(ME)!.verified_at).toBeTruthy();
  });

  it("refuses the number you already have", async () => {
    confirmed();
    const r = await recovery.startNumberChange(ME, OLD);
    expect(r.ok).toBe(false);
    expect(h.sent).toEqual([]);
  });

  it("is only for a confirmed number", async () => {
    h.rows.set(ME, { email: ME, phone: OLD, verified_at: null, set_by: "self" });
    expect((await recovery.startNumberChange(ME, NEW)).ok).toBe(false);
  });

  it("refuses a number that already recovers another account", async () => {
    confirmed();
    h.rows.set("other@example.com", { email: "other@example.com", phone: NEW, verified_at: "2026-12-01T00:00:00Z", set_by: "self" });
    const r = await recovery.startNumberChange(ME, NEW);
    expect(r.ok).toBe(false);
    expect(h.sent).toEqual([]);
  });

  it("the right code switches to the new number, confirmed", async () => {
    confirmed();
    const { ticket } = await recovery.startNumberChange(ME, NEW);
    expect(await recovery.confirmNumberChange(ME, ticket!, h.validCode)).toBe(true);
    expect(h.rows.get(ME)!.phone).toBe(NEW);
    expect(h.rows.get(ME)!.verified_at).toBeTruthy();
  });

  it("a wrong code changes nothing", async () => {
    confirmed();
    const { ticket } = await recovery.startNumberChange(ME, NEW);
    expect(await recovery.confirmNumberChange(ME, ticket!, "000000")).toBe(false);
    expect(h.rows.get(ME)!.phone).toBe(OLD);
  });

  it("another account cannot spend your ticket", async () => {
    confirmed();
    h.rows.set("other@example.com", { email: "other@example.com", phone: "919800000003", verified_at: "2026-12-01T00:00:00Z", set_by: "self" });
    const { ticket } = await recovery.startNumberChange(ME, NEW);
    expect(await recovery.confirmNumberChange("other@example.com", ticket!, h.validCode)).toBe(false);
    expect(h.rows.get("other@example.com")!.phone).toBe("919800000003");
  });

  it("a made-up ticket is refused", async () => {
    confirmed();
    expect(await recovery.confirmNumberChange(ME, "not-a-ticket", h.validCode)).toBe(false);
    expect(h.rows.get(ME)!.phone).toBe(OLD);
  });
});

describe("confirmPassword", () => {
  const me = { email: ME, name: "", role: "admin" as const };
  it("accepts your own password", async () => {
    expect(await confirmPassword(me, h.memberPassword)).toBe("ok");
  });
  it("refuses a wrong one and counts it", async () => {
    expect(await confirmPassword(me, "nope")).toBe("bad");
    expect(h.failures).toEqual([`reauth:${ME}`]);
  });
  it("stops guessing once throttled", async () => {
    h.throttled = true;
    expect(await confirmPassword(me, h.memberPassword)).toBe("throttled");
  });
});

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), "utf8");

describe("wiring", () => {
  it("turning on 2FA from the portal needs the password first", () => {
    const r = read("src/app/api/admin/2fa/me/route.ts");
    expect(r.indexOf("confirmPassword(")).toBeGreaterThan(-1);
    expect(r.indexOf("confirmPassword(")).toBeLessThan(r.indexOf("beginEnrolment("));
    expect(r).toContain("confirmEnrolment(user.email");
  });

  it("changing a confirmed number needs the password first", () => {
    const r = read("src/app/api/admin/recovery/change/route.ts");
    expect(r.indexOf("confirmPassword(")).toBeGreaterThan(-1);
    expect(r.indexOf("confirmPassword(")).toBeLessThan(r.indexOf("startNumberChange("));
  });

  it("the Sign-in security screen offers all three", () => {
    const page = read("src/app/admin/page.tsx");
    expect(page).toContain("Turn on two-factor");
    expect(page).toContain("Change number");
    expect(page).toContain("Edit number");
  });
});
