// Transactional email.
//
// Nothing in this codebase has ever sent an email. That is why signup proves a
// WhatsApp number instead of an address, why there are no team invitations,
// why a password reset leans on a recovery phone, and why an open signup can
// permanently claim any email on the platform with nothing to prove it.
//
// ── Why there is no dependency here ─────────────────────────────────────────
//
// Sending is one HTTPS POST. An SDK would add a supply-chain surface and a
// version to keep current for something that fits in twenty lines, and this
// codebase already talks to Meta, Supabase and LeadSquared the same way.
//
// ── Why a transport and not just "the email provider" ───────────────────────
//
// Resend is implemented because it is the shortest path to working email and
// needs no request signing. It is not a commitment: adding SES or Postmark is
// another branch in send(), not a rewrite, and nothing outside this file knows
// which one is in use.
//
// ── The one thing to be careful about ───────────────────────────────────────
//
// `log` is a development transport that prints the message instead of sending
// it. mailConfigured() returns FALSE for it, deliberately and importantly:
// public signup is gated on mail working, and if a transport that delivers
// nothing counted as working, that gate would be satisfied by a setting that
// guarantees no email is ever received. A safety property nobody can rely on
// is worse than none.

export type Transport = "resend" | "log" | "none";

export interface Mail {
  to: string;
  subject: string;
  /** Plain text is required; HTML is optional and never the only content. */
  text: string;
  html?: string;
  /** What this message is for. Drives the owner console's filter; "other"
   *  when unset, so an unlabelled send is still recorded rather than lost. */
  kind?: "login_code" | "verify" | "password_reset" | "onboarding" | "alert" | "campaign" | "other";
  /** Which business it concerns, for attribution only. */
  tenantId?: string | null;
}

export interface SendResult {
  ok: boolean;
  transport: Transport;
  error?: string;
}

const env = (k: string) => (process.env[k] ?? "").trim();

/** The address mail is sent from, e.g. "Mindbird <hello@mindbird.ai>". */
export function mailFrom(): string {
  return env("MAIL_FROM");
}

/** Just the address out of "Name <addr>", or the whole value if it is bare. */
export function fromAddress(): string {
  const raw = mailFrom();
  const angled = raw.match(/<([^>]+)>/);
  return (angled ? angled[1] : raw).trim().toLowerCase();
}

/**
 * Is the from-address the provider's shared testing sender?
 *
 * Resend hands out onboarding@resend.dev so a key can be tried before a domain
 * is verified, and it accepts ONE recipient: the address the Resend account
 * was opened with. Every other send is rejected.
 *
 * That makes it the exact shape of hole this module was built to refuse. A key
 * is set, a from-address is set, the provider answers, mailConfigured() says
 * yes — and public signup opens on the strength of it while being incapable of
 * confirming a single customer's address. It is worse than the `log`
 * transport, which at least fails obviously: this one delivers perfectly to
 * whoever is testing it and to nobody else, so it reads as working right up
 * until the first real signup.
 *
 * Same rule as `log`, then, for the same reason: reaching only the person who
 * configured it is not delivery.
 */
/** An address for a log line: first letter and domain only ("p…@example.com"). */
export function maskAddress(addr: string): string {
  const a = String(addr ?? "").trim();
  const at = a.lastIndexOf("@");
  return at > 0 ? `${a[0]}…${a.slice(at)}` : "…";
}

export function sandboxSender(): boolean {
  return /@resend\.dev$/.test(fromAddress());
}

const ADDRESS = /^[^<>@\s]+@[^<>@\s]+\.[^<>@\s]{2,}$/;

/**
 * Is MAIL_FROM a from-header the provider will accept?
 *
 * The mistake this exists for: a dashboard has a Key box and a Value box, and
 * the whole `MAIL_FROM=Mindbird <hello@mindbird.ai>` line goes into the Value
 * box. fromAddress() still finds a perfectly good address inside the angle
 * brackets, so mailConfigured() says yes, signup opens — and the provider
 * rejects every send with a 422 because the from header begins "MAIL_FROM=".
 *
 * Third instance of one failure: something that is not delivery satisfying the
 * check that guards public signup. A malformed header, the testing sender and
 * a dead confirmation link all end in the same place — a door open on a
 * promise nothing can keep — so this is checked here rather than left to be
 * noticed in a provider log.
 *
 * The display name rules are RFC 5322's, not invented ones: an unquoted name
 * may not contain the specials, and a quoted one may contain anything. So
 * `Mindbird, Inc. <…>` is refused and `"Mindbird, Inc." <…>` is accepted,
 * which is also exactly what the provider does with them.
 */
