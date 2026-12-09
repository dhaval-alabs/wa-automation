import { describe, it, expect, beforeEach, vi } from "vitest";

const H = vi.hoisted(() => ({
  rows: new Map<string, Record<string, unknown>>(),
  users: new Map<string, Record<string, unknown>>(),
  otpValid: true,
  issued: [] as { phone: string; area?: string }[],
  issueError: null as { error: string; status: number } | null,
}));

// Account codes come from the platform's number (accountcodes.ts), never an area lookup.
vi.mock("../accountcodes", () => ({
  sendAccountCode: async (phone: string) => {
    if (H.issueError) return H.issueError;
    H.issued.push({ phone });
    return { success: true };
  },
  checkAccountCode: async () => ({ valid: H.otpValid }),
}));

vi.mock("../supabase", () => {
  const builder = (table: string) => {
    const store = () => (table === "wa_users" ? H.users : H.rows);
    const state: { op: string; payload?: Record<string, unknown>; key?: string; phone?: string; verifiedOnly?: boolean } = { op: "select" };
    const run = async () => {
      if (state.op === "upsert") { store().set(state.payload!.email as string, { ...state.payload }); return { data: null, error: null }; }
      if (state.op === "update") {
        for (const [k, v] of store()) {
          if (k === state.key || v.id === state.key) store().set(k, { ...v, ...state.payload });
        }
        return { data: null, error: null };
      }
      if (state.op === "delete") { store().delete(state.key!); return { data: null, error: null }; }
      let out = [...store().values()];
      if (state.phone) out = out.filter(r => r.phone === state.phone);
      if (state.verifiedOnly) out = out.filter(r => r.verified_at);
      return { data: out, error: null };
    };
    const b: Record<string, unknown> = {
      select() { state.op = "select"; return b; },
      upsert(p: Record<string, unknown>) { state.op = "upsert"; state.payload = p; return b; },
      update(p: Record<string, unknown>) { state.op = "update"; state.payload = p; return b; },
      delete() { state.op = "delete"; return b; },
      eq(col: string, v: string) { if (col === "phone") state.phone = v; else state.key = v; return b; },
      not() { state.verifiedOnly = true; return b; },
      maybeSingle() { return Promise.resolve({ data: store().get(state.key!) ?? null, error: null }); },
      then(res: (v: unknown) => unknown, rej: (e: unknown) => unknown) { return run().then(res, rej); },
    };
    return b;
  };
  // Both accessors return the same fake: wa_user_recovery is platform-level and
  // reached through serviceDb(), while wa_users is tenant-scoped and reached
  // through db().
  const fake = () => ({ from: (t: string) => builder(t) });
  return { db: fake, serviceDb: fake };
});

const { startVerification, confirmVerification, sendResetCode, resetPassword, recoveryState, maskPhone, claimForAccount, resolveAccount, saveProvedPhone } = await import("../recovery");
const { verifyPassword } = await import("../team");

const EMAIL = "member@analytixlabs.co.in";
const PHONE = "919876543210";

const seedVerified = () => H.rows.set(EMAIL, { email: EMAIL, phone: PHONE, verified_at: "2026-09-16T00:00:00Z" });
const seedUser = (email = EMAIL, active = true) => H.users.set(email, { id: `u-${email}`, email, token_version: 3, password_hash: "old", active });

beforeEach(() => {
  H.rows.clear(); H.users.clear(); H.issued = []; H.otpValid = true; H.issueError = null;
  process.env.ADMIN_USER = "owner@scaletrix.ai";
});

describe("masking", () => {
  it("shows enough to recognise your own number and not enough to be one", () => {
    expect(maskPhone(PHONE)).toBe("••••••3210");
    expect(maskPhone(PHONE)).not.toContain("98765");
  });
});

