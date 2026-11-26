// Per-tenant credentials, and what happens when a tenant has none.
//
// The fallback is the whole design. One shared credential is wrong in two
// different ways, and they want opposite answers:
//
//   LeadSquared is a DATA leak. One LSQ_ACCESS_KEY means a customer's leads
//   push into the company's CRM account and come back out of it. A tenant with
//   no key of their own must get NOTHING — the integration switches off. That
//   is failing closed, and it is the point.
//
//   Gemini is a COST leak. One GEMINI_API_KEY means the platform pays for
//   everyone's AI. A tenant with no key of their own falls back to the
//   platform's, because an AI reply that fails is worse for their customer than
//   an AI reply the platform paid for. That is failing open, deliberately.
//
// A test that only checked "a tenant's own key is used" would pass with either
// policy on both secrets, so the fallbacks are what is actually asserted here.
import { describe, it, expect, vi, beforeEach } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const OTHER = "22222222-2222-2222-2222-222222222222";

let tenantId: string | null = null;
let rows: { key: string; value_enc: string }[] = [];

vi.mock("../tenantstore", () => ({ currentTenantId: () => tenantId, callerTenantId: () => tenantId }));
vi.mock("../supabase", () => ({
  db: () => ({
    from: () => {
      let key = "";
      const api: Record<string, unknown> = {
        select: () => api,
        eq: (_c: string, v: string) => { key = v; return api; },
        maybeSingle: () => Promise.resolve({ data: rows.find(r => r.key === key) ?? null, error: null }),
        then: undefined,
      };
      return api;
    },
  }),
  serviceDb: () => ({ from: () => ({}) }),
}));

beforeEach(() => {
  process.env.ADMIN_JWT_SECRET = "k".repeat(48);
  tenantId = null;
  rows = [];
  vi.resetModules();
  delete process.env.LSQ_ACCESS_KEY;
  delete process.env.GEMINI_API_KEY;
});

describe("encryption", () => {
  it("round-trips, and never stores the plaintext", async () => {
    const { encryptValue, decryptValue } = await import("../tenantsecrets");
    const enc = encryptValue("lsq-super-secret");
    expect(enc).not.toContain("lsq-super-secret");
    expect(enc.startsWith("v1.")).toBe(true);
    expect(decryptValue(enc)).toBe("lsq-super-secret");
  });

  it("two encryptions of the same value differ", async () => {
    // A fresh IV each time, so equal credentials are not visibly equal in a
    // database dump.
    const { encryptValue } = await import("../tenantsecrets");
    expect(encryptValue("same")).not.toBe(encryptValue("same"));
  });

  it("refuses a tampered value rather than returning garbage", async () => {
    const { encryptValue, decryptValue } = await import("../tenantsecrets");
    const enc = encryptValue("secret");
    const parts = enc.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => decryptValue(parts.join("."))).toThrow();
    expect(() => decryptValue("nonsense")).toThrow(/unrecognised/);
  });

  it("cannot be decrypted with the 2FA key — the labels are separated", async () => {
    const { encryptValue } = await import("../tenantsecrets");
    const { decryptSecret } = await import("../twofactor");
    expect(() => decryptSecret(encryptValue("secret"))).toThrow();
  });
});

describe("LeadSquared — fails CLOSED", () => {
  it("a tenant with their own key gets it", async () => {
    const { tenantSecret, encryptValue } = await import("../tenantsecrets");
    tenantId = OTHER;
    rows = [{ key: "LSQ_ACCESS_KEY", value_enc: encryptValue("their-key") }];
    expect(await tenantSecret("LSQ_ACCESS_KEY")).toBe("their-key");
  });

  it("a tenant WITHOUT one gets nothing — never the company's", async () => {
    // The whole reason this module exists. Falling back here would push a
    // customer's leads into Analytix Labs' CRM.
    process.env.LSQ_ACCESS_KEY = "company-key";
    const { tenantSecret } = await import("../tenantsecrets");
    tenantId = OTHER;
    expect(await tenantSecret("LSQ_ACCESS_KEY")).toBe("");
  });

  it("the company itself still uses the environment", async () => {
    // Otherwise this change would switch off the company's own working CRM.
    process.env.LSQ_ACCESS_KEY = "company-key";
    const { tenantSecret } = await import("../tenantsecrets");
    tenantId = COMPANY;
    expect(await tenantSecret("LSQ_ACCESS_KEY")).toBe("company-key");
  });
});

describe("Gemini — every tenant brings their own", () => {
  // Mindbird is a Meta Tech Provider and sells a subscription only, so a
  // customer's AI is theirs to pay for. No key = AI off, never the platform's.
  it("a tenant without a key gets none, not the platform's", async () => {
    process.env.GEMINI_API_KEY = "platform-key";
    const { tenantSecret } = await import("../tenantsecrets");
    tenantId = OTHER;
    expect(await tenantSecret("GEMINI_API_KEY")).toBe("");
  });

  it("only the company's own tenant falls back to the deployment's key", async () => {
    process.env.GEMINI_API_KEY = "platform-key";
    const { tenantSecret } = await import("../tenantsecrets");
    tenantId = COMPANY;
    expect(await tenantSecret("GEMINI_API_KEY")).toBe("platform-key");
  });

  it("a tenant with their own uses theirs", async () => {
    process.env.GEMINI_API_KEY = "platform-key";
    const { tenantSecret, encryptValue } = await import("../tenantsecrets");
    tenantId = OTHER;
    rows = [{ key: "GEMINI_API_KEY", value_enc: encryptValue("their-key") }];
    expect(await tenantSecret("GEMINI_API_KEY")).toBe("their-key");
  });
});

describe("outside a tenant context", () => {
  it("reads the environment — that is the company's own deployment", async () => {
    process.env.LSQ_ACCESS_KEY = "company-key";
    process.env.GEMINI_API_KEY = "platform-key";
    const { tenantSecret } = await import("../tenantsecrets");
    tenantId = null;
    expect(await tenantSecret("LSQ_ACCESS_KEY")).toBe("company-key");
    expect(await tenantSecret("GEMINI_API_KEY")).toBe("platform-key");
  });
});

describe("the registry", () => {
  it("refuses a key nobody declared", async () => {
    // Free-form keys would make "which credentials does a tenant own, and what
    // happens if one is unset?" unanswerable.
    const { tenantSecret } = await import("../tenantsecrets");
    await expect(tenantSecret("AWS_SECRET")).rejects.toThrow(/unknown tenant secret/i);
  });

  it("every secret is company-only: no tenant is ever served the platform's credential", async () => {
    // Pins the policy itself: flipping one would otherwise only show up as a
    // customer's leads arriving in the wrong CRM.
    const { SECRETS } = await import("../tenantsecrets");
    for (const s of SECRETS) {
      expect(s.fallback, s.key).toBe("company-only");
    }
    expect(SECRETS.some(s => s.key.startsWith("LSQ_"))).toBe(true);
    expect(SECRETS.some(s => s.key === "GEMINI_API_KEY")).toBe(true);
  });
});