export function fromWellFormed(): boolean {
  const raw = mailFrom();
  // The newline arm is belt-and-braces and currently unreachable: ADDRESS
  // excludes whitespace and the angle-bracket match cannot span lines, so a
  // value carrying a second header is already refused below. Deleting a
  // mutation test cannot tell it from a no-op — it stays because it is the
  // only line here whose subject is header injection rather than typos, and
  // it should not depend on a regex two lines down keeping that property.
  if (!raw || /[\r\n]/.test(raw)) return false;

  const angled = raw.match(/^(.*)<([^<>]*)>$/);
  if (!angled) return ADDRESS.test(raw);

  const name = angled[1].trim();
  const quoted = name.match(/^"([^"]*)"$/);
  if (!quoted && /[=;:,<>@"]/.test(name)) return false;
  return ADDRESS.test(angled[2].trim());
}

/**
 * Which transport is in play right now.
 *
 * Resolved per call rather than cached, so adding the key takes effect on the
 * next request instead of needing a restart — and so a test can change it.
 */
export function transport(): Transport {
  if (env("RESEND_API_KEY") && mailFrom()) return "resend";
  if (env("MAIL_TRANSPORT").toLowerCase() === "log") return "log";
  return "none";
}

/**
 * Can this deployment actually deliver an email to a stranger?
 *
 * The question anything security-relevant should ask — not "is a transport
 * set". `log` prints to the server console, which nobody outside the building
 * can read, so it is not delivery.
 */
export function mailConfigured(): boolean {
  return transport() === "resend" && !sandboxSender() && fromWellFormed();
}

/** Why mail is not configured, phrased as something to go and do. */
export function mailProblem(): string | null {
  if (mailConfigured()) return null;
  if (!env("RESEND_API_KEY")) return "RESEND_API_KEY is not set — no email can be delivered.";
  if (!mailFrom()) return 'MAIL_FROM is not set — e.g. "Mindbird <hello@mindbird.ai>", on a domain verified with the provider.';
  if (sandboxSender()) {
    return `MAIL_FROM is ${fromAddress()}, the provider's shared testing sender — it can only deliver to the address the Resend account was opened with, so no customer would ever receive a confirmation. Set it to your own verified domain, e.g. "Mindbird <hello@mindbird.ai>".`;
  }
  if (!fromWellFormed()) {
    // Named precisely, because the pasted-whole-line version contains a valid
    // address and so reads as correct at a glance.
    const pastedLine = /^\s*MAIL_FROM\s*=/i.test(mailFrom());
    return pastedLine
      ? `MAIL_FROM is "${mailFrom()}" — the whole .env line went into the value box. The value is just the part after the "=": Mindbird <hello@mindbird.ai>. The provider rejects the send as it stands.`
      : `MAIL_FROM is "${mailFrom()}", which is not a from-address the provider will accept — use "Name <address@domain>" or a bare address, and quote the name if it contains a comma.`;
  }
  return "Email is not configured.";
}

/**
 * Send one message. Never throws.
 *
 * Callers are sending a verification link or an invitation; none of them can
 * do anything useful with an exception, and a thrown error inside a signup
 * would roll back a business that was otherwise created correctly. So failure
 * comes back as a value and the caller decides what the person sees.
 */
export async function sendMail(mail: Mail): Promise<SendResult> {
  // Recorded through a dynamic import so mail.ts keeps no static dependency
  // on the database: it is reached from paths (and tests) that have none, and
  // a logging table must never be the reason a verification email cannot be
  // composed.
  const log = async (p: { providerId?: string | null; error?: string | null; transport: string }) => {
    try {
      const { recordSend } = await import("./emaillog");
      await recordSend({
        to: (mail.to ?? "").trim(), subject: mail.subject,
        kind: mail.kind ?? "other", tenantId: mail.tenantId ?? null,
        transport: p.transport, providerId: p.providerId ?? null, error: p.error ?? null,
      });
    } catch { /* logging never fails a send */ }
  };

  const t = transport();
  const to = (mail.to ?? "").trim();
  if (!to) return { ok: false, transport: t, error: "No recipient" };

  if (t === "none") {
    const error = mailProblem() ?? "Email is not configured.";
    await log({ transport: t, error });
    return { ok: false, transport: t, error };
  }

  // Refused here as well as in mailConfigured(), so "this deployment cannot
  // mail a stranger" is a property of the module rather than of whoever
  // remembered to ask first. Resend would accept the call and deliver to the
  // account owner, which is the misleading part: the send looks successful to
  // the one person who can never be the customer.
  if (sandboxSender()) {
    console.error(`[mail] refusing to send as ${fromAddress()} — the provider's testing sender reaches nobody but the account owner. Set MAIL_FROM to a verified domain.`);
    const error = mailProblem() ?? "The from-address cannot reach anyone but the account owner.";
    await log({ transport: t, error });
    return { ok: false, transport: t, error };
  }

  if (t === "log") {
    // Deliberately the whole body: in development the console IS the inbox,
    // and a truncated verification link cannot be clicked.
    console.info(`[mail:log] to=${to}\nsubject=${mail.subject}\n${mail.text}`);
    await log({ transport: t });
    return { ok: true, transport: t };
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env("RESEND_API_KEY")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: mailFrom(),
        to: [to],
        subject: mail.subject,
        text: mail.text,
        ...(mail.html ? { html: mail.html } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      // Neither the recipient's address nor the API key is in the log line:
      // the domain is enough to tell a provider problem from a bad address.
      console.error(`[mail] send to ${maskAddress(to)} failed (${res.status}): ${body.slice(0, 300)}`);
      const error = `Provider returned ${res.status}`;
      await log({ transport: t, error });
      return { ok: false, transport: t, error };
    }
    // The provider id is what every later webhook event joins on, so a send
    // recorded without it can never be updated to Delivered.
    const providerId = await res.json().then((d: { id?: string }) => d?.id ?? null).catch(() => null);
    await log({ transport: t, providerId });
    return { ok: true, transport: t };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error(`[mail] send to ${maskAddress(to)} threw: ${error}`);
    await log({ transport: t, error });
    return { ok: false, transport: t, error };
  }
}