describe("claiming a number", () => {
  it("sends the code through the PPC route, i.e. the PPC SM number", async () => {
    expect((await startVerification(EMAIL, "+91 98765 43210")).ok).toBe(true);
    expect(H.issued).toEqual([{ phone: PHONE }]);
  });

  it("stores the claim UNVERIFIED, so it cannot reset anything yet", async () => {
    await startVerification(EMAIL, PHONE);
    expect(H.rows.get(EMAIL)?.verified_at).toBeNull();
    expect((await recoveryState(EMAIL)).verified).toBe(false);
  });

  it("refuses a number that is not a plausible international one", async () => {
    expect((await startVerification(EMAIL, "12345")).ok).toBe(false);
    expect(H.issued).toHaveLength(0);
  });

  it("does not record a claim when the send itself fails", async () => {
    H.issueError = { error: "resend too soon", status: 429 };
    const r = await startVerification(EMAIL, PHONE);
    expect(r.ok).toBe(false);
    expect(r.status).toBe(429);
  });

  it("becomes verified only once a code is answered", async () => {
    await startVerification(EMAIL, PHONE);
    H.otpValid = false;
    expect(await confirmVerification(EMAIL, "000000")).toBe(false);
    H.otpValid = true;
    expect(await confirmVerification(EMAIL, "123456")).toBe(true);
    expect((await recoveryState(EMAIL)).verified).toBe(true);
  });
});

// The reason an unverified number is inert: otherwise anyone who knew a
// colleague's email could claim their own phone and take the account.
describe("only a verified number can receive a reset code", () => {
  it("sends nothing for a merely claimed number", async () => {
    await startVerification(EMAIL, PHONE);
    seedUser();
    H.issued = [];
    await sendResetCode(EMAIL);
    expect(H.issued).toHaveLength(0);
  });

  it("sends for a verified one", async () => {
    seedVerified(); seedUser();
    await sendResetCode(EMAIL);
    expect(H.issued).toEqual([{ phone: PHONE }]);
  });

  it("sends nothing for an account that does not exist", async () => {
    await sendResetCode("nobody@example.com");
    expect(H.issued).toHaveLength(0);
  });

  // An address that exists ONLY as the env ADMIN_USER has its password in
  // ADMIN_PASSWORD_HASH, where nothing here can write it — a code would lead
  // nowhere. What decides this is the presence of a wa_users row, not the
  // address: the owner address usually ALSO has a member row, and refusing on
  // the address alone silently did nothing for the person most likely to try.
  it("sends nothing when the address has no member row to reset", async () => {
    H.rows.set("owner@scaletrix.ai", { email: "owner@scaletrix.ai", phone: "919000000000", verified_at: "2026-09-16T00:00:00Z" });
    await sendResetCode("owner@scaletrix.ai");
    expect(H.issued).toHaveLength(0);
  });

  it("DOES send for the owner address when it also has a member row", async () => {
    H.rows.set("owner@scaletrix.ai", { email: "owner@scaletrix.ai", phone: "919000000000", verified_at: "2026-09-16T00:00:00Z" });
    seedUser("owner@scaletrix.ai");
    await sendResetCode("owner@scaletrix.ai");
    expect(H.issued).toEqual([{ phone: "919000000000" }]);
  });

  it("sends nothing for a deactivated member", async () => {
    seedVerified(); seedUser(EMAIL, false);
    await sendResetCode(EMAIL);
    expect(H.issued).toHaveLength(0);
  });
});

// Set once. A session is not enough to move the recovery number, or stealing
// one would buy permanent re-entry: change the number, and the password reset
// that was supposed to lock the attacker out lets them straight back in.
describe("a verified number cannot be replaced by the account holder", () => {
  const OTHER = "919111122222";

  it("refuses a fresh claim outright", async () => {
    seedVerified();
    const r = await startVerification(EMAIL, OTHER);
    expect(r.ok).toBe(false);
    expect(r.status).toBe(409);
    expect(r.error).toMatch(/already set/i);
    expect(H.issued).toHaveLength(0);
    expect(H.rows.get(EMAIL)!.phone).toBe(PHONE);
  });

  it("is not overwritten by an admin re-entering one at account level either", async () => {
    seedVerified();
    await claimForAccount(EMAIL, OTHER);
    expect(H.rows.get(EMAIL)!.phone).toBe(PHONE);
    expect(H.rows.get(EMAIL)!.verified_at).toBeTruthy();
  });
});

