// "Fill in the blanks" from each person's own details (11 Dec 2026).
//
// A broadcast blank could be only "Their first name" or "Same text for
// everyone", so a masterclass reminder could not carry each registrant's own
// join link. A blank may now be one of the person's saved details
// (detailtokens.ts), filled per person: when the send starts (campaign.ts
// startSend, so the queue keeps what each person was sent) and again at send
// time for anyone still unfilled (whatsapp.ts sendCampaign), where a person
// without the detail is skipped with the reason, never sent an empty blank.
//
// This file reads contacts (server only); the token rules are in detailtokens.ts.

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { hasDetailTokens, fillDetails, type DetailSource } from "./detailtokens";

export * from "./detailtokens";

const last10 = (p: string) => String(p ?? "").replace(/\D/g, "").slice(-10);

/**
 * This business's contacts' details, keyed by the last 10 digits of the phone.
 * Throws if contacts can't be read, so a caller holds people back rather than
 * reading "no details" for everyone.
 */
export async function detailsByPhone(phones: string[]): Promise<Map<string, DetailSource>> {
  const wanted = new Set<string>();
  for (const p of phones) { const d = String(p ?? "").replace(/\D/g, ""); if (d.length >= 10) wanted.add(last10(d)); }
  const out = new Map<string, DetailSource>();
  if (!wanted.size) return out;
  const keep = (rows: { phone: string; email: string | null; attributes: Record<string, unknown> | null }[] | null) => {
    for (const r of rows ?? []) {
      const k = last10(r.phone);
      if (!wanted.has(k)) continue;
      const had = out.get(k);
      // Two contacts on one number: keep every detail either has.
      out.set(k, had ? { email: had.email || r.email, attributes: { ...(r.attributes ?? {}), ...(had.attributes ?? {}) } } : { email: r.email, attributes: r.attributes ?? {} });
    }
  };
  // Audience recipients ARE contacts.phone values: exact matches, chunked so a
  // large broadcast doesn't build one enormous URL (as consentMissing does).
  const exact = [...new Set(phones.map(p => String(p ?? "").trim()).filter(Boolean))];
  for (let i = 0; i < exact.length; i += 500) {
    const { data, error } = await ownRows(db().from("contacts").select("phone, email, attributes")).in("phone", exact.slice(i, i + 500));
    if (error) throw error;
    keep(data as never);
  }
  // A typed number ("9800000001") is not equal to its stored "919800000001".
  const rest = [...wanted].filter(k => !out.has(k));
  for (let i = 0; i < rest.length; i += 50) {
    const chunk = rest.slice(i, i + 50);
    const { data, error } = await ownRows(db().from("contacts").select("phone, email, attributes")).or(chunk.map(k => `phone.like.*${k}`).join(","));
    if (error) throw error;
    keep(data as never);
  }
  return out;
}

/**
 * Give each recipient whose details are all on file their own values; leave
 * everyone else as they were, for the send to try again and skip with the
 * reason. Recipients with their own values (fee reminders) are untouched. No
 * detail tokens → the same array, and contacts are never read.
 */
export async function fillRecipients<R extends { phone: string; variables?: string[] }>(vars: readonly string[], recipients: R[]): Promise<R[]> {
  if (!hasDetailTokens(vars)) return recipients;
  const need = recipients.filter(r => !r.variables);
  if (!need.length) return recipients;
  const details = await detailsByPhone(need.map(r => r.phone));
  return recipients.map(r => {
    if (r.variables) return r;
    const f = fillDetails(vars, details.get(last10(r.phone)) ?? null);
    return f.missing.length ? r : { ...r, variables: f.values };
  });
}
