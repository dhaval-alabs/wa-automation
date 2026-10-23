import { describe, it, expect, vi } from "vitest";
import { COMPANY_TENANT_ID } from "../tenant";

process.env.ADMIN_JWT_SECRET = "test-secret-that-is-long-enough-32+chars";

vi.mock("../supabase", () => ({ db: () => ({ from: () => ({}) }) }));

const { relyingParty, sealChallenge, openChallenge } = await import("../passkeys");
const { createSession, verifySession, createPendingTicket } = await import("../auth");

const req = (headers: Record<string, string>) => new Request("https://example.invalid/x", { headers });

// The RP ID is what makes a passkey unphishable: the browser refuses to use a
// credential on any origin that does not match it. Getting this wrong does not
// fail loudly — it either refuses every login, or (worse) binds credentials to
// a domain we did not mean.
describe("relying party", () => {
  it("binds to the host the request actually arrived on", () => {
    expect(relyingParty(req({ host: "waba.analytixlabs.co.in" }))).toEqual({
      rpID: "waba.analytixlabs.co.in",
      rpName: "Mindbird",
      origin: "https://waba.analytixlabs.co.in",
    });
  });

  it("prefers the forwarded host, because behind Vercel that is the real one", () => {
    const rp = relyingParty(req({ host: "internal.vercel.app", "x-forwarded-host": "waba.analytixlabs.co.in" }));
    expect(rp.rpID).toBe("waba.analytixlabs.co.in");
    expect(rp.origin).toBe("https://waba.analytixlabs.co.in");
  });

  it("drops the port from the RP ID but keeps it in the origin", () => {
    // WebAuthn RP IDs are domains and must not carry a port; origins must.
    const rp = relyingParty(req({ host: "localhost:3000" }));
    expect(rp.rpID).toBe("localhost");
    expect(rp.origin).toBe("http://localhost:3000");
  });

  it("uses http only for localhost — everything else is https", () => {
    expect(relyingParty(req({ host: "127.0.0.1:3000" })).origin).toBe("http://127.0.0.1:3000");
    expect(relyingParty(req({ host: "staging.example.com" })).origin).toBe("https://staging.example.com");
  });
});

describe("challenge sealing", () => {
  it("round-trips the challenge and the account it was issued for", async () => {
    const sealed = await sealChallenge("abc123", "register", "priyesh@scaletrix.ai");
    expect(await openChallenge(sealed, "register")).toEqual({ challenge: "abc123", email: "priyesh@scaletrix.ai" });
  });

  it("will not open a registration challenge as a login challenge", async () => {
    // Otherwise the challenge handed out to add a passkey could be replayed
    // into the sign-in endpoint, which is a different security decision
    // entirely — one needs an existing session, the other creates one.
    const sealed = await sealChallenge("abc123", "register", "priyesh@scaletrix.ai");
    expect(await openChallenge(sealed, "login")).toBeNull();
  });

  it("will not open a login challenge as a registration challenge", async () => {
    const sealed = await sealChallenge("abc123", "login");
    expect(await openChallenge(sealed, "register")).toBeNull();
  });

  it("rejects a tampered or absent token rather than trusting it", async () => {
    const sealed = await sealChallenge("abc123", "login");
    expect(await openChallenge(sealed.slice(0, -3) + "aaa", "login")).toBeNull();
    expect(await openChallenge(undefined, "login")).toBeNull();
    expect(await openChallenge("not.a.jwt", "login")).toBeNull();
  });
});

// Three different things in this codebase are signed with keys derived from the
// same ADMIN_JWT_SECRET. If any two of them shared a key, a token minted for one
// purpose would verify for another — a challenge becoming a session, say. The
// separation is the whole reason keys.ts exists, so it is asserted here rather
// than left as a comment.
describe("key separation between signed artefacts", () => {
  const user = { email: "priyesh@scaletrix.ai", name: "P", role: "admin" as const, tokenVersion: 0, tenantId: COMPANY_TENANT_ID, owner: true };
  // The owner path is used deliberately: it is the one branch of verifySession
  // that does not read wa_users, so these assertions turn on the signature and
  // not on a mocked database happening to fail.
  process.env.ADMIN_USER = "priyesh@scaletrix.ai";
  process.env.ADMIN_TOKEN_EPOCH = "0";

  it("verifySession does accept a real session — the control for the tests below", async () => {
    expect(await verifySession(await createSession(user))).toMatchObject({ email: user.email, role: "admin", tenantId: COMPANY_TENANT_ID });
  });

  it("a session cookie is not a valid passkey challenge", async () => {
    expect(await openChallenge(await createSession(user), "login")).toBeNull();
    expect(await openChallenge(await createSession(user), "register")).toBeNull();
  });

  it("a passkey challenge is not a valid session", async () => {
    expect(await verifySession(await sealChallenge("abc", "login"))).toBeNull();
  });

  it("a half-authenticated 2FA ticket is not a valid session either", async () => {
    expect(await verifySession(await createPendingTicket(user, "verify"))).toBeNull();
  });

  it("a 2FA ticket is not a passkey challenge", async () => {
    expect(await openChallenge(await createPendingTicket(user, "enrol"), "register")).toBeNull();
  });

  // Asserted directly as well as through behaviour: the rejections above are
  // also protected by each payload's shape, so on their own they would still
  // pass if two subsystems quietly shared a key.
  it("derives a different key per purpose, and none of them is the raw secret", async () => {
    const { deriveKey, TICKET_KEY_INFO, TOTP_ENC_KEY_INFO } = await import("../keys");
    const raw = Buffer.from(process.env.ADMIN_JWT_SECRET!, "utf8");
    const keys = [
      deriveKey(TICKET_KEY_INFO),
      deriveKey(TOTP_ENC_KEY_INFO),
      deriveKey("alabs-connect/webauthn-challenge/v1"),
    ];
    for (const k of keys) expect(k.equals(raw)).toBe(false);
    expect(new Set(keys.map(k => k.toString("hex"))).size).toBe(keys.length);
  });

  it("refuses to derive anything at all from a too-short secret", async () => {
    const { deriveKey } = await import("../keys");
    const saved = process.env.ADMIN_JWT_SECRET;
    process.env.ADMIN_JWT_SECRET = "short";
    expect(() => deriveKey("x")).toThrow(/32/);
    process.env.ADMIN_JWT_SECRET = saved;
  });
});
