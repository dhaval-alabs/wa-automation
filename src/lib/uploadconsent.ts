// Recording opt-in for a list uploaded on the Broadcast screen.
//
// 9 Dec 2026: a CSV uploaded there reached 103 of 4,942 people. Nobody in it
// had an opt-in on record, the screen never said so, and only Contacts → Import
// could record one. This is the same declaration Contacts → Batches → Record
// opt-in makes — a stated basis, saved per person in wa_consent_log under the
// admin's name — made at the point of sending.
//
// Opt-in lives on contacts, so the people are saved as contacts first (an
// upload otherwise only sends). Chunked: the import's duplicate check looks up
// every number in one query and silently falls back to "insert, skip exact
// matches" when a 4,942-number lookup is too big for it.
import { upsertContacts } from "./store";
import { grantConsentBulk } from "./audience";
import { db } from "./supabase";

export type UploadRecipient = { phone: string; name?: string };
const last10 = (p: string) => (p || "").replace(/\D/g, "").slice(-10);
const CHUNK = 300;

/** The stored contact numbers for these people, matched on the last 10 digits. */
async function storedPhones(recipients: UploadRecipient[]): Promise<string[]> {
  const want = [...new Set(recipients.map(r => last10(r.phone)).filter(k => k.length === 10))];
  const out = new Set<string>();
  for (let i = 0; i < want.length; i += 150) {
    const keys = want.slice(i, i + 150);
    const { data, error } = await db().from("contacts").select("phone").or(keys.map(k => `phone.like.*${k}`).join(","));
    if (error) throw error;
    const wanted = new Set(keys);
    for (const c of (data ?? []) as { phone: string }[]) if (wanted.has(last10(c.phone))) out.add(c.phone);
  }
  return [...out];
}

/**
 * Save the uploaded people as contacts and record their opt-in on the stated
 * basis. Never for someone who opted out, and never over an existing opt-in
 * (onlyMissing), exactly like Record opt-in on a batch.
 */
export async function recordUploadConsent(
  recipients: UploadRecipient[],
  p: { reason: string; evidence?: string; actor: string },
): Promise<{ people: number; recorded: number }> {
  for (let i = 0; i < recipients.length; i += CHUNK) {
    await upsertContacts(recipients.slice(i, i + CHUNK).map(r => ({ phone: r.phone, name: r.name ?? "" })), "import");
  }
  const phones = await storedPhones(recipients);
  const recorded = await grantConsentBulk(phones, {
    source: "broadcast_upload",
    method: p.reason,
    evidence: p.evidence?.trim() || `Uploaded on the Broadcast screen by ${p.actor}`,
    actor: p.actor,
    onlyMissing: true,
  });
  return { people: phones.length, recorded };
}
