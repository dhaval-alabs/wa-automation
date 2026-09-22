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
}

export interface SendResult {
  ok: boolean;
  transport: Transport;
  error?: string;
}

const env = (k: string) => (process.env[k] ?? "").trim();

/** The address mail is sent from, e.g. "Mindbird <hello@example.com>". */
export function mailFrom(): string {
  return env("MAIL_FROM");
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
  return transport() === "resend";
}

/** Why mail is not configured, phrased as something to go and do. */
export function mailProblem(): string | null {
  if (mailConfigured()) return null;
  if (!env("RESEND_API_KEY")) return "RESEND_API_KEY is not set — no email can be delivered.";
  if (!mailFrom()) return 'MAIL_FROM is not set — e.g. "Mindbird <hello@yourdomain.com>", on a domain verified with the provider.';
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
  const t = transport();
  const to = (mail.to ?? "").trim();
  if (!to) return { ok: false, transport: t, error: "No recipient" };

  if (t === "none") {
    return { ok: false, transport: t, error: mailProblem() ?? "Email is not configured." };
  }

  if (t === "log") {
    // Deliberately the whole body: in development the console IS the inbox,
    // and a truncated verification link cannot be clicked.
    console.info(`[mail:log] to=${to}\nsubject=${mail.subject}\n${mail.text}`);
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
      // The recipient address is in the log line; the API key never is.
      console.error(`[mail] send to ${to} failed (${res.status}): ${body.slice(0, 300)}`);
      return { ok: false, transport: t, error: `Provider returned ${res.status}` };
    }
    return { ok: true, transport: t };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error(`[mail] send to ${to} threw: ${error}`);
    return { ok: false, transport: t, error };
  }
}
