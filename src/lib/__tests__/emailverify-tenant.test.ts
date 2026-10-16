// A signup's confirmation email belongs to the business that signed up.
//
// Found 16 Oct: the "Row ownership (stage 3)" check went red with one row in
// wa_email_log belonging to nobody. It was the verify email from that
// morning's signup — sent a second after the tenant and the user were
// created, to that user's own address, with tenant_id null.
//
// sendVerification was called with the email and the name and nothing else,
// so recordSend had no tenant to write. Harmless while one business existed;
// with two live, migration 0098 refuses to adopt an unattributed row rather
// than guess, and a null is read as the company — which is how one business
// ends up seeing another's data.
//
// The tenant is right there on the user at the call site. It only had to be
// passed.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ sent: null as Record<string, unknown> | null }));

vi.mock("../mail", () => ({
  mailConfigured: () => true,
  sendMail: async (m: Record<string, unknown>) => { h.sent = m; return true; },
}));
vi.mock("../store", () => ({ getSetting: async (_k: string, fb: unknown) => fb, setSetting: async () => undefined }));
vi.mock("../supabase", () => ({
  serviceDb: () => ({ from: () => ({ insert: async () => ({ error: null }), select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) }),
}));

const { sendVerification } = await import("../emailverify");

beforeEach(() => {
  h.sent = null;
  process.env.NEXT_PUBLIC_SITE_URL = "https://waba.analytixlabs.co.in";
  // The verify link is a signed token; without a secret the module refuses
  // to build one and never reaches the mailer.
  process.env.ADMIN_JWT_SECRET = "x".repeat(48);
});

describe("the confirmation email carries its tenant", () => {
  it("passes the tenant through to the mailer", async () => {
    await sendVerification("varun@analytixlabs.co.in", "Varun", "1d569406-1585-45d2-9cf2-619299918b8f");
    expect(h.sent, "nothing was sent").toBeTruthy();
    expect(h.sent!.tenantId).toBe("1d569406-1585-45d2-9cf2-619299918b8f");
  });

  it("still sends when no tenant is given, rather than refusing", async () => {
    // A confirmation is worth sending even unattributed; the row is then a
    // known gap rather than a lost email.
    await sendVerification("someone@example.com", "Sam");
    expect(h.sent).toBeTruthy();
    expect(h.sent!.tenantId ?? null).toBe(null);
  });
});
