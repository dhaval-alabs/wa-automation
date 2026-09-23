// Opening signup before a mail provider exists.
//
// signupOpen() requires the flag AND a transport that can deliver, because
// wa_users.email is the GLOBAL login identity: an address nobody can prove is
// a standing claim on someone else's login, bought for the price of one
// WhatsApp number.
//
// That interlock is right for a public page and wrong for the two weeks before
// one exists — testing the flow, and onboarding a business by hand while the
// sending domain is still being verified. The phone is genuinely proved in
// both cases: the OTP is consumed over WhatsApp before the tenant row is
// written, and for a WhatsApp product that is the identity the thing runs on.
//
// So the escape hatch is a third VALUE on the same variable rather than a
// second variable. These tests are mostly about that choice: it cannot be
// reached by forgetting something, it cannot disagree with itself, and it is
// impossible to leave on quietly.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  signupOpen, signupFlagOn, signupSkipsEmailProof,
  signupBlockedReason, signupUnverifiedWarning, signupVerifyLinkBroken,
} from "../signup";

const ENV = { ...process.env };
beforeEach(() => {
  delete process.env.MINDBIRD_SIGNUP;
  delete process.env.RESEND_API_KEY;
  delete process.env.MAIL_FROM;
  delete process.env.MAIL_TRANSPORT;
  process.env.NEXT_PUBLIC_SITE_URL = "https://portal.example";
});
afterEach(() => { process.env = { ...ENV }; });

const withMail = () => {
  process.env.RESEND_API_KEY = "re_test";
  process.env.MAIL_FROM = "Mindbird <hello@example.com>";
};

describe("the three states of MINDBIRD_SIGNUP", () => {
  it("closed when unset", () => {
    expect(signupOpen()).toBe(false);
    expect(signupFlagOn()).toBe(false);
    expect(signupBlockedReason()).toBeNull();   // nothing to explain; it is off on purpose
  });

  it("`open` still requires mail — the interlock is untouched", () => {
    process.env.MINDBIRD_SIGNUP = "open";
    expect(signupOpen()).toBe(false);
    expect(signupBlockedReason()).toMatch(/RESEND_API_KEY/);

    withMail();
    expect(signupOpen()).toBe(true);
    expect(signupBlockedReason()).toBeNull();
  });

  it("`open-unverified` opens without mail", () => {
    process.env.MINDBIRD_SIGNUP = "open-unverified";
    expect(signupOpen()).toBe(true);
    expect(signupSkipsEmailProof()).toBe(true);
    expect(signupBlockedReason()).toBeNull();   // open, not blocked
  });
});

describe("it cannot be reached by accident", () => {
  it("no other value opens signup, or even counts as the flag being on", () => {
    // Both assertions matter, and the second is not implied by the first.
    // signupFlagOn() is what signupBlockedReason() keys on, so a value it
    // wrongly accepts makes the health board say "MINDBIRD_SIGNUP=open, but
    // signup is still CLOSED — set RESEND_API_KEY" to somebody who actually
    // typed `yes` and never opened anything.
    for (const v of ["", "true", "yes", "1", "on", "openish", "unverified", "open unverified"]) {
      process.env.MINDBIRD_SIGNUP = v;
      expect(signupOpen(), `open: ${JSON.stringify(v)}`).toBe(false);
      expect(signupFlagOn(), `flag: ${JSON.stringify(v)}`).toBe(false);
      expect(signupBlockedReason(), `reason: ${JSON.stringify(v)}`).toBeNull();
    }
  });

  it("is case- and whitespace-insensitive, like the `open` it sits beside", () => {
    process.env.MINDBIRD_SIGNUP = "  Open-Unverified  ";
    expect(signupOpen()).toBe(true);
  });

  it("a mail transport that cannot reach a stranger does not count", () => {
    // `log` prints to a server console nobody outside the building can read,
    // so it would satisfy the gate while guaranteeing no address is proved.
    process.env.MINDBIRD_SIGNUP = "open";
    process.env.MAIL_TRANSPORT = "log";
    expect(signupOpen()).toBe(false);
  });
});

