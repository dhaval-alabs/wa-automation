// Security records the DPDP Rules expect to be kept for a year (Rule 6:
// logs that let unauthorised access be detected and investigated).
//
// The sign-in throttle table cannot be that record: it is pruned after a day
// and a successful sign-in deletes its own failures. So a failed sign-in on a
// real account is also written to that business's activity log, which is
// kept; and so is every bulk download of people's details.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const h = vi.hoisted(() => ({
  members: { "asha@shop.example": "t-shop" } as Record<string, string>,
  logged: [] as { actor: { email: string; tenantId?: string | null }; action: string; detail: string }[],
}));
vi.mock("../team", () => ({
  memberTenantId: async (email: string) => h.members[email.trim().toLowerCase()] ?? null,
  logActivity: (actor: { email: string; tenantId?: string | null }, action: string, detail = "") => { h.logged.push({ actor, action, detail }); },
}));

import { logFailedSignIn, clientIp } from "../signinaudit";

beforeEach(() => { h.logged = []; });

describe("logFailedSignIn", () => {
  it("files a failed sign-in on a real account under that account's business", async () => {
    await logFailedSignIn(" Asha@Shop.example ", "The password", "203.0.113.7");
    expect(h.logged).toEqual([{ actor: { email: "asha@shop.example", tenantId: "t-shop" }, action: "auth.login.failed", detail: "The password was wrong (from 203.0.113.7)" }]);
  });

  it("records nothing for an address nobody has — it must not land in the company's log", async () => {
    await logFailedSignIn("nobody@else.example", "The password", "203.0.113.7");
    await logFailedSignIn("admin", "The password", "203.0.113.7");
    expect(h.logged).toEqual([]);
  });

  it("never throws into a sign-in", async () => {
    h.members = new Proxy({}, { get() { throw new Error("db down"); } });
    await expect(logFailedSignIn("asha@shop.example", "The password", "1.2.3.4")).resolves.toBeUndefined();
    h.members = { "asha@shop.example": "t-shop" };
  });
});

describe("clientIp", () => {
  it("takes the first forwarded address", () => {
    expect(clientIp(new Request("https://x.test", { headers: { "x-forwarded-for": "198.51.100.1, 10.0.0.1" } }))).toBe("198.51.100.1");
    expect(clientIp(new Request("https://x.test"))).toBe("");
  });
});

describe("wired where it happens", () => {
  const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
  it("a wrong password and a wrong 2FA code are both recorded", () => {
    expect(src("src/app/api/admin/login/route.ts")).toMatch(/logFailedSignIn\(login, "The password", clientIp\(req\)\)/);
    expect(src("src/app/api/admin/login/2fa/route.ts")).toMatch(/logFailedSignIn\(pending\.email, "The 2FA code", clientIp\(req\)\)/);
  });
  it("downloading the contact list or a campaign's recipients is recorded", () => {
    expect(src("src/app/api/admin/contacts/route.ts")).toMatch(/"contacts\.export"/);
    expect(src("src/app/api/admin/campaigns/[id]/recipients/route.ts")).toMatch(/"campaign\.recipients\.export"/);
    // The screen marks its export requests so the server knows to record one.
    expect(src("src/app/admin/page.tsx")).toMatch(/listParams\(off, 500\)\}&export=1/);
  });
});