// The number an admin put in when creating the account is the one that gets the
// code — a new starter cannot quietly redirect recovery to a different handset.
describe("a number set at account creation", () => {
  it("is stored unverified and sends nothing yet", async () => {
    await claimForAccount(EMAIL, PHONE);
    expect(H.rows.get(EMAIL)!.verified_at).toBeNull();
    expect(H.issued).toHaveLength(0);
    expect((await recoveryState(EMAIL)).verified).toBe(false);
  });

  it("ignores a different number supplied at verification time", async () => {
    await claimForAccount(EMAIL, PHONE);
    await startVerification(EMAIL, "919111122222");
    expect(H.issued).toEqual([{ phone: PHONE }]);
  });

  it("does not read as verified until somebody actually proves it", async () => {
    // It is usable for a reset from the moment an admin sets it (see below) —
    // but "an admin typed this" and "this handset answered" are different
    // claims, and the portal must not show the weaker one as the stronger.
    await claimForAccount(EMAIL, PHONE);
    const st = await recoveryState(EMAIL);
    expect(st.verified).toBe(false);
    expect(st.adminSet).toBe(true);
  });

  it("refuses an implausible number at creation rather than storing junk", async () => {
    await expect(claimForAccount(EMAIL, "12345")).rejects.toThrow(/country code/i);
  });
});

// The reset screen takes either the sign-in email or the WhatsApp number. Both
// have to land on the same account — and neither may reveal, to whoever typed
// it, WHICH account that is: mapping a phone number to a named colleague is
// worth more to an attacker than the reset itself.
describe("identifying an account by email or by number", () => {
  it("resolves both forms to the same account", async () => {
    seedVerified();
    expect(await resolveAccount(EMAIL)).toBe(EMAIL);
    expect(await resolveAccount(PHONE)).toBe(EMAIL);
  });

  it("accepts a number however it is typed", async () => {
    seedVerified();
    expect(await resolveAccount("+91 98765 43210")).toBe(EMAIL);
    expect(await resolveAccount("+91-98765-43210")).toBe(EMAIL);
  });

  it("resolves nothing for an unverified number, so it cannot trigger a reset", async () => {
    H.rows.set(EMAIL, { email: EMAIL, phone: PHONE, verified_at: null });
    expect(await resolveAccount(PHONE)).toBeNull();
    expect(await resolveAccount(EMAIL)).toBeNull();
  });

  it("resolves nothing for an unknown email or number", async () => {
    seedVerified();
    expect(await resolveAccount("nobody@example.com")).toBeNull();
    expect(await resolveAccount("919000000000")).toBeNull();
    expect(await resolveAccount("")).toBeNull();
  });

  // The unique index only covers VERIFIED rows, so two accounts can hold the
  // same number unverified. Picking one would let a number nobody has proved
  // decide whose password gets reset.
  it("refuses to guess when a number matches more than one account", async () => {
    H.rows.set(EMAIL, { email: EMAIL, phone: PHONE, verified_at: "2026-09-16T00:00:00Z" });
    H.rows.set("other@analytixlabs.co.in", { email: "other@analytixlabs.co.in", phone: PHONE, verified_at: "2026-09-16T00:00:00Z" });
    expect(await resolveAccount(PHONE)).toBeNull();
  });

  // Found live: a number was saved as 8368872108 and the person then typed
  // 918368872108 on the reset screen. An exact comparison found nothing while
  // they were looking at the right handset.
  it("tolerates a missing or extra country code in either direction", async () => {
    H.rows.set(EMAIL, { email: EMAIL, phone: "8368872108", verified_at: "2026-09-16T00:00:00Z" });
    expect(await resolveAccount("918368872108")).toBe(EMAIL);
    expect(await resolveAccount("+91 83688 72108")).toBe(EMAIL);
    expect(await resolveAccount("8368872108")).toBe(EMAIL);
  });

  it("still refuses when the looser match alone is ambiguous", async () => {
    // Neither is an exact match for what was typed, and both end the same way.
    H.rows.set(EMAIL, { email: EMAIL, phone: "918368872108", verified_at: "2026-09-16T00:00:00Z" });
    H.rows.set("other@x.com", { email: "other@x.com", phone: "08368872108", verified_at: "2026-09-16T00:00:00Z" });
    expect(await resolveAccount("8368872108")).toBeNull();
  });

  it("does not match a different number that merely shares some digits", async () => {
    H.rows.set(EMAIL, { email: EMAIL, phone: "8368872108", verified_at: "2026-09-16T00:00:00Z" });
    expect(await resolveAccount("919999972108")).toBeNull();
  });

  it("sends and resets by number exactly as it does by email", async () => {
    seedVerified(); seedUser();
    await sendResetCode(PHONE);
    expect(H.issued).toEqual([{ phone: PHONE }]);
    expect(await resetPassword(PHONE, "123456", "a-brand-new-password")).toBe("ok");
    expect(verifyPassword("a-brand-new-password", H.users.get(EMAIL)!.password_hash as string)).toBe(true);
  });
});

