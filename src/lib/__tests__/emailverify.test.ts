// Proving an email address, and the interlock that stops public signup from
// running without that proof.
//
// wa_users.email is the GLOBAL login identity. The failure this guards against
// is not "verification is inconvenient" — it is that one WhatsApp number buys
// a permanent claim on any address on the platform, and its real owner can
// never use the product.
//
// So the things worth driving here are:
//
//   • a link that proves nothing is refused (expired, tampered, wrong purpose)
//   • the `log` transport does NOT count as being able to deliver
//   • signup closes itself when it cannot send
import { describe, it, expect, beforeEach, vi } from "vitest";

let updateResult: { data: unknown; error: unknown } = { data: [{ id: "u1" }], error: null };
let updateCalls: { fn: string; args: unknown[] }[] = [];

function chain() {
  const o: Record<string, unknown> = {};
  for (const m of ["from", "update", "eq", "is", "select"]) {
    o[m] = (...args: unknown[]) => { updateCalls.push({ fn: m, args }); return o; };
  }
  o.maybeSingle = async () => updateResult;
  o.then = (res: (v: unknown) => unknown) => Promise.resolve(updateResult).then(res);
  return o;
}
vi.mock("../supabase", () => ({ serviceDb: () => chain(), db: () => chain() }));

beforeEach(() => {
  updateResult = { data: [{ id: "u1" }], error: null };
  updateCalls = [];
  process.env.ADMIN_JWT_SECRET = "a-test-secret-that-is-long-enough-to-derive";
  delete process.env.RESEND_API_KEY;
  delete process.env.MAIL_FROM;
  delete process.env.MAIL_TRANSPORT;
  process.env.NEXT_PUBLIC_SITE_URL = "https://portal.example";
  vi.resetModules();
});

