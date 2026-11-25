// Marketing consent that arrives with a contact over the API.
//
// A business's own form (for example a registration page with an unticked "I
// agree to receive WhatsApp messages" box) collects the consent; its system
// sends the contact with { consent: { grantedAt, text, method } }. Recorded the
// same way as any other opt-in: contacts.optin_* is set and a "granted" row is
// written to the consent ledger, with the exact wording the person agreed to as
// the evidence. That is what lets MARKETING templates reach them (whatsapp.ts
// consent gate).
//
// Rules:
//   - only ever GRANTS. A push without consent, or with it false, never clears
//     an opt-in; withdrawal is STOP / the portal, not a missing field.
//   - once per contact: a contact who already has an opt-in on record is left
//     alone, so a form that pushes the same person three times (registered,
//     verified, attended) writes one ledger row, not three.
//   - filtered by the business EXPLICITLY. The company runs on the unconfined
//     service client (tenantcontext.ts); matching on phone alone would grant
//     consent on another business's contact with the same number.

import { db } from "./supabase";

export interface ApiConsent { grantedAt?: string; text: string; method?: string }

const MAX_TEXT = 500;
const MAX_METHOD = 60;
const FUTURE_SLACK_MS = 5 * 60_000;

/** null when the value is acceptable (or absent); otherwise what is wrong with it. */
export function consentProblem(c: unknown, now = Date.now()): string | null {
  if (c === undefined || c === null) return null;
  if (typeof c !== "object" || Array.isArray(c)) return "consent must be an object: { grantedAt, text, method }";
  const o = c as Record<string, unknown>;
  if (typeof o.text !== "string" || !o.text.trim() || o.text.trim().length > MAX_TEXT) {
    return `consent.text is required: the exact wording the person agreed to (up to ${MAX_TEXT} characters)`;
  }
  if (o.method !== undefined && (typeof o.method !== "string" || o.method.trim().length > MAX_METHOD)) return `consent.method is at most ${MAX_METHOD} characters`;
  if (o.grantedAt !== undefined) {
    const t = typeof o.grantedAt === "string" ? Date.parse(o.grantedAt) : NaN;
    if (!Number.isFinite(t)) return "consent.grantedAt is not a date";
    if (t > now + FUTURE_SLACK_MS) return "consent.grantedAt is in the future";
  }
  return null;
}

const digits = (p: string) => (p ?? "").replace(/\D/g, "");

/**
 * Record consent for the rows that carry it. Returns how many contacts gained
 * an opt-in. Never throws for a ledger miss on one group: the caller's import
 * has already succeeded and must not be reported as failed.
 */
export async function grantConsentFromApi(
  tenantId: string,
  rows: { phone: string; consent?: ApiConsent | null }[],
  actor = "api",
  now = Date.now(),
): Promise<number> {
  const wanted = rows.filter(r => r.consent && !consentProblem(r.consent, now));
  if (!wanted.length) return 0;
  const phones = [...new Set(wanted.map(r => digits(r.phone)).filter(p => p.length >= 10))];
  if (!phones.length) return 0;

  const { data: existing, error } = await db().from("contacts").select("id, phone, optin_at")
    .eq("tenant_id", tenantId).in("phone", phones);
  if (error) throw error;
  const byPhone = new Map(((existing ?? []) as { id: string; phone: string; optin_at: string | null }[]).map(c => [c.phone, c]));

  let granted = 0;
  const done = new Set<string>();
  for (const r of wanted) {
    const phone = digits(r.phone);
    const contact = byPhone.get(phone);
    if (!contact || contact.optin_at || done.has(phone)) continue;   // unknown, already opted in, or seen in this request
    done.add(phone);
    const c = r.consent!;
    const at = c.grantedAt ? new Date(Date.parse(c.grantedAt)).toISOString() : new Date(now).toISOString();
    const method = (c.method ?? "").trim() || "web form";
    const evidence = c.text.trim();
    const { data: upd, error: upErr } = await db().from("contacts")
      .update({ optin_at: at, optin_source: "api", optin_method: method, optin_evidence: evidence })
      .eq("tenant_id", tenantId).eq("id", contact.id).is("optin_at", null).select("id");
    if (upErr) throw upErr;
    if (!upd?.length) continue;   // someone else recorded it a moment ago
    // The ledger IS the compliance record: if it cannot be written, undo the
    // claim rather than leave optin_at asserting something nothing backs up.
    const { error: logErr } = await db().from("wa_consent_log").insert({
      tenant_id: tenantId, contact_id: contact.id, phone, event: "granted",
      source: "api", method, evidence, actor, created_at: at,
    });
    if (logErr) {
      await db().from("contacts").update({ optin_at: null, optin_source: null, optin_method: null, optin_evidence: null })
        .eq("tenant_id", tenantId).eq("id", contact.id);
      console.error("[apiconsent] ledger write failed; opt-in not recorded", logErr.message);
      continue;
    }
    granted++;
  }
  return granted;
}