// The unique index compares strings, so 8368872108 and 918368872108 are two
// rows to the database and one handset to everybody else. One phone must not
// end up in charge of two accounts.
describe("one handset, one account", () => {
  it("refuses to verify a number already verified elsewhere, country code or not", async () => {
    H.rows.set("first@analytixlabs.co.in", { email: "first@analytixlabs.co.in", phone: "918368872108", verified_at: "2026-09-16T00:00:00Z" });
    // Claimed before the other account verified it (or entered by an admin).
    H.rows.set(EMAIL, { email: EMAIL, phone: "8368872108", verified_at: null, set_by: "admin" });
    await expect(confirmVerification(EMAIL, "123456")).rejects.toThrow(/already the recovery number/i);
    expect(H.rows.get(EMAIL)!.verified_at).toBeNull();
  });

  // 9 Dec 2026: the code went out, the person typed it, and only then heard the
  // number could never be theirs. Say so before sending anything.
  it("says so before sending a code, not after it is typed", async () => {
    H.rows.set("first@analytixlabs.co.in", { email: "first@analytixlabs.co.in", phone: "918368872108", verified_at: "2026-09-16T00:00:00Z" });
    const r = await startVerification(EMAIL, "8368872108");
    expect(r).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/already the recovery number for another account/i) });
    expect(H.issued).toHaveLength(0);
  });

  it("lets the same account re-verify its own number", async () => {
    await startVerification(EMAIL, PHONE);
    await expect(confirmVerification(EMAIL, "123456")).resolves.toBe(true);
  });
});

// The whole point of the feature, and the thing it originally could not do: a
// person who has forgotten their password cannot sign in, cannot therefore
// verify a number, and so could never be helped by a reset that required one.
describe("an admin-set number works before it is verified", () => {
  beforeEach(() => { seedUser(); });

  it("receives a reset code although nobody has proved it yet", async () => {
    await claimForAccount(EMAIL, PHONE);
    expect(H.rows.get(EMAIL)!.verified_at).toBeNull();
    await sendResetCode(EMAIL);
    expect(H.issued).toEqual([{ phone: PHONE }]);
  });

  it("identifies the account by the number too", async () => {
    await claimForAccount(EMAIL, PHONE);
    expect(await resolveAccount(PHONE)).toBe(EMAIL);
  });

  it("resets the password, and verifies itself by being used", async () => {
    await claimForAccount(EMAIL, PHONE);
    expect(await resetPassword(EMAIL, "123456", "a-brand-new-password")).toBe("ok");
    // Receiving the code IS the proof enrolment asks for, so it stops being
    // provisional rather than staying usable-but-unproved forever.
    expect(H.rows.get(EMAIL)!.verified_at).toBeTruthy();
  });

  // The distinction the whole change rests on. A number claimed from inside a
  // session is what a session thief would plant; an admin typed the other one,
  // and an admin can already set this person's password outright.
  it("but a SELF-claimed unverified number still does nothing", async () => {
    await startVerification(EMAIL, PHONE);
    expect(H.rows.get(EMAIL)!.set_by).toBe("self");
    H.issued = [];
    await sendResetCode(EMAIL);
    expect(H.issued).toHaveLength(0);
    expect(await resolveAccount(PHONE)).toBeNull();
    expect(await resetPassword(EMAIL, "123456", "a-brand-new-password")).toBe("no-account");
  });
});