describe("the link", () => {
  it("proves the address it was issued for", async () => {
    const { createVerifyToken, emailFromToken } = await import("../emailverify");
    const t = await createVerifyToken("Priya@Acme.com");
    // Normalised, because login resolves the address in lower case.
    expect(await emailFromToken(t)).toBe("priya@acme.com");
  });

  it("proves nothing when it is absent, empty or gibberish", async () => {
    const { emailFromToken } = await import("../emailverify");
    for (const t of [undefined, "", "not-a-token", "a.b.c"]) {
      expect(await emailFromToken(t as string | undefined), String(t)).toBeNull();
    }
  });

  it("proves nothing once tampered with", async () => {
    const { createVerifyToken, emailFromToken } = await import("../emailverify");
    const t = await createVerifyToken("priya@acme.com");
    const [h, , s] = t.split(".");
    // Re-encode the payload for a different address, keeping the signature.
    const forged = `${h}.${Buffer.from(JSON.stringify({ sub: "owner@victim.com", exp: 9999999999 })).toString("base64url")}.${s}`;
    expect(await emailFromToken(forged)).toBeNull();
  });

  it("CANNOT be used as a 2FA ticket, and a ticket cannot verify an email", async () => {
    // The reason this token has its own derived key. A verification link goes
    // through mail servers, browser history and link scanners before anyone
    // clicks it — it is the least protected token the system issues, so the
    // one property that must hold is that it is accepted nowhere else.
    const { createVerifyToken, emailFromToken } = await import("../emailverify");
    const { createPendingTicket, verifyPendingTicket } = await import("../auth");

    const verifyLink = await createVerifyToken("priya@acme.com");
    const ticket = await createPendingTicket(
      { email: "priya@acme.com", name: "Priya", role: "admin", tokenVersion: 0, tenantId: "t1" },
      "verify",
    );

    expect(await verifyPendingTicket(verifyLink)).toBeNull();
    expect(await emailFromToken(ticket)).toBeNull();
  });

  it("points at the deployment's own address", async () => {
    const { verifyUrl } = await import("../emailverify");
    expect(verifyUrl("abc")).toBe("https://portal.example/api/signup/verify?token=abc");
  });

  it("is refused outright when the deployment does not know its own address", async () => {
    // This link is the one URL in the product that is opened in a MAIL CLIENT,
    // on a device that has never visited the site. A relative path or a
    // copied-from-.env.example placeholder is not a degraded link here, it is
    // a dead one, and the person who follows it cannot find their way to the
    // right one.
    const { verifyUrl } = await import("../emailverify");
    for (const v of [undefined, "", "http://localhost:3000", "https://your-deployed-url.vercel.app", "https://example.com"]) {
      if (v === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
      else process.env.NEXT_PUBLIC_SITE_URL = v;
      expect(verifyUrl("abc"), String(v)).toBeNull();
    }
  });
});

describe("sending the confirmation", () => {
  const mailWorks = () => {
    process.env.RESEND_API_KEY = "re_123";
    process.env.MAIL_FROM = "Mindbird <hello@example.com>";
  };

  it("sends the absolute link when everything is in place", async () => {
    mailWorks();
    let body = "";
    vi.stubGlobal("fetch", async (_u: string, init: { body: string }) => {
      body = init.body;
      return new Response("{}", { status: 200 });
    });
    const { sendVerification } = await import("../emailverify");
    expect(await sendVerification("priya@acme.com", "Priya Sharma")).toBe(true);
    expect(body).toContain("https://portal.example/api/signup/verify?token=");
    expect(body).toContain("Priya");          // greets by first name, not the whole one
    vi.unstubAllGlobals();
  });

  it("sends NOTHING rather than a confirmation whose link goes nowhere", async () => {
    // The state this guards is the quiet one: the flag is set, Resend answers,
    // signupOpen() is true, accounts are created — and the only broken part is
    // a URL, which the provider still reports as delivered. Sending it would
    // burn the one 48-hour token and teach a brand-new customer that the
    // product is broken.
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    mailWorks();
    process.env.NEXT_PUBLIC_SITE_URL = "http://localhost:3000";
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    const { sendVerification } = await import("../emailverify");
    expect(await sendVerification("priya@acme.com", "Priya")).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    // And it says so where somebody can find it, naming the variable to fix.
    expect(JSON.stringify(err.mock.calls)).toContain("NEXT_PUBLIC_SITE_URL");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("does not send when mail is not configured at all", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const { sendVerification } = await import("../emailverify");
    expect(await sendVerification("priya@acme.com", "Priya")).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("recording the proof", () => {
  it("only ever sets a timestamp that is still null", async () => {
    // Following an old link must not move an existing timestamp and rewrite
    // when the proof actually happened.
    const { markVerified } = await import("../emailverify");
    await markVerified("priya@acme.com");
    expect(updateCalls).toContainEqual({ fn: "is", args: ["email_verified_at", null] });
    expect(updateCalls).toContainEqual({ fn: "eq", args: ["email", "priya@acme.com"] });
  });
});

describe("can this deployment actually deliver?", () => {
  it("no, with nothing configured", async () => {
    const { mailConfigured, transport, mailProblem } = await import("../mail");
    expect(transport()).toBe("none");
    expect(mailConfigured()).toBe(false);
    expect(mailProblem()).toMatch(/RESEND_API_KEY/);
  });

  it("NO for the log transport — it prints, it does not deliver", async () => {
    // The load-bearing one. If `log` counted as configured, the signup
    // interlock below would be satisfied by a setting that guarantees no
    // address is ever proved — a safety property nobody can rely on.
    process.env.MAIL_TRANSPORT = "log";
    const { mailConfigured, transport } = await import("../mail");
    expect(transport()).toBe("log");
    expect(mailConfigured()).toBe(false);
  });

  it("no when a key is set but there is no from address", async () => {
    process.env.RESEND_API_KEY = "re_123";
    const { mailConfigured, mailProblem } = await import("../mail");
    expect(mailConfigured()).toBe(false);
    expect(mailProblem()).toMatch(/MAIL_FROM/);
  });

  it("yes with both", async () => {
    process.env.RESEND_API_KEY = "re_123";
    process.env.MAIL_FROM = "Mindbird <hello@example.com>";
    const { mailConfigured, mailProblem } = await import("../mail");
    expect(mailConfigured()).toBe(true);
    expect(mailProblem()).toBeNull();
  });

  it("NO for the provider's shared testing sender, however it is written", async () => {
    // The one that looks most like working email and is not. Resend hands out
    // onboarding@resend.dev so a key can be tried before a domain is verified,
    // and it delivers to exactly ONE address: the one the Resend account was
    // opened with. So it succeeds perfectly for whoever is testing it and
    // reaches no customer at all — worse than `log`, which at least fails
    // where you can see it.
    process.env.RESEND_API_KEY = "re_123";
    for (const v of [
      "onboarding@resend.dev",
      "Mindbird <onboarding@resend.dev>",
      "Mindbird <ONBOARDING@Resend.Dev>",
      "  Mindbird <onboarding@resend.dev>  ",
    ]) {
      process.env.MAIL_FROM = v;
      vi.resetModules();
      const { mailConfigured, mailProblem, sandboxSender } = await import("../mail");
      expect(sandboxSender(), v).toBe(true);
      expect(mailConfigured(), v).toBe(false);
      expect(mailProblem(), v).toMatch(/account was opened with|account owner/);
    }
  });

  it("yes for a real address on a verified domain, with or without a name", async () => {
    process.env.RESEND_API_KEY = "re_123";
    for (const v of ["Mindbird <hello@mindbird.ai>", "hello@mindbird.ai"]) {
      process.env.MAIL_FROM = v;
      vi.resetModules();
      const { mailConfigured, sandboxSender, fromAddress } = await import("../mail");
      expect(sandboxSender(), v).toBe(false);
      expect(fromAddress(), v).toBe("hello@mindbird.ai");
      expect(mailConfigured(), v).toBe(true);
    }
  });

  it("no when MAIL_FROM is not a from-header the provider will accept", async () => {
    // Resend answers 422 for each of these, and signup would have opened on
    // all of them. The third is the one that matters: a dashboard has a Key
    // box and a Value box, and the whole line goes into the Value box.
    process.env.RESEND_API_KEY = "re_123";
    for (const v of [
      "Mindbird",
      "Mindbird <>",
      "Mindbird <hello@mindbird>",
      "MAIL_FROM=Mindbird <hello@mindbird.ai>",
      "Mindbird, Inc. <hello@mindbird.ai>",          // unquoted comma: RFC-invalid
      "Mindbird <hello@mindbird.ai>\nBcc: x@y.com",  // a newline is header injection
    ]) {
      process.env.MAIL_FROM = v;
      vi.resetModules();
      const { mailConfigured, mailProblem } = await import("../mail");
      expect(mailConfigured(), v).toBe(false);
      expect(mailProblem(), v).toBeTruthy();
    }
  });

  it("names the pasted-whole-line mistake instead of calling it invalid", async () => {
    // It contains a perfectly good address, so "MAIL_FROM is not valid" would
    // send somebody looking at the address rather than at the box they typed
    // it into.
    process.env.RESEND_API_KEY = "re_123";
    process.env.MAIL_FROM = "MAIL_FROM=Mindbird <hello@mindbird.ai>";
    const { mailProblem } = await import("../mail");
    expect(mailProblem()).toMatch(/whole \.env line/);
    expect(mailProblem()).toMatch(/part after the "="/);
  });

  it("accepts a quoted display name, including one with a comma", async () => {
    // RFC 5322's rule, not an invented one — and the same one the provider
    // applies, so refusing these would be us being stricter than the thing we
    // are protecting.
    process.env.RESEND_API_KEY = "re_123";
    for (const v of ['"Mindbird, Inc." <hello@mindbird.ai>', "Mindbird Support <hello@mindbird.ai>"]) {
      process.env.MAIL_FROM = v;
      vi.resetModules();
      const { mailConfigured } = await import("../mail");
      expect(mailConfigured(), v).toBe(true);
    }
  });

  it("refuses to send from the testing sender, rather than delivering to one person", async () => {
    // Belt and braces: the refusal belongs to the module, not to whichever
    // caller remembered to ask mailConfigured() first. Resend WOULD accept
    // this call — that is the misleading part.
    vi.spyOn(console, "error").mockImplementation(() => {});
    process.env.RESEND_API_KEY = "re_123";
    process.env.MAIL_FROM = "Mindbird <onboarding@resend.dev>";
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const { sendMail } = await import("../mail");
    await expect(sendMail({ to: "a@b.com", subject: "x", text: "y" })).resolves.toMatchObject({ ok: false });
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("never throws when a send fails", async () => {
    // Called at the end of a signup that has already created a business. An
    // exception here would undo work that was otherwise correct.
    vi.spyOn(console, "error").mockImplementation(() => {});
    process.env.RESEND_API_KEY = "re_123";
    process.env.MAIL_FROM = "Mindbird <hello@example.com>";
    vi.stubGlobal("fetch", async () => { throw new Error("network down"); });
    const { sendMail } = await import("../mail");
    await expect(sendMail({ to: "a@b.com", subject: "x", text: "y" })).resolves.toMatchObject({ ok: false });
    vi.unstubAllGlobals();
  });

  it("never puts the API key in a log line", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    process.env.RESEND_API_KEY = "re_super_secret_value";
    process.env.MAIL_FROM = "Mindbird <hello@example.com>";
    vi.stubGlobal("fetch", async () => new Response("no", { status: 403 }));
    const { sendMail } = await import("../mail");
    await sendMail({ to: "a@b.com", subject: "x", text: "y" });
    expect(JSON.stringify(err.mock.calls)).not.toContain("re_super_secret_value");
    vi.unstubAllGlobals();
  });
});

describe("signup will not open without a way to prove an address", () => {
  it("stays closed when the flag is on but nothing can be sent", async () => {
    process.env.MINDBIRD_SIGNUP = "open";
    const { signupOpen, signupFlagOn, signupBlockedReason } = await import("../signup");
    expect(signupFlagOn()).toBe(true);
    expect(signupOpen()).toBe(false);
    // And it says WHY, rather than looking like somebody left the flag off.
    expect(signupBlockedReason()).toMatch(/RESEND_API_KEY/);
  });

  it("stays closed on the log transport", async () => {
    process.env.MINDBIRD_SIGNUP = "open";
    process.env.MAIL_TRANSPORT = "log";
    const { signupOpen } = await import("../signup");
    expect(signupOpen()).toBe(false);
  });

  it("stays closed on the provider's testing sender", async () => {
    // The load-bearing one. This configuration passes every surface check —
    // key set, from-address set, provider answering — and opens a public door
    // that hands out claims on the global login identity with nothing able to
    // prove a single one of them.
    process.env.MINDBIRD_SIGNUP = "open";
    process.env.RESEND_API_KEY = "re_123";
    process.env.MAIL_FROM = "Mindbird <onboarding@resend.dev>";
    const { signupOpen, signupBlockedReason } = await import("../signup");
    expect(signupOpen()).toBe(false);
    expect(signupBlockedReason()).toMatch(/testing sender/);
  });

  it("opens when the flag is on AND mail works", async () => {
    process.env.MINDBIRD_SIGNUP = "open";
    process.env.RESEND_API_KEY = "re_123";
    process.env.MAIL_FROM = "Mindbird <hello@example.com>";
    const { signupOpen, signupBlockedReason } = await import("../signup");
    expect(signupOpen()).toBe(true);
    expect(signupBlockedReason()).toBeNull();
  });

  it("says nothing when signup is simply switched off", async () => {
    // "Closed because you closed it" is not a problem to report.
    delete process.env.MINDBIRD_SIGNUP;
    const { signupOpen, signupBlockedReason } = await import("../signup");
    expect(signupOpen()).toBe(false);
    expect(signupBlockedReason()).toBeNull();
  });
});