describe("it cannot be left on quietly", () => {
  it("warns whenever signup is open and nothing proves the addresses", () => {
    process.env.MINDBIRD_SIGNUP = "open-unverified";
    const w = signupUnverifiedWarning();
    expect(w).toMatch(/WITHOUT proof/);
    expect(w).toMatch(/global login identity/);   // says WHY it matters
    expect(w).toMatch(/RESEND_API_KEY/);          // says how to end it
  });

  it("says nothing when signup is closed", () => {
    expect(signupUnverifiedWarning()).toBeNull();
    process.env.MINDBIRD_SIGNUP = "open";
    expect(signupUnverifiedWarning()).toBeNull();   // blocked, not unverified
  });

  it("stops warning once mail works, even with the flag still set", () => {
    // At that point the proof IS being sent, so the warning would be a lie
    // and would train somebody to ignore the row.
    process.env.MINDBIRD_SIGNUP = "open-unverified";
    withMail();
    expect(signupOpen()).toBe(true);
    expect(signupUnverifiedWarning()).toBeNull();
  });

  it("the two signup warnings are never both live", () => {
    // One says "you meant to open this and it is shut", the other says "this
    // is open and weaker than it looks". Both at once would be incoherent.
    for (const v of ["open", "open-unverified"]) {
      for (const mail of [true, false]) {
        process.env.MINDBIRD_SIGNUP = v;
        delete process.env.RESEND_API_KEY; delete process.env.MAIL_FROM;
        if (mail) withMail();
        const both = !!signupBlockedReason() && !!signupUnverifiedWarning();
        expect(both, `${v} mail=${mail}`).toBe(false);
      }
    }
  });
});

describe("the state nobody chooses: open, sending, and the link is dead", () => {
  // Everything reads healthy — flag set, Resend answering, signupOpen() true,
  // accounts created — and the confirmation cannot be built because
  // NEXT_PUBLIC_SITE_URL still says localhost. That is the exact state the
  // mail interlock exists to prevent, arrived at without tripping it.

  it("says so when the site URL cannot be clicked from a mail client", () => {
    process.env.MINDBIRD_SIGNUP = "open";
    withMail();
    for (const v of ["http://localhost:3000", "https://your-deployed-url.vercel.app"]) {
      process.env.NEXT_PUBLIC_SITE_URL = v;
      const w = signupVerifyLinkBroken();
      expect(w, v).toMatch(/NEXT_PUBLIC_SITE_URL/);
      expect(w, v).toMatch(/stays unproved/);
      // And signup is still OPEN — which is the whole problem, not a typo.
      expect(signupOpen(), v).toBe(true);
    }
  });

  it("says nothing when the site URL is real", () => {
    process.env.MINDBIRD_SIGNUP = "open";
    withMail();
    expect(signupVerifyLinkBroken()).toBeNull();
  });

  it("says nothing when signup is closed, or when no mail is being sent anyway", () => {
    // A bad site URL on a shut signup page is not this warning's business, and
    // neither is one where nothing is trying to send. Otherwise it fires on
    // every local dev machine and is learnt as noise.
    process.env.NEXT_PUBLIC_SITE_URL = "http://localhost:3000";
    expect(signupVerifyLinkBroken()).toBeNull();                 // closed

    process.env.MINDBIRD_SIGNUP = "open-unverified";
    expect(signupOpen()).toBe(true);
    expect(signupVerifyLinkBroken()).toBeNull();                 // open, but not sending
  });

  it("no two of the three signup warnings are ever live at once", () => {
    // Three mutually exclusive statements about one page: it is shut, it is
    // unproved on purpose, or it is trying to prove and cannot. Any pair at
    // once would be incoherent on the board.
    for (const v of ["", "open", "open-unverified"]) {
      for (const mail of [true, false]) {
        for (const site of ["https://portal.example", "http://localhost:3000"]) {
          process.env.MINDBIRD_SIGNUP = v;
          process.env.NEXT_PUBLIC_SITE_URL = site;
          delete process.env.RESEND_API_KEY; delete process.env.MAIL_FROM;
          if (mail) withMail();
          const live = [signupBlockedReason(), signupUnverifiedWarning(), signupVerifyLinkBroken()]
            .filter(Boolean).length;
          expect(live, `${v} mail=${mail} site=${site}`).toBeLessThanOrEqual(1);
        }
      }
    }
  });
});
