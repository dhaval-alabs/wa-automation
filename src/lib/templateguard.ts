// Template tamper detection: did a template appear on our WABA that we did not
// create?
//
// This is the EARLIEST warning available for the 14 Sep 2026 class of attack.
// The blast is the last step; before it the attacker has to create templates
// and wait for Meta to approve them. On WABA 107044055497182 they filed 35,
// named confirm_v2_<lang>_<domain>_<n>, in six languages, all under the UTILITY
// category — cheaper than MARKETING and reviewed less suspiciously. Those sat
// there, approved, before a single message went out. Anyone looking at the
// template list would have seen them immediately; nobody had reason to look.
//
// So the template list gets the same treatment as the business profile: a
// baseline of what is supposed to be there, re-checked on every health sweep,
// and a hard failure naming anything new. Templates created through the portal
// adopt themselves, so ordinary work never alerts.
//
// FIRST-SIGHT CAVEAT: with no baseline, the first sweep adopts whatever is live
// — hostile templates included. There is no way around that from inside the
// app: the portal has no record of which of the 115 templates on this account it
// created years ago. So the health check reports the first adoption as a WARN
// naming the count, and the cleanup must run BEFORE the first sweep of a WABA
// that is already compromised. `forgetTemplates` re-arms a WABA afterwards.
//
// Deletions are deliberately NOT alerted on. Removing a template is a normal
// housekeeping act and, in the aftermath of this incident, exactly what the
// cleanup does — 35 deletions firing as findings would bury the signal.

import { getSetting, setSetting } from "./store";

// One record PER WhatsApp account (12 Dec). It used to be one shared record for
// all of a business's accounts, and the health run checks its numbers in
// parallel: each check read the record, added its account and wrote it back,
// so the last write won. The company's record held 3 of its ~19 accounts; the
// rest re-recorded ("first sight") on every hourly run, which means the guard
// never compared them against anything and could never fire. Separate records
// cannot overwrite each other. The old shared record is still read, so a list
// saved before this keeps working.
const LEGACY_KEY = "waba_template_baseline";
const keyFor = (wabaId: string) => `${LEGACY_KEY}:${wabaId}`;
type Store = Record<string, string[]>;

async function readBaseline(wabaId: string): Promise<string[] | null> {
  const own = await getSetting<string[] | null>(keyFor(wabaId), null);
  if (Array.isArray(own)) return own;
  const legacy = (await getSetting<Store>(LEGACY_KEY, {}))[wabaId];
  return Array.isArray(legacy) ? legacy : null;
}

// Meta scopes a template name per WABA but allows one name per language, so the
// name alone is the identity that matters here.
export function templateNames(list: { name?: string }[] | null | undefined): string[] {
  return [...new Set((list ?? []).map(t => (t.name ?? "").trim()).filter(Boolean))].sort();
}

export interface TemplateVerdict {
  adopted: boolean;
  added: string[];
}

export async function verifyTemplates(wabaId: string, live: string[]): Promise<TemplateVerdict> {
  const base = await readBaseline(wabaId);
  if (!base) { await setSetting(keyFor(wabaId), live); return { adopted: true, added: [] }; }
  const known = new Set(base);
  return { adopted: false, added: live.filter(n => !known.has(n)) };
}

// Fold names into the baseline without removing anything. Used when the portal
// creates a template, and when an operator accepts what the sweep found.
export async function adoptTemplates(wabaId: string, names: string[]): Promise<void> {
  if (!wabaId || !names.length) return;
  const merged = [...new Set([...((await readBaseline(wabaId)) ?? []), ...names])].sort();
  await setSetting(keyFor(wabaId), merged);
}

export async function forgetTemplates(wabaId: string): Promise<void> {
  await setSetting(keyFor(wabaId), null);
  // And from the old shared record, or the next read would find it there.
  const legacy = await getSetting<Store>(LEGACY_KEY, {});
  if (!(wabaId in legacy)) return;
  delete legacy[wabaId];
  await setSetting(LEGACY_KEY, legacy);
}

export function describeTemplates(added: string[], limit = 6): string {
  const head = added.slice(0, limit).join(", ");
  const rest = added.length > limit ? `, +${added.length - limit} more` : "";
  return `${added.length} TEMPLATE${added.length === 1 ? "" : "S"} THIS PORTAL DID NOT CREATE — ${head}${rest}. If these are not yours, someone else has management access to this WhatsApp account.`;
}