describe("resetting the password", () => {
  beforeEach(() => { seedVerified(); seedUser(); });

  it("sets the new password so the new one verifies and the old does not", async () => {
    expect(await resetPassword(EMAIL, "123456", "a-brand-new-password")).toBe("ok");
    const hash = H.users.get(EMAIL)!.password_hash as string;
    expect(verifyPassword("a-brand-new-password", hash)).toBe(true);
    expect(verifyPassword("old", hash)).toBe(false);
  });

  it("bumps token_version, killing every session that existed before the reset", async () => {
    // If the reason for resetting was that somebody else had the password,
    // leaving their session alive would make the whole exercise pointless.
    await resetPassword(EMAIL, "123456", "a-brand-new-password");
    expect(H.users.get(EMAIL)!.token_version).toBe(4);
  });

  it("refuses a wrong code and changes nothing", async () => {
    H.otpValid = false;
    expect(await resetPassword(EMAIL, "000000", "a-brand-new-password")).toBe("bad-code");
    expect(H.users.get(EMAIL)!.password_hash).toBe("old");
  });

  it("refuses a short password before spending the code", async () => {
    expect(await resetPassword(EMAIL, "123456", "short")).toBe("weak-password");
    expect(H.users.get(EMAIL)!.password_hash).toBe("old");
  });

  it("refuses when the number was never verified", async () => {
    H.rows.set(EMAIL, { email: EMAIL, phone: PHONE, verified_at: null });
    expect(await resetPassword(EMAIL, "123456", "a-brand-new-password")).toBe("no-account");
    expect(H.users.get(EMAIL)!.password_hash).toBe("old");
  });

  it("cannot reset an address that has no member row", async () => {
    H.rows.set("owner@scaletrix.ai", { email: "owner@scaletrix.ai", phone: "919000000000", verified_at: "2026-09-16T00:00:00Z" });
    expect(await resetPassword("owner@scaletrix.ai", "123456", "a-brand-new-password")).toBe("no-account");
  });

  it("cannot reset a deactivated member, code or no code", async () => {
    H.users.set(EMAIL, { id: "u1", email: EMAIL, token_version: 3, password_hash: "old", active: false });
    expect(await resetPassword(EMAIL, "123456", "a-brand-new-password")).toBe("no-account");
    expect(H.users.get(EMAIL)!.password_hash).toBe("old");
  });
});

// Signup proves the owner's WhatsApp number with a code and used to throw the
// proof away, so self-serve owners had no recovery number at all (26 Nov 2026).
describe("the number proved at signup becomes the recovery number", () => {
  it("is saved as verified, so Forgot password can reach it straight away", async () => {
    seedUser();
    await saveProvedPhone(EMAIL, "+91 98765 43210");
    expect(H.rows.get(EMAIL)).toMatchObject({ phone: PHONE, set_by: "self" });
    expect(H.rows.get(EMAIL)!.verified_at).toBeTruthy();
    expect(await sendResetCode(EMAIL)).toBe("whatsapp");
    expect(H.issued).toEqual([{ phone: PHONE }]);
  });
  it("never replaces a number that is already verified", async () => {
    H.rows.set(EMAIL, { email: EMAIL, phone: "918888888888", verified_at: "2026-09-16T00:00:00Z" });
    await saveProvedPhone(EMAIL, PHONE);
    expect(H.rows.get(EMAIL)!.phone).toBe("918888888888");
  });
  it("ignores something that is not a phone number", async () => {
    await saveProvedPhone(EMAIL, "12345");
    expect(H.rows.has(EMAIL)).toBe(false);
  });
});

describe("sendResetCode says which channel the account uses", () => {
  it("'whatsapp' with a usable number, 'none' without one (the route then tries email)", async () => {
    seedUser(); seedVerified();
    expect(await sendResetCode(EMAIL)).toBe("whatsapp");
    H.rows.clear();
    expect(await sendResetCode(EMAIL)).toBe("none");
    expect(await sendResetCode("nobody@example.com")).toBe("none");
  });
});
