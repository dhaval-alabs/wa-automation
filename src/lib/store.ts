import { audienceBatchIds, MAX_AUDIENCE_BATCHES } from "./batchids";
import { audienceDecided } from "./aiaudience";
import { campaignTitle } from "./campaigntitle";
export { audienceBatchIds, MAX_AUDIENCE_BATCHES } from "./batchids";
import { db, serviceDb } from "./supabase";
import { ownRows, contextTenantId } from "./tenantfilter";
import { startOfDayIn } from "./businessclock";
import { pageAll, idChunks } from "./pagedselect";
import { UNDELETABLE_STATUSES } from "./series";
import type { Platform } from "./channel-label";
import { errorMessage } from "./errors";
import { announce, conversationEvent, phoneDigits } from "./integrations/delivery";
import { pgILikeContains } from "./pgfilter";
import { conversationSearchOr } from "./convsearch";
import { aiTenantId } from "./ai-tenant";
import { DEFAULT_RANGE, bucketKey, bucketKeys, granularityFor, rangeLabel, rangeShort, rangeStart, type Granularity, type RangeKey } from "./analytics-range";

// ── Types ────────────────────────────────────────────────────────────────────
export type CampaignStatus = "draft" | "scheduled" | "sending" | "sent" | "partial" | "failed";
export type AutoTrigger = "contact_added" | "tag_added" | "api_event";

export interface Contact {
  id: string;
  phone: string;
  name: string;
  email: string | null;
  tags: string[];
  attributes: Record<string, string>;
  status: "active" | "optedout";
  source: string | null;
  channelId: string | null;    // first-touch channel (number/account) that produced the lead
  createdAt: string;
}

export interface Campaign {
  id: string;
  name: string | null;
  templateName: string;
  languageCode: string;
  variables: string[];
  headerImageUrl: string | null;
  // pacing / skipWhen: a broadcast sent a little each day (broadcastpacing.ts).
  audience: { mode: "all" | "tag" | "recipients" | "attribute" | "batch"; tag?: string; key?: string; value?: string; batchId?: string; batchIds?: string[];
    pacing?: { perDay: number; windowStartHour?: number; windowEndHour?: number }; skipWhen?: { key: string; value: string; label?: string } } | null;
  status: CampaignStatus;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  errorSummary: string | null;
  scheduledFor: string | null;
  autoSendEnabled: boolean;
  autoSendTrigger: AutoTrigger | null;
  triggerKey: string | null;
  delayValue: number;
  delayUnit: "minutes" | "hours" | "days";
  createdAt: string;
  sentAt: string | null;
  channelId: string | null;     // which WhatsApp number this campaign sends from
  replyFlowId: string | null;   // flow to start when a recipient replies ("bot on broadcast")
  series: string | null;        // runs of one recurring sender, one History entry (0113)
}

const digits = (p: string) => (p || "").replace(/\D/g, "");
const last10 = (p: string) => digits(p).slice(-10);

function mapCampaign(r: Record<string, unknown>): Campaign {
  return {
    id: r.id as string,
    name: (r.name as string | null) ?? null,
    templateName: r.template_name as string,
    languageCode: r.language_code as string,
    variables: (r.variables as string[]) ?? [],
    headerImageUrl: (r.header_image_url as string | null) ?? null,
    audience: (r.audience as Campaign["audience"]) ?? null,
    status: r.status as CampaignStatus,
    totalRecipients: (r.total_recipients as number) ?? 0,
    sentCount: (r.sent_count as number) ?? 0,
    failedCount: (r.failed_count as number) ?? 0,
    errorSummary: (r.error_summary as string | null) ?? null,
    scheduledFor: (r.scheduled_for as string | null) ?? null,
    autoSendEnabled: (r.auto_send_enabled as boolean) ?? false,
    autoSendTrigger: (r.auto_send_trigger as AutoTrigger | null) ?? null,
    triggerKey: (r.trigger_key as string | null) ?? null,
    delayValue: (r.delay_value as number) ?? 0,
    delayUnit: (r.delay_unit as Campaign["delayUnit"]) ?? "minutes",
    createdAt: r.created_at as string,
    sentAt: (r.sent_at as string | null) ?? null,
    channelId: (r.channel_id as string | null) ?? null,
    replyFlowId: (r.reply_flow_id as string | null) ?? null,
    series: (r.series as string | null) ?? null,
  };
}

export function mapContact(r: Record<string, unknown>): Contact {
  return {
    id: r.id as string,
    phone: r.phone as string,
    name: (r.name as string) ?? "",
    email: (r.email as string | null) ?? null,
    tags: (r.tags as string[]) ?? [],
    attributes: (r.attributes as Record<string, string>) ?? {},
    status: r.status as Contact["status"],
    source: (r.source as string | null) ?? null,
    channelId: (r.channel_id as string | null) ?? null,
    createdAt: r.created_at as string,
  };
}

// ── Contacts ──────────────────────────────────────────────────────────────────
// Two numbers are the same person if one is a suffix of the other (a local
// "8368904146" vs its country-coded "918368904146"). Numbers that merely share
// 10 trailing digits but neither is a suffix of the other are kept separate.
const samePerson = (a: string, b: string) => a === b || a.endsWith(b) || b.endsWith(a);

export async function upsertContacts(
  rows: { phone: string; name?: string; email?: string; tags?: string[]; attributes?: Record<string, string> }[],
  source = "import",
  channelId?: string | null,
  // The caller's attribute values win over a contact's existing ones (keys it
  // does not send are kept). Off by default: an import fills, it does not
  // overwrite. The fee-reminder sheet sets it — a corrected amount must land.
  opts: { overwriteAttributes?: boolean } = {},
): Promise<{ inserted: number; updated: number; skipped: number; insertedPhones: string[] }> {
  // channelId = first-touch attribution: stamped on NEW contacts only (updates
  // never touch it), recording which number/account produced the lead.
  const clean = rows
    .map(r => ({
      phone: digits(r.phone),
      name: (r.name ?? "").trim(),
      email: r.email?.trim() || null,
      tags: r.tags ?? [],
      attributes: {
        ...(r.attributes ?? {}),
        ...(source === "import" ? { last_imported_at: new Date().toISOString() } : {}),
      },
      status: "active",
      source,
      ...(channelId ? { channel_id: channelId } : {})
    }))
    .filter(r => r.phone.length >= 10);
  if (clean.length === 0) return { inserted: 0, updated: 0, skipped: rows.length, insertedPhones: [] };

  // Collapse country-code variants of the SAME person within this batch — the
  // longest (country-coded) number wins so sends/conversations stay consistent.
  const batch: typeof clean = [];
  for (const r of clean) {
    const hit = batch.find(b => samePerson(b.phone, r.phone));
    if (hit) {
      if (r.phone.length > hit.phone.length) hit.phone = r.phone;
      hit.tags = [...new Set([...hit.tags, ...r.tags])];
      hit.attributes = { ...r.attributes, ...hit.attributes };
      hit.name = hit.name || r.name; hit.email = hit.email || r.email;
    } else batch.push({ ...r });
  }

  try {
    // Reconcile against existing contacts that share a last-10 (country code may
    // differ). Merge the same-person variants into one country-coded contact.
    const keys = [...new Set(batch.map(r => r.phone.slice(-10)))];
    // ownRows: the company's client is unconfined, and this cluster is then
    // UPDATED and its duplicates DELETED — another business's contact with the
    // same number must never be in it (tenantfilter.ts).
    const { data: ex, error: exErr } = await ownRows(db().from("contacts").select("id,phone,name,email,tags,attributes"))
      .or(keys.map(k => `phone.like.*${k}`).join(","));
    if (exErr) throw exErr;
    type Row = { id: string; phone: string; name: string | null; email: string | null; tags: string[] | null; attributes: Record<string, string> | null };
    const byKey = new Map<string, Row[]>();
    for (const e of (ex ?? []) as Row[]) { const k = digits(e.phone).slice(-10); const a = byKey.get(k) ?? []; a.push(e); byKey.set(k, a); }

    let inserted = 0;
    const insertedPhones: string[] = [];
    let updated = 0;
    const toInsert: typeof clean = [];
    for (const r of batch) {
      const candidates = (byKey.get(r.phone.slice(-10)) ?? []).filter(e => samePerson(digits(e.phone), r.phone));
      if (!candidates.length) { toInsert.push(r); continue; }
      // Keep the longest existing as canonical; only collapse rows that are the
      // same person as it (so a coincidental different-country number is left alone).
      const primary = [...candidates].sort((a, b) => digits(b.phone).length - digits(a.phone).length)[0];
      const cluster = candidates.filter(c => samePerson(digits(c.phone), digits(primary.phone)));
      const phone = [r.phone, ...cluster.map(c => digits(c.phone))].sort((a, b) => b.length - a.length)[0];
      const tags = [...new Set([...cluster.flatMap(c => c.tags ?? []), ...r.tags])];
      const attributes = opts.overwriteAttributes
        ? Object.assign({}, ...cluster.map(c => c.attributes ?? {}), r.attributes)
        : Object.assign({}, r.attributes, ...cluster.map(c => c.attributes ?? {}));
      if (source === "import") {
        attributes.last_imported_at = new Date().toISOString();
      }
      await db().from("contacts").update({
        phone, tags, attributes,
        name: primary.name || r.name,
        email: primary.email || r.email,
        // `source` is deliberately NOT rewritten. It records where the lead
        // first came from, and this function runs for every CRM sync and
        // every inbound message as well as for imports: rewriting it here
        // turned a paid-ads lead into "leadsquared" the next time the CRM
        // was polled. A re-import is already findable by last_imported_at.
      }).eq("id", primary.id);
      updated++;
      for (const dup of cluster.filter(c => c.id !== primary.id)) {
        try {
          await db().from("wa_conversations").update({ contact_id: primary.id }).eq("contact_id", dup.id);
          await db().from("contacts").delete().eq("id", dup.id);
        } catch { /* leave the duplicate row if repoint/delete fails */ }
      }
    }
    if (toInsert.length) {
      let { data, error } = await db().from("contacts").upsert(toInsert, { onConflict: "tenant_id,phone", ignoreDuplicates: true }).select("id, phone");
      // Pre-migration safety (0057): contacts.channel_id missing → retry without it.
      if (error && channelId && (error.code === "42703" || error.code === "PGRST204")) {
        ({ data, error } = await db().from("contacts").upsert(toInsert.map(({ channel_id: _c, ...rest }) => rest), { onConflict: "tenant_id,phone", ignoreDuplicates: true }).select("id, phone"));
      }
      if (error) throw error;
      inserted = data?.length ?? 0;
      insertedPhones.push(...((data ?? []) as { phone: string }[]).map(r => r.phone));
    }
    return { inserted, updated, skipped: rows.length - (inserted + updated), insertedPhones };
  } catch (err) {
    // Dedup failed (e.g. an oversized lookup) — fall back to a plain upsert so
    // the import still lands; the unique phone constraint dedups exact matches.
    console.error("[contacts] dedup failed, plain upsert:", err);
    let { data, error } = await db().from("contacts").upsert(batch, { onConflict: "tenant_id,phone", ignoreDuplicates: true }).select("id, phone");
    if (error && channelId && (error.code === "42703" || error.code === "PGRST204")) {
      ({ data, error } = await db().from("contacts").upsert(batch.map(({ channel_id: _c, ...rest }) => rest), { onConflict: "tenant_id,phone", ignoreDuplicates: true }).select("id, phone"));
    }
    if (error) throw error;
    return { inserted: data?.length ?? 0, updated: 0, skipped: rows.length - (data?.length ?? 0), insertedPhones: ((data ?? []) as { phone: string }[]).map(r => r.phone) };
  }
}

export interface ContactAttrFilter { key: string; op: "is" | "is_not" | "contains"; value: string }

// Whether contacts.last_inbound_at exists yet. Asked once and remembered: a
// "yes" for good, a "no" for five minutes so applying the migration is picked
// up without a redeploy.
let lastInboundColumn: { ok: boolean; at: number } | null = null;
async function contactsHaveLastInbound(): Promise<boolean> {
  if (lastInboundColumn && (lastInboundColumn.ok || Date.now() - lastInboundColumn.at < 300_000)) return lastInboundColumn.ok;
  const { error } = await db().from("contacts").select("last_inbound_at").limit(1);
  lastInboundColumn = { ok: !error, at: Date.now() };
  return !error;
}

export async function listContacts(opts: {
  tag?: string | null; search?: string | null; limit?: number; offset?: number;
  source?: string | null;                               // lead source (contacts.source)
  createdFrom?: string | null; createdTo?: string | null;
  seenFrom?: string | null; seenTo?: string | null;     // last inbound message window
  attrs?: ContactAttrFilter[];
  batchId?: string | null;
  status?: string | null;                               // "active" | "optedout"
} = {}): Promise<{ data: Contact[]; total: number }> {
  // A batch narrows by JOIN, not by a list of ids. Reading the members first
  // and passing them to .in() stops at 1,000 rows (PostgREST caps every
  // response) and puts every id in the URL, so a large batch showed its first
  // thousand people at best and failed outright past a few thousand.
  let q = (opts.batchId
    ? db().from("contacts").select("*, wa_batch_members!inner(batch_id)", { count: "exact" }).eq("wa_batch_members.batch_id", opts.batchId)
    : db().from("contacts").select("*", { count: "exact" })
  ).order("created_at", { ascending: false });
  // On the server, so "Opted out" lists everyone who opted out, not just the
  // ones who happen to be on the page being looked at.
  if (opts.status === "active" || opts.status === "optedout") q = q.eq("status", opts.status);
  if (opts.tag) q = q.contains("tags", [opts.tag]);
  if (opts.source) q = q.eq("source", opts.source);
  // Quoted, not interpolated: a comma in the search box would otherwise end
  // this disjunct and start one of the caller's choosing. See pgfilter.ts.
  if (opts.search) {
    const pat = pgILikeContains(opts.search);
    q = q.or(`name.ilike.${pat},phone.ilike.${pat}`);
  }
  if (opts.createdFrom && opts.createdTo) {
    q = q.or(`and(created_at.gte.${opts.createdFrom},created_at.lte.${opts.createdTo}),and(attributes->>last_imported_at.gte.${opts.createdFrom},attributes->>last_imported_at.lte.${opts.createdTo})`);
  } else if (opts.createdFrom) {
    q = q.or(`created_at.gte.${opts.createdFrom},attributes->>last_imported_at.gte.${opts.createdFrom}`);
  } else if (opts.createdTo) {
    q = q.or(`created_at.lte.${opts.createdTo},attributes->>last_imported_at.lte.${opts.createdTo}`);
  }
  for (const a of opts.attrs ?? []) {
    const key = a.key.trim();
    if (!key) continue;
    if (a.op === "is") q = q.contains("attributes", { [key]: a.value });
    else if (a.op === "is_not") q = q.not("attributes", "cs", JSON.stringify({ [key]: a.value }));
    else q = q.ilike(`attributes->>${key}`, `%${a.value}%`);
  }
  // "Last seen": when the person last messaged us. With the contacts column in
  // place (migration contacts_last_inbound) it is a plain filter with no
  // ceiling. Before that migration it falls back to the older way below, which
  // can show at most the 1,000 most recently active people.
  if ((opts.seenFrom || opts.seenTo) && await contactsHaveLastInbound()) {
    if (opts.seenFrom) q = q.gte("last_inbound_at", opts.seenFrom);
    if (opts.seenTo) q = q.lte("last_inbound_at", opts.seenTo);
  } else if (opts.seenFrom || opts.seenTo) {
    let cq = db().from("wa_conversations").select("phone").not("last_inbound_at", "is", null);
    if (opts.seenFrom) cq = cq.gte("last_inbound_at", opts.seenFrom);
    if (opts.seenTo) cq = cq.lte("last_inbound_at", opts.seenTo);
    // Newest first, so when more than 1,000 people match it is the most
    // recently active who are shown rather than an arbitrary thousand.
    const { data: convs } = await cq.order("last_inbound_at", { ascending: false }).limit(1000);
    const phones = [...new Set((convs ?? []).map(c => digits(c.phone as string)))];
    if (phones.length === 0) return { data: [], total: 0 };
    q = q.in("phone", phones);
  }
  const limit = Math.min(500, opts.limit ?? 100);
  q = q.range(opts.offset ?? 0, (opts.offset ?? 0) + limit - 1);
  const { data, error, count } = await q;
  if (error) throw error;
  return { data: (data ?? []).map(mapContact), total: count ?? 0 };
}

// Recipients for a broadcast audience (active contacts only).
export async function recipientsForAudience(audience: { mode: "all" | "tag" | "attribute" | "batch"; tag?: string; key?: string; value?: string; batchId?: string; batchIds?: string[] }): Promise<{ phone: string; fullName: string }[]> {
  // A named batch owns its own resolution (static membership, or a stored
  // filter re-evaluated now) — see audience.ts. Imported lazily so store.ts and
  // audience.ts don't form a cycle.
  //
  // Several batches are one audience: everybody in any of them, and a person
  // who is in two of them gets the message ONCE. Matched on the last ten
  // digits, because the same person is often stored with and without the
  // country code in different lists.
  if (audience.mode === "batch") {
    const ids = audienceBatchIds(audience);
    if (!ids.length) throw new Error("Batch audience is missing a batch");
    if (ids.length > MAX_AUDIENCE_BATCHES) throw new Error(`Pick at most ${MAX_AUDIENCE_BATCHES} batches for one broadcast.`);
    const { resolveBatch } = await import("./audience");
    const seen = new Set<string>();
    const out: { phone: string; fullName: string }[] = [];
    for (const id of ids) {
      for (const r of await resolveBatch(id)) {
        const k = digits(r.phone).slice(-10);
        if (!k || seen.has(k)) continue;
        seen.add(k);
        out.push(r);
      }
    }
    return out;
  }
  // Paged. This asked for .limit(50000) and guarded with `rows >= 50000`, but
  // PostgREST never returns more than db-max-rows (1,000) per request — so the
  // guard could not fire and the audience was silently cut to 1,000. A
  // workspace of 1,224 active contacts sent "to all" and reached 1,000 of them.
  // order() is what makes range() paging sound; without it Postgres may repeat
  // a row on one page and skip it on the next.
  const rows = await pageAll<{ phone: string; name: string | null }>(() => {
    // ownRows: the company's client is not confined to its own rows, so a
    // company broadcast "to all" or to a tag reached every business's contacts
    // that matched. Filtered to the caller's business explicitly.
    let q = ownRows(db().from("contacts").select("phone, name")).eq("status", "active").order("id");
    if (audience.mode === "tag" && audience.tag) q = q.contains("tags", [audience.tag]);
    if (audience.mode === "attribute" && audience.key) q = q.contains("attributes", { [audience.key]: audience.value ?? "" });
    return q;
  }, { label: `audience:${audience.mode}` });
  return rows.map(r => ({ phone: r.phone, fullName: r.name ?? "" }));
}

// Add one tag to a contact (no-op when missing or already tagged).
export async function addContactTag(phone: string, tag: string): Promise<void> {
  const t = tag.trim();
  if (!t) return;
  const c = await getContactByPhone(phone);
  if (!c || c.tags.includes(t)) return;
  await db().from("contacts").update({ tags: [...c.tags, t] }).eq("id", c.id);
}

// Merge attributes into an existing contact (does not overwrite unrelated keys).
export async function setContactAttributes(phone: string, attributes: Record<string, string>, tenantId?: string | null): Promise<void> {
  const c = await getContactByPhone(phone, tenantId);
  if (!c) return;
  await db().from("contacts").update({ attributes: { ...c.attributes, ...attributes } }).eq("id", c.id);
}

/**
 * Take attributes OFF a contact.
 *
 * setContactAttributes merges, so it can only ever blank a key, never remove
 * it — and a leftover `"rnr_nudge_a_at": ""` reads to a human as "we sent
 * something and lost the date" rather than "we never sent it".
 *
 * The lookup is suffix-aware and the write goes to the row that lookup
 * found, not to the number we were handed. LeadSquared says 8368872108 where
 * we store 918368872108; an exact-match write finds nothing, changes nothing
 * and returns without error. That combination silently lost a whole run's
 * drip log on 1 October, so it is not repeated here.
 */
export async function clearContactAttributes(phone: string, keys: string[]): Promise<boolean> {
  if (!keys.length) return false;
  const c = await getContactByPhoneLoose(phone);
  if (!c) return false;
  const next = { ...(c.attributes ?? {}) };
  let removed = false;
  for (const k of keys) if (k in next) { delete next[k]; removed = true; }
  if (!removed) return false;
  const { error } = await db().from("contacts").update({ attributes: next }).eq("id", c.id);
  return !error;
}

// Partial profile edit from the contact drawer — only the provided fields change.
export async function updateContactProfile(phone: string, patch: { name?: string; email?: string | null; tags?: string[]; attributes?: Record<string, string> }, tenantId?: string | null): Promise<void> {
  const c = await getContactByPhone(phone, tenantId);
  if (!c) return;
  const row: Record<string, unknown> = {};
  if (patch.name !== undefined) row.name = patch.name;
  if (patch.email !== undefined) row.email = patch.email;
  if (patch.tags !== undefined) row.tags = patch.tags;
  if (patch.attributes !== undefined) row.attributes = patch.attributes;
  if (Object.keys(row).length) await db().from("contacts").update(row).eq("id", c.id);
}

// `tenantId`, when given, filters EXPLICITLY — the AI path always passes it,
// because the company runs on the unconfined client where a bare phone match
// could return (and the AI then write to) another business's contact.
export async function getContactByPhone(phone: string, tenantId?: string | null): Promise<Contact | null> {
  let q = db().from("contacts").select("*").eq("phone", digits(phone));
  // No tenant given: the context's, when there is one (tenantfilter.ts).
  const t = tenantId ?? contextTenantId();
  if (t) q = q.eq("tenant_id", t);
  const { data } = await q.maybeSingle();
  return data ? mapContact(data as Record<string, unknown>) : null;
}

// Loose phone lookup: matches country-code variants of the SAME person (a lead
// stored as WhatsApp's 919876543210 found from an LSQ webhook's 9876543210 and
// vice versa). Exact match wins; else the suffix-related candidate with the
// longest (country-coded) number. Input is digits-only ≥10 (else null).
/**
 * Contact ids for many phones in one query, keyed by the phone as given (digits
 * only). A phone stored in another shape (with or without the country code) is
 * found by the loose match, one lookup per miss — misses are rare, since the
 * caller has just upserted these phones.
 */
export async function contactIdsForPhones(phones: string[]): Promise<Map<string, string>> {
  const want = [...new Set(phones.map(digits).filter(p => p.length >= 10))];
  const out = new Map<string, string>();
  if (!want.length) return out;
  const { data, error } = await ownRows(db().from("contacts").select("id, phone")).in("phone", want);
  if (error) throw error;
  for (const r of (data ?? []) as { id: string; phone: string }[]) out.set(r.phone, r.id);
  for (const p of want) {
    if (out.has(p)) continue;
    const c = await getContactByPhoneLoose(p);
    if (c) out.set(p, c.id);
  }
  return out;
}

export async function getContactByPhoneLoose(phone: string): Promise<Contact | null> {
  const p = digits(phone);
  if (p.length < 10) return null;
  const { data } = await ownRows(db().from("contacts").select("*")).like("phone", `%${p.slice(-10)}`).limit(20);
  const rows = ((data ?? []) as Record<string, unknown>[]).map(mapContact).filter(c => samePerson(c.phone, p));
  return rows.find(c => c.phone === p) ?? rows.sort((a, b) => b.phone.length - a.phone.length)[0] ?? null;
}

export async function countContacts(): Promise<number> {
  const { count } = await db().from("contacts").select("*", { count: "exact", head: true }).eq("status", "active");
  return count ?? 0;
}

// ── "This number is not on WhatsApp" (0103) ──────────────────────────────────
//
// Meta answers a send to a number with no WhatsApp account with error 131026.
// Before this that was written to one enrolment's last_error and nowhere
// else, so every later campaign retried the same dead number and nobody could
// list them to be re-checked by phone. The brief calls it "flag as possible
// wrong number", and possible is the right word: 131026 also shows up for a
// number that is simply mistyped, which is the useful thing to tell sales.
//
// Best-effort and column-tolerant: this runs in the send path, and a portal
// that has not applied 0103 yet must keep sending rather than start throwing.
export async function markNumberNotOnWhatsApp(phone: string, reason: string): Promise<boolean> {
  try {
    const { error } = await ownRows(db().from("contacts")
      .update({ wa_unreachable_at: new Date().toISOString(), wa_unreachable_reason: reason.slice(0, 300) }))
      .eq("phone", digits(phone));
    if (error && (error.code === "42703" || error.code === "PGRST204")) return false;   // 0103 not applied
    return !error;
  } catch { return false; }
}

/** Clear the flag — the number gained an account, or it was a false positive. */
export async function clearNumberNotOnWhatsApp(phone: string): Promise<void> {
  try {
    await db().from("contacts")
      .update({ wa_unreachable_at: null, wa_unreachable_reason: null })
      .eq("phone", digits(phone));
  } catch { /* 0103 not applied — nothing to clear */ }
}

// ── A drip send needs a delivery record (0103-era) ──────────────────────────
//
// Meta's delivery callbacks are handled — but updateLogByMessageId only ever
// touches wa_send_log, which the BROADCAST path writes. A sequence send
// created no row there, so a "failed" callback found nothing to update and
// was dropped on the floor.
//
// That is not a reporting nicety. A drip sent four undeliverable messages to
// a test number, and every one of them recorded success: Meta accepted the
// send and returned a message id, the failure arrived seconds later in a
// webhook, and nothing anywhere wrote it down. The enrolment advanced with
// last_error null.
//
// So a drip send logs like a broadcast send does. campaign_id stays null —
// there is no campaign — which is also how these rows can be told apart.
//
// One consequence, and it is the right one: dailySentCount() and the
// outbound analytics count wa_send_log rows without filtering by campaign.
// Drip messages now count toward the daily cap and the outbound total. They
// are sends; Meta's limits apply to them exactly as they do to a broadcast,
// so leaving them out was the bug rather than the feature.
export async function recordSequenceSend(
  p: { phone: string; name?: string | null; metaMessageId?: string | null; campaignId?: string | null },
): Promise<void> {
  if (!p.metaMessageId) return;          // nothing for a callback to match on
  try {
    await db().from("wa_send_log").insert({
      // The drip's hidden campaign (dripcampaign.ts): what sent it, for Live
      // Chat's label, History and the campaign filter.
      ...(p.campaignId ? { campaign_id: p.campaignId } : {}),
      phone: digits(p.phone),
      recipient_name: (p.name ?? "").slice(0, 200),
      status: "sent",
      meta_message_id: p.metaMessageId,
    });
  } catch (e) {
    // Best-effort: a missing receipt must never turn a delivered message
    // into a retried one.
    console.error(JSON.stringify({ tag: "sequence_send_log_failed", error: String(e) }));
  }
}

// ── Whose 24-hour window is open (0103) ─────────────────────────────────────
//
// Meta's customer-service window is per NUMBER. wa_conv_messages has recorded
// the arriving number since 0057, so the evidence is one query — see
// wawindow.ts for what is done with it, and why an inbound we could not
// attribute has to count as permission rather than as a refusal.
export async function inboundWindowEvidence(
  conversationId: string, sinceIso: string,
): Promise<{ openChannelIds: string[]; untaggedInWindow: number }> {
  const { data } = await db().from("wa_conv_messages")
    .select("channel_id")
    .eq("conversation_id", conversationId)
    .eq("source", "inbound")
    .gte("created_at", sinceIso)
    .limit(200);
  const rows = (data ?? []) as { channel_id: string | null }[];
  const open = new Set<string>();
  let untagged = 0;
  for (const r of rows) {
    if (r.channel_id) open.add(r.channel_id);
    else untagged++;
  }
  return { openChannelIds: [...open], untaggedInWindow: untagged };
}

// ── How many automated messages this lead has had today (0103) ───────────────
//
// The brief's "one message per day at most" needs a count, and the only
// honest source is what we actually logged as sent. `source = 'bot'` is the
// right filter: it means nobody decided to send this, a machine did. A
// counsellor typing a reply is an 'agent' message and must never push the
// nurture over its cap — a human choosing to write to somebody is not the
// thing the cap protects them from.
export async function countAutomatedSends(conversationId: string, fromIso: string, toIso: string): Promise<number> {
  const { count } = await db().from("wa_conv_messages")
    .select("*", { count: "exact", head: true })
    .eq("conversation_id", conversationId)
    .in("source", ["bot", "rnr"])          // an RNR nudge is automatic too (0136)
    .gte("created_at", fromIso)
    .lt("created_at", toIso);
  return count ?? 0;
}

// ── Opt-outs ──────────────────────────────────────────────────────────────────
//
// The Do Not Contact list is per business: consent does not transfer (0087).
// Every read and write below goes through ownRows, because the company runs on
// the unconfined service client — a STOP sent to the company's number used to
// suppress the customer for EVERY business, and the company's broadcasts (and
// counts, and the list screen) read every business's opt-outs. Inside a real
// tenant's context the confined client already kept them apart; with
// enforcement off there is no context and every row is the company's by the
// column default, so nothing changes there (tenantfilter.ts). The upsert is
// filed by that default too: the confined business, else the company.
export async function addOptout(phone: string, reason?: string): Promise<void> {
  const { data: before } = await ownRows(db().from("wa_optouts").select("phone")).eq("phone", last10(phone)).limit(1);
  await db().from("wa_optouts").upsert({ phone: last10(phone), reason: reason ?? null }, { onConflict: "tenant_id,phone" });
  await ownRows(db().from("contacts").update({ status: "optedout" })).eq("phone", digits(phone));
  // Told to the business's tools once, when it happens — not again for a
  // second STOP from someone already opted out.
  if (!(before ?? []).length) void announceOptout(phone, reason).catch(() => undefined);
}

// "inbound STOP" / "ig stop" are log words; the team reads the reason.
const optoutReason = (reason?: string) => (!reason ? "opted out in Mindbird" : /\bstop\b/i.test(reason) ? "replied STOP" : reason);

async function announceOptout(phone: string, reason?: string): Promise<void> {
  // The chat it came from: Instagram and Messenger ids are stored verbatim,
  // WhatsApp numbers as digits.
  const { data } = await ownRows(db().from("wa_conversations").select("*")).in("phone", [...new Set([phone.trim(), digits(phone)])]).limit(1);
  const row = (data ?? [])[0] as Record<string, unknown> | undefined;
  announce(row
    ? conversationEvent("contact.opted_out", mapConversation(row), { reason: optoutReason(reason), text: undefined })
    : { key: "contact.opted_out", channelId: null, platform: "whatsapp", phone: phoneDigits(phone), name: "", reason: optoutReason(reason) });
}

export async function removeOptout(phone: string): Promise<void> {
  await ownRows(db().from("wa_optouts").delete()).eq("phone", last10(phone));
  await ownRows(db().from("contacts").update({ status: "active" })).eq("phone", digits(phone));
}

export async function listOptouts(): Promise<{ phone: string; reason: string | null; createdAt: string }[]> {
  const { data } = await ownRows(db().from("wa_optouts").select("*")).order("created_at", { ascending: false });
  return (data ?? []).map(r => ({ phone: r.phone as string, reason: (r.reason as string | null) ?? null, createdAt: r.created_at as string }));
}

// The suppression list. Paged, because this is the one read where a short
// answer is actively harmful: a truncated set means messaging people who asked
// us to stop. It had no bound at all, so it would have started doing exactly
// that the moment the list passed PostgREST's 1,000-row ceiling.
export async function optoutSet(): Promise<Set<string>> {
  const rows = await pageAll<{ phone: string }>(
    () => ownRows(db().from("wa_optouts").select("phone")).order("phone"),
    { label: "optouts" },
  );
  // No catch. An unreadable list is not an empty one: reading it as empty
  // messaged people who had asked us to stop (audit WABA-005). Every sender
  // treats a throw here as "hold back".
  return new Set(rows.map(r => last10(r.phone)));
}

/**
 * Has this one person opted out?
 *
 * optoutSet() reads the whole table, which is right for a broadcast about to
 * filter thousands of recipients and wrong for a single button press by a
 * counsellor. Matched on the last ten digits, like every other phone
 * comparison here, so a country-coded number and a bare one are the same
 * person.
 */
export async function isOptedOut(phone: string): Promise<boolean> {
  const p = last10(phone);
  if (!p) return false;
  const { data, error } = await ownRows(db().from("wa_optouts").select("phone")).like("phone", `%${p}`).limit(1);
  // A failed read is not "not opted out". Throw, so a sender stops rather than
  // messaging someone who said STOP; callers that must not fail catch it.
  if (error) throw error;
  return (data ?? []).length > 0;
}

// ── Campaigns ─────────────────────────────────────────────────────────────────
export async function createCampaign(p: Partial<Campaign> & { templateName: string }): Promise<Campaign> {
  try {
    return await insertCampaign(p);
  } catch (err) {
    // Before migration 0113 there is no series column. The send matters more
    // than the grouping: create the campaign without it, and say so.
    if (p.series && /series/.test(String((err as { message?: string })?.message ?? err))) {
      console.warn(JSON.stringify({ tag: "campaign_series_unavailable", series: p.series, hint: "apply 0113_campaign_series.sql" }));
      return insertCampaign({ ...p, series: null });
    }
    throw err;
  }
}

async function insertCampaign(p: Partial<Campaign> & { templateName: string }): Promise<Campaign> {
  const { data, error } = await db().from("wa_campaigns").insert({
    name: p.name ?? null,
    template_name: p.templateName,
    language_code: p.languageCode ?? "en_US",
    variables: p.variables ?? [],
    header_image_url: p.headerImageUrl ?? null,
    audience: p.audience ?? null,
    status: p.status ?? "draft",
    total_recipients: p.totalRecipients ?? 0,
    scheduled_for: p.scheduledFor ?? null,
    auto_send_enabled: p.autoSendEnabled ?? false,
    auto_send_trigger: p.autoSendTrigger ?? null,
    trigger_key: p.triggerKey ?? null,
    delay_value: p.delayValue ?? 0,
    delay_unit: p.delayUnit ?? "minutes",
    ...(p.channelId ? { channel_id: p.channelId } : {}),
    ...(p.replyFlowId ? { reply_flow_id: p.replyFlowId } : {}),
    ...(p.series ? { series: p.series } : {}),
  }).select().single();
  if (error) throw error;
  return mapCampaign(data as Record<string, unknown>);
}

export async function getCampaign(id: string): Promise<Campaign | null> {
  const { data } = await db().from("wa_campaigns").select("*").eq("id", id).maybeSingle();
  return data ? mapCampaign(data as Record<string, unknown>) : null;
}

// ── History ──────────────────────────────────────────────────────────────────
//
// History lists ordinary broadcasts. It leaves out runs of a series (folded
// into one row each by listSeriesRuns + summariseSeries) and deleted campaigns.
// Both columns arrive by migration — series in 0113, deleted_at in 0114 — and a
// filter on a column that does not exist is an error that would empty the
// screen. So ask which exist and filter only on those. A column once seen is
// remembered; a missing one is asked about again, so applying the migration
// takes effect without a redeploy.
const seenCampaignColumns = new Set<string>();
async function hasCampaignColumn(col: "series" | "deleted_at"): Promise<boolean> {
  if (seenCampaignColumns.has(col)) return true;
  const { error } = await db().from("wa_campaigns").select(col).limit(0);
  if (!error) seenCampaignColumns.add(col);
  return !error;
}

type HistoryColumns = { series: boolean; deletedAt: boolean };
async function historyColumns(): Promise<HistoryColumns> {
  const [series, deletedAt] = await Promise.all([hasCampaignColumn("series"), hasCampaignColumn("deleted_at")]);
  return { series, deletedAt };
}

function ordinaryCampaigns(cols: HistoryColumns, select: string, opts?: { count: "exact"; head?: boolean }) {
  let q = db().from("wa_campaigns").select(select, opts).eq("auto_send_enabled", false);
  if (cols.series) q = q.is("series", null);
  if (cols.deletedAt) q = q.is("deleted_at", null);
  return q;
}

/** One page of History's ordinary broadcasts, newest first, and how many there are in all. */
export async function listCampaignPage(offset: number, limit: number): Promise<{ rows: Campaign[]; total: number }> {
  const cols = await historyColumns();
  const { data, error, count } = await ordinaryCampaigns(cols, "*", { count: "exact" })
    .order("created_at", { ascending: false }).order("id").range(offset, offset + limit - 1);
  if (!error) return { rows: ((data ?? []) as unknown as Record<string, unknown>[]).map(mapCampaign), total: count ?? 0 };
  // PostgREST refuses a range that starts past the last row (PGRST103) rather
  // than returning nothing: a page beyond the end, e.g. after deleting the last
  // campaigns on it.
  if ((error as { code?: string }).code !== "PGRST103") throw error;
  const head = await ordinaryCampaigns(cols, "id", { count: "exact", head: true });
  if (head.error) throw head.error;
  return { rows: [], total: head.count ?? 0 };
}

/** How many ordinary broadcasts are newer than `iso`: where a series row sits among them. */
export async function countCampaignsNewerThan(iso: string): Promise<number> {
  const { count, error } = await ordinaryCampaigns(await historyColumns(), "id", { count: "exact", head: true }).gt("created_at", iso);
  if (error) throw error;
  return count ?? 0;
}

/** Every run of every series (or of one), newest first. Empty before 0113. */
export async function listSeriesRuns(series?: string): Promise<Campaign[]> {
  const cols = await historyColumns();
  if (!cols.series) return [];
  try {
    const rows = await pageAll<Record<string, unknown>>(() => {
      let q = ownRows(db().from("wa_campaigns").select("*")).eq("auto_send_enabled", false);
      q = series ? q.eq("series", series) : q.not("series", "is", null);
      if (cols.deletedAt) q = q.is("deleted_at", null);
      return q.order("created_at", { ascending: false }).order("id");
    }, { label: "series_runs" });
    return rows.map(mapCampaign);
  } catch {
    return [];
  }
}

export interface DeleteCampaignsResult {
  deleted: { id: string; label: string }[];
  refused: { id: string; reason: string }[];
}

/**
 * Delete campaigns from History. A soft delete (0114): the row stays, hidden,
 * because its send log and links are the record of what was sent.
 *
 * Only a finished broadcast can go. One still scheduled or sending has
 * recipients waiting in the queue, and an automation is not a History row at
 * all. The status test is repeated inside the UPDATE, so a scheduled send the
 * cron picks up between the read and the write is not hidden mid-send.
 */
export async function deleteCampaigns(ids: string[]): Promise<DeleteCampaignsResult> {
  if (!(await hasCampaignColumn("deleted_at"))) {
    throw new Error("Deleting campaigns needs migration 0114_campaign_soft_delete.sql — apply it in Supabase, then try again.");
  }
  const { data, error } = await db().from("wa_campaigns")
    .select("id, name, template_name, status, auto_send_enabled, deleted_at").in("id", ids);
  if (error) throw error;
  const found = new Map(((data ?? []) as Record<string, unknown>[]).map(r => [r.id as string, r]));
  const refused: DeleteCampaignsResult["refused"] = [];
  const allowed: string[] = [];
  for (const id of ids) {
    const r = found.get(id);
    if (!r) refused.push({ id, reason: "not found" });
    else if (r.auto_send_enabled) refused.push({ id, reason: "an automation, not a broadcast" });
    else if (UNDELETABLE_STATUSES.includes(r.status as string)) refused.push({ id, reason: `still ${r.status} — wait until it finishes` });
    else allowed.push(id);
  }
  const deleted: DeleteCampaignsResult["deleted"] = [];
  if (allowed.length) {
    const { data: hidden, error: upErr } = await db().from("wa_campaigns")
      .update({ deleted_at: new Date().toISOString() })
      .in("id", allowed).is("deleted_at", null).eq("auto_send_enabled", false)
      .not("status", "in", `(${UNDELETABLE_STATUSES.join(",")})`)
      .select("id");
    if (upErr) throw upErr;
    const changed = new Set(((hidden ?? []) as { id: string }[]).map(r => r.id));
    for (const id of allowed) {
      const r = found.get(id)!;
      const label = `${(r.name as string | null) || (r.template_name as string)}`;
      // Already deleted counts as deleted: pressing it twice is not an error.
      if (changed.has(id) || r.deleted_at) deleted.push({ id, label });
      else refused.push({ id, reason: "started sending — wait until it finishes" });
    }
  }
  return { deleted, refused };
}

export async function updateCampaign(id: string, p: Partial<{ status: CampaignStatus; sentCount: number; failedCount: number; errorSummary: string | null; sentAt: string | null; totalRecipients: number; scheduledFor: string | null }>): Promise<void> {
  const row: Record<string, unknown> = {};
  if (p.status !== undefined) row.status = p.status;
  if (p.sentCount !== undefined) row.sent_count = p.sentCount;
  if (p.failedCount !== undefined) row.failed_count = p.failedCount;
  if (p.errorSummary !== undefined) row.error_summary = p.errorSummary;
  if (p.sentAt !== undefined) row.sent_at = p.sentAt;
  if (p.totalRecipients !== undefined) row.total_recipients = p.totalRecipients;
  if (p.scheduledFor !== undefined) row.scheduled_for = p.scheduledFor;
  const { error } = await db().from("wa_campaigns").update(row).eq("id", id);
  if (error) throw error;
}

export async function getDueScheduledCampaigns(limit = 25): Promise<Campaign[]> {
  // ownRows: the cron's company pass runs on the unconfined service client, so
  // unfiltered this read — and then ran — every business's due work as the
  // company's (wrong number, wrong opt-outs, wrong plan). Each business has its
  // own pass (cronpasses.ts); the company's takes the company's rows only.
  const { data } = await ownRows(db().from("wa_campaigns").select("*")).eq("status", "scheduled").lte("scheduled_for", new Date().toISOString()).limit(limit);
  return (data ?? []).map(r => mapCampaign(r as Record<string, unknown>));
}

// ── Auto-send configs ───────────────────────────────────────────────────────
export async function getAutoSend(trigger: AutoTrigger, triggerKey: string | null): Promise<Campaign | null> {
  let q = db().from("wa_campaigns").select("*").eq("auto_send_enabled", true).eq("auto_send_trigger", trigger);
  if (triggerKey) q = q.eq("trigger_key", triggerKey);
  const { data } = await q.order("created_at", { ascending: false }).limit(1).maybeSingle();
  return data ? mapCampaign(data as Record<string, unknown>) : null;
}

export async function listAutomations(): Promise<Campaign[]> {
  const { data } = await db().from("wa_campaigns").select("*").eq("auto_send_enabled", true).order("created_at", { ascending: false });
  return (data ?? []).map(r => mapCampaign(r as Record<string, unknown>));
}

export async function disableAutomation(id: string): Promise<void> {
  await db().from("wa_campaigns").update({ auto_send_enabled: false }).eq("id", id);
}

// ── Queue ─────────────────────────────────────────────────────────────────────
export async function enqueue(campaignId: string, recipients: { phone: string; fullName: string; variables?: string[] }[]): Promise<number> {
  const seen = new Set<string>();
  const rows = recipients
    .filter(r => { const k = last10(r.phone); if (!k || seen.has(k)) return false; seen.add(k); return digits(r.phone).length >= 10; })
    // `variables` only when the recipient has its own (0112). An ordinary
    // broadcast writes no such column, so it works before that migration; a
    // per-recipient one fails here instead of going out with the wrong values.
    .map(r => ({ campaign_id: campaignId, phone: digits(r.phone), recipient_name: r.fullName ?? "", status: "pending", ...(r.variables ? { variables: r.variables } : {}) }));
  if (rows.length === 0) return 0;
  const { data, error } = await db().from("wa_send_queue").upsert(rows, { onConflict: "campaign_id,phone", ignoreDuplicates: true }).select("id");
  if (error) throw error;
  return data?.length ?? 0;
}

/** Each claimed row's own template values (0112), keyed by queue row id. Rows without any are absent. */
export async function queueVariables(ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!ids.length) return out;
  const { data, error } = await db().from("wa_send_queue").select("id, variables").in("id", ids);
  // Before 0112 the column does not exist, and nothing can have stored values.
  if (error) return out;
  for (const r of (data ?? []) as { id: string; variables: unknown }[]) {
    if (Array.isArray(r.variables)) out.set(r.id, r.variables.map(String));
  }
  return out;
}

// How long a claim is honoured before another drain may take the row back. A
// drain that dies mid-flight (function timeout, deploy, crash) would otherwise
// leave its rows claimed forever and those people would never be sent to.
const CLAIM_TTL_MS = 15 * 60_000;

// Claims up to `limit` queued recipients FOR THIS CALLER ONLY.
//
// This was a bare SELECT, which is not a claim at all: rows stay 'pending'
// until markQueue runs AFTER the whole chunk has gone to Meta, so any drain
// overlapping that window re-read the same rows and sent them again. Two
// schedulers drive this path (Vercel Cron every minute plus the GitHub Actions
// pinger), so overlap was routine — it put 1,739 duplicate marketing templates
// on real phones across the two August 2026 campaigns.
//
// The claim IS the UPDATE's where clause. Under READ COMMITTED Postgres
// re-evaluates it after taking the row lock, so of N concurrent drains exactly
// one flips a given row; the losers never see it in their RETURNING set and so
// never send it. status stays 'pending' (its CHECK constraint is untouched) —
// processed_at is what marks a row taken.
export async function claimPending(campaignId: string, limit: number): Promise<{ id: string; phone: string; fullName: string }[]> {
  // Preferred: SELECT ... FOR UPDATE SKIP LOCKED (migration 0072). Concurrent
  // claimers skip locked rows outright instead of contending for them.
  const rpc = await db().rpc("claim_send_queue", { p_campaign: campaignId, p_limit: limit });
  if (!rpc.error && rpc.data) {
    return (rpc.data as Record<string, unknown>[]).map(r => ({ id: r.id as string, phone: r.phone as string, fullName: (r.recipient_name as string) ?? "" }));
  }
  // Fallback, correct on its own and needing no migration, so the fix is live on
  // deploy. Same processed_at marker as the RPC — two different markers would
  // let a row be claimed under one and re-claimed under the other.
  const unclaimed = `processed_at.is.null,processed_at.lt.${new Date(Date.now() - CLAIM_TTL_MS).toISOString()}`;
  // PostgREST cannot LIMIT an UPDATE, so pick the candidates first. Losing a
  // race here is harmless: the UPDATE below is what actually decides ownership.
  const { data: cand } = await db().from("wa_send_queue")
    .select("id").eq("campaign_id", campaignId).eq("status", "pending")
    .or(unclaimed).order("created_at").limit(limit);
  const ids = (cand ?? []).map(r => r.id as string);
  if (ids.length === 0) return [];
  const { data } = await db().from("wa_send_queue")
    .update({ processed_at: new Date().toISOString() })
    .in("id", ids).eq("status", "pending").or(unclaimed)
    .select("id, phone, recipient_name");
  return (data ?? []).map(r => ({ id: r.id as string, phone: r.phone as string, fullName: (r.recipient_name as string) ?? "" }));
}

// Returns the subset of `phones` this campaign has ALREADY logged a send for,
// as the very strings that were passed in, so the caller can filter its own
// list without knowing that matching happens on the last 10 digits.
//
// Belt and braces behind the claim above. A queued broadcast sends each phone
// exactly once, so a claimed row whose phone is already in the log is a
// duplicate by definition — including the one case the claim cannot cover, a
// drain slow enough to outlive its own CLAIM_TTL_MS and be reclaimed while
// still in flight. 'skipped' is excluded: nothing was sent, so a later attempt
// (consent since granted) is legitimate.
export async function phonesAlreadySent(campaignId: string, phones: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (phones.length === 0) return out;
  const byKey = new Map<string, string[]>();
  for (const p of phones) {
    const k = last10(p);
    if (!k) continue;
    byKey.set(k, [...(byKey.get(k) ?? []), p]);
  }
  const keys = [...byKey.keys()];
  for (let i = 0; i < keys.length; i += 200) {
    const chunk = keys.slice(i, i + 200);
    const { data, error } = await db().from("wa_send_log")
      .select("phone").eq("campaign_id", campaignId)
      .in("status", ["sent", "delivered", "read", "failed"])
      .or(chunk.map(k => `phone.like.*${k}`).join(","));
    if (error) return out;   // never let a lookup failure stall a real send
    for (const r of data ?? []) {
      for (const original of byKey.get(last10(r.phone as string)) ?? []) out.add(original);
    }
  }
  return out;
}

export async function markQueue(ids: string[], status: "sent" | "failed" | "skipped"): Promise<void> {
  if (ids.length === 0) return;
  await db().from("wa_send_queue").update({ status, processed_at: new Date().toISOString() }).in("id", ids);
}

// Hands claimed rows back, untouched, so the next drain picks them up. For the
// people a drain claimed but never tried because the send stopped early (a
// dead token, a rate limit, five failures in a row). Marking them "sent" lost
// them for good (audit WABA-003). Only rows still pending are touched.
export async function releaseQueue(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const { error } = await db().from("wa_send_queue").update({ processed_at: null }).in("id", ids).eq("status", "pending");
  // Not fatal: an unreleased claim lapses on its own after CLAIM_TTL_MS.
  if (error) console.error("[store] releaseQueue failed:", error.message);
}

// Work still SENDABLE: unclaimed, or claimed so long ago the claim has lapsed.
// A chunk in flight is neither remaining nor lost — its rows land as 'sent' the
// moment markQueue runs, and reappear here if that drain dies.
export async function countPending(campaignId: string): Promise<number> {
  const { count } = await db().from("wa_send_queue").select("*", { count: "exact", head: true })
    .eq("campaign_id", campaignId).eq("status", "pending")
    .or(`processed_at.is.null,processed_at.lt.${new Date(Date.now() - CLAIM_TTL_MS).toISOString()}`);
  return count ?? 0;
}

export async function countQueueTotal(campaignId: string): Promise<number> {
  const { count } = await db().from("wa_send_queue").select("*", { count: "exact", head: true }).eq("campaign_id", campaignId).neq("status", "cancelled");
  return count ?? 0;
}

export async function campaignsWithPending(): Promise<string[]> {
  // One read returns at most 1,000 queue ROWS, so a single large campaign
  // filled it and every other campaign with messages waiting went unseen until
  // that one had drained. Ask again, leaving out the campaigns already found.
  const found: string[] = [];
  for (let i = 0; i < 50; i++) {
    // ownRows: see getDueScheduledCampaigns — the company pass drains its own queue only.
    let q = ownRows(db().from("wa_send_queue").select("campaign_id")).eq("status", "pending");
    if (found.length) q = q.not("campaign_id", "in", `(${found.join(",")})`);
    const { data, error } = await q.limit(1000);
    if (error) break;
    const fresh = [...new Set((data ?? []).map(r => r.campaign_id as string))].filter(id => id && !found.includes(id));
    if (!fresh.length) break;
    found.push(...fresh);
  }
  return found;
}

// ── Broadcast → flow arming ("bot on broadcast") ────────────────────────────────
// When a broadcast names a reply flow, each delivered recipient is "armed": their
// next inbound starts that flow. Keyed by last-10 digits so country-code variants
// of the same number match. Best-effort — silently no-ops if the table is absent
// (migration 0035 not applied yet).
export async function armFlow(phones: string[], flowId: string, campaignId: string | null, hours = 168): Promise<void> {
  const seen = new Set<string>();
  const expiresAt = new Date(Date.now() + hours * 3600 * 1000).toISOString();
  const rows = phones
    .map(p => last10(p))
    .filter(k => { if (!k || k.length < 10 || seen.has(k)) return false; seen.add(k); return true; })
    .map(phone => ({ phone, flow_id: flowId, campaign_id: campaignId, expires_at: expiresAt }));
  if (rows.length === 0) return;
  await db().from("wa_flow_arms").upsert(rows, { onConflict: "tenant_id,phone" }).then(undefined, () => undefined);
}

// Returns the armed flow id for this number (if any, unexpired) and consumes it
// so the flow starts only once. Returns null when nothing is armed.
export async function takeArmedFlow(phone: string): Promise<string | null> {
  const key = last10(phone);
  if (!key || key.length < 10) return null;
  try {
    const { data } = await db().from("wa_flow_arms").select("flow_id, expires_at").eq("phone", key).maybeSingle();
    if (!data) return null;
    await db().from("wa_flow_arms").delete().eq("phone", key);
    if (new Date(data.expires_at as string).getTime() < Date.now()) return null;
    return (data.flow_id as string) ?? null;
  } catch { return null; }
}

export async function clearArmedFlow(phone: string): Promise<void> {
  const key = last10(phone);
  if (!key) return;
  await db().from("wa_flow_arms").delete().eq("phone", key).then(undefined, () => undefined);
}

// ── Send log ──────────────────────────────────────────────────────────────────
// `at`: when THIS message went out. Without it sent_at is the moment the row is
// saved, and a batch is saved once at the end, so every recipient got the
// batch's finish time, minutes late (a student's reply then showed above the
// broadcast it answered).
export async function insertLog(entries: { campaignId: string; phone: string; recipientName: string; status: "sent" | "failed" | "skipped"; errorDetail?: string; metaMessageId?: string; at?: string }[]): Promise<void> {
  if (entries.length === 0) return;
  // Errors are returned, not thrown, by the client, so this used to fail in
  // silence (audit WABA-007). Thrown now; the caller decides what to do.
  const { error } = await db().from("wa_send_log").insert(entries.map(e => ({
    campaign_id: e.campaignId, phone: e.phone, recipient_name: e.recipientName,
    status: e.status, error_detail: e.errorDetail ?? null, meta_message_id: e.metaMessageId ?? null,
    ...(e.at ? { sent_at: e.at } : {}),
  })));
  if (error) throw new Error(`send log not saved: ${error.message}`);
}

/**
 * What a campaign dashboard reads: one campaign, or every run of a series,
 * which History shows as one entry with one dashboard.
 */
export type CampaignIds = string | string[];
export const campaignIdList = (c: CampaignIds): string[] => (Array.isArray(c) ? c : [c]);

// Furthest status each PERSON reached in each campaign, keyed by campaign and
// last-10 digits — so a series counts a student's two reminders as two sends,
// while a retry inside one run still counts once.
//
// Both of this function's jobs used to be wrong at scale. It read the log with
// an unbounded select, which PostgREST silently caps at 1000 rows — so a
// campaign with more log rows than that undercounted badly (a 670-person send
// reported 427 sent). And the log can hold several rows per person, whether from
// the duplicate-send race claimPending now closes or from a legitimate retry, so
// every caller has to reduce to one row per person or it counts messages and
// calls them people. Paging here fixes the first; returning this map is what
// lets logCounts and campaignFunnel agree on the second.
// acrossRuns: one person once over every run (a campaign and its retries).
// Otherwise once per run, for a recurring sender whose runs are different
// messages (this week's fee reminder and next week's).
async function bestStatusPerPhone(campaignIds: CampaignIds, acrossRuns = false): Promise<Map<string, string>> {
  const rank: Record<string, number> = { read: 4, delivered: 3, sent: 2, failed: 1, skipped: 0 };
  const best = new Map<string, string>();
  const PAGE = 1000;
  for (const part of idChunks(campaignIdList(campaignIds))) {
    // order() is required for range() to page deterministically.
    for (let from = 0; ; from += PAGE) {
      const q = db().from("wa_send_log").select("campaign_id, phone, status");
      const { data, error } = await (part.length === 1 ? q.eq("campaign_id", part[0]) : q.in("campaign_id", part))
        .order("id").range(from, from + PAGE - 1);
      // An error is an error, never "that's everyone": a partial count was written
      // back onto the campaign as its sent/failed numbers (logCounts callers).
      if (error) throw new Error(`Could not read the send log: ${error.message}`);
      for (const r of data ?? []) {
        const k = acrossRuns ? last10(r.phone as string) : `${r.campaign_id as string}|${last10(r.phone as string)}`, st = r.status as string;
        const cur = best.get(k);
        if (cur === undefined || (rank[st] ?? -1) > (rank[cur] ?? -1)) best.set(k, st);
      }
      if ((data?.length ?? 0) < PAGE) break;
    }
  }
  return best;
}

export async function logCounts(campaignId: string): Promise<{ sent: number; failed: number; delivered: number; read: number }> {
  let sent = 0, failed = 0, delivered = 0, read = 0;
  for (const s of (await bestStatusPerPhone(campaignId)).values()) {
    if (s === "read") { read++; delivered++; sent++; }
    else if (s === "delivered") { delivered++; sent++; }
    else if (s === "sent") sent++;
    else if (s === "failed") failed++;
  }
  return { sent, failed, delivered, read };
}

// Returns whether a row was updated. false = no row with this id in a state it
// may move from: either it already moved on, or the row is not saved yet (the
// webhook retries a "failed" in that case — see FAILED_RETRY_MS there).
export async function updateLogByMessageId(metaMessageId: string, status: "delivered" | "read" | "failed", at: string, errorDetail?: string): Promise<boolean> {
  const row: Record<string, unknown> = { status };
  if (status === "delivered") row.delivered_at = at;
  if (status === "read") { row.read_at = at; row.delivered_at = at; }
  // A send Meta ACCEPTED can still fail on the way out (number not on WhatsApp,
  // blocked, re-engagement window). Keeping the reason is the whole point — a
  // failure count with no "why" can't be acted on.
  if (status === "failed" && errorDetail) row.error_detail = errorDetail.slice(0, 500);
  // Only ever move a receipt FORWARD (sent → delivered → read). Meta can deliver
  // a "delivered" webhook after "read" (or duplicates); without this guard a late
  // event would downgrade the row and the read count would silently shrink.
  // "failed" is only ever accepted from "sent" for the same reason: something
  // already delivered or read must never be rewritten as a failure.
  const allowedFrom = status === "read" ? ["sent", "delivered"] : ["sent"];
  const { data } = await db().from("wa_send_log").update(row)
    .eq("meta_message_id", metaMessageId).in("status", allowedFrom)
    .select("campaign_id");

  // A post-acceptance failure has to reach the CAMPAIGN, not just its log row.
  //
  // Meta answers the send API with a message id, the campaign is written as
  // "sent", and the drop arrives by webhook seconds later. Recording it only in
  // wa_send_log left the campaign reading status="sent", error_summary=null
  // forever — so History showed a clean send, Analytics counted deliveries that
  // never happened, and the reason sat one table away. Proven on 2026-09-01:
  // two broadcasts reported "Sent to 1 recipient." while both messages were
  // dropped under the marketing frequency cap (131049).
  if (status === "failed") {
    const campaignId = (data ?? [])[0]?.campaign_id as string | undefined;
    if (campaignId) await rollUpCampaignOutcome(campaignId, errorDetail);
  }
  return (data ?? []).length > 0;
}

/**
 * Re-derives a campaign's counts from its send log after a late status arrives.
 *
 * Best-effort: a webhook must never fail because a summary could not be written,
 * and a missed roll-up is a stale number rather than lost data — the log rows
 * are the record.
 */
export async function rollUpCampaignOutcome(campaignId: string, reason?: string): Promise<void> {
  try {
    const { sent, failed } = await logCounts(campaignId);
    const patch: Parameters<typeof updateCampaign>[1] = { sentCount: sent, failedCount: failed };
    if (failed > 0) {
      // Keep the campaign "sent" when anything actually landed — a partial send
      // is not a failed one — but never let it stay silent about the shortfall.
      patch.status = sent > 0 ? "sent" : "failed";
      patch.errorSummary = sent > 0
        ? `${failed} of ${sent + failed} not delivered${reason ? ` — ${reason}` : ""}`
        : `Not delivered${reason ? ` — ${reason}` : ""}`;
    }
    await updateCampaign(campaignId, patch);
  } catch (err) {
    console.error("[store] rollUpCampaignOutcome failed:", errorMessage(err));
  }
}

export async function dailySentCount(): Promise<number> {
  // The BUSINESS's midnight. The server runs on UTC, so a local-midnight here
  // reset "sent today" at 05:30 IST, in the middle of the working morning.
  const since = startOfDayIn(new Date());
  // ownRows: the daily cap is the business's own. Unfiltered, the company's
  // headroom was spent by every other business's sends.
  const { count, error } = await ownRows(db().from("wa_send_log").select("*", { count: "exact", head: true })).gte("sent_at", since.toISOString()).in("status", ["sent", "delivered", "read"]);
  // An unreadable count is not zero. Zero is a full day's allowance, so a
  // failed read used to lift the daily cap entirely (audit WABA-006).
  if (error) throw new Error(`Couldn't read today's send count: ${error.message}`);
  return count ?? 0;
}

// ── Scheduled (auto-send) ─────────────────────────────────────────────────────
export async function scheduleSend(p: { campaignId: string; contactId: string | null; phone: string; recipientName: string; trigger: string; sendAfter: string }): Promise<void> {
  await db().from("wa_scheduled_sends").insert({
    campaign_id: p.campaignId, contact_id: p.contactId, phone: digits(p.phone),
    recipient_name: p.recipientName, trigger: p.trigger, send_after: p.sendAfter, status: "pending",
  });
}

export async function getDueScheduledSends(limit = 150): Promise<{ id: string; campaignId: string; phone: string; recipientName: string }[]> {
  // ownRows: see getDueScheduledCampaigns.
  const { data } = await ownRows(db().from("wa_scheduled_sends").select("id, campaign_id, phone, recipient_name")).eq("status", "pending").lte("send_after", new Date().toISOString()).order("send_after").limit(limit);
  return (data ?? []).map(r => ({ id: r.id as string, campaignId: r.campaign_id as string, phone: r.phone as string, recipientName: (r.recipient_name as string) ?? "" }));
}

// Claims due auto-sends for this run. The cron is pinged every minute and a
// run can last five, so runs overlap; reading "pending" and marking afterwards
// let two runs send the same reminder (audit WABA-004). The claim IS this
// update's where clause: under READ COMMITTED Postgres re-checks it after
// taking the row lock, so exactly one run flips a given row and only that run
// gets it back. Same processed_at marker and lapse as the broadcast queue, so
// a run that dies mid-send frees its rows after SCHEDULED_CLAIM_TTL_MS.
const SCHEDULED_CLAIM_TTL_MS = 15 * 60_000;
export async function claimScheduledSends(ids: string[]): Promise<{ id: string; campaignId: string; phone: string; recipientName: string }[]> {
  if (ids.length === 0) return [];
  const unclaimed = `processed_at.is.null,processed_at.lt.${new Date(Date.now() - SCHEDULED_CLAIM_TTL_MS).toISOString()}`;
  const { data, error } = await ownRows(db().from("wa_scheduled_sends").update({ processed_at: new Date().toISOString() }))
    .in("id", ids).eq("status", "pending").or(unclaimed)
    .select("id, campaign_id, phone, recipient_name");
  if (error) throw new Error(`Couldn't claim auto-sends: ${error.message}`);
  return (data ?? []).map(r => ({ id: r.id as string, campaignId: r.campaign_id as string, phone: r.phone as string, recipientName: (r.recipient_name as string) ?? "" }));
}

// Hands claimed auto-sends back, for the ones a run never tried.
export async function releaseScheduled(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const { error } = await ownRows(db().from("wa_scheduled_sends").update({ processed_at: null })).in("id", ids).eq("status", "pending");
  if (error) console.error("[store] releaseScheduled failed:", error.message);
}

export async function markScheduled(id: string, status: "sent" | "skipped" | "failed", error?: string): Promise<void> {
  await db().from("wa_scheduled_sends").update({ status, error: error ?? null, processed_at: new Date().toISOString() }).eq("id", id);
}

// ── Conversations (two-way / AI assistant) ────────────────────────────────────
export type ConvStatus = "active" | "paused" | "escalated";
// The channel a conversation arrived on. messenger = Facebook Page DMs;
// webchat = the website widget (visitor id, no phone).
// Alias, not a second definition. This union used to be declared here AND in
// channel-label.ts, which is how a channel can be added to one and missed in
// the other — the drift that let the assistant call every chat a WhatsApp chat.
export type ConvPlatform = Platform;

export interface Conversation {
  id: string;
  phone: string;
  contactId: string | null;
  name: string;
  status: ConvStatus;
  botEnabled: boolean;
  lastMessage: string | null;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  needsReply: boolean;
  labels: string[];
  assignedTo: string | null;
  welcomed: boolean;
  agentId: string | null;
  primaryKbTag: string | null;  // scope AI knowledge to a flow's tagged docs (masterclass etc.)
  aiReplyCount: number;         // AI auto-replies sent so far (capped before human handoff)
  aiSkipAt: string | null;      // when the AI audience rules last left this chat to the team (0138)
  lastAiReplyAt: string | null; // when the AI last replied here, any channel (0138) — Live Chat's "The AI replied"
  platform: ConvPlatform;   // which channel this chat arrived on
  avatarUrl: string | null;     // profile image (Instagram); null for WhatsApp
  isComment: boolean;           // originated from an IG comment (AI reply flow), not a DM
  channelId: string | null;     // which WhatsApp number this chat lives on
  leadPhone: string | null;     // a real phone the lead shared (IG has no phone) — for CRM matching
  /** Two-letter country of a web-chat visitor's connection (migration 0121); null when unknown. */
  country?: string | null;
  handle: string | null;        // WhatsApp @username (lowercased, no @) when the number is hidden
  createdAt: string;
  tenantId?: string | null;     // the business that owns this chat (read-only; never set from input)
  isNew?: boolean;              // set only by the getOrCreateConversation call that created it — never stored
}

export interface ConvMessage {
  id: string;
  role: "user" | "assistant";
  body: string;
  source: "inbound" | "bot" | "agent" | "rnr";   // rnr: an RNR nudge (0136) — automatic, but not the AI
  createdAt: string;
  channelId?: string | null;   // which number/account it arrived on / went out from
  mediaUrl?: string | null;    // e.g. an inbound voice note, playable in Live Chat
  mediaType?: string | null;   // its MIME type, e.g. "audio/ogg"
  mediaRemovedAt?: string | null;  // the file was removed under the plan's retention (0125); the message stays
  metaMessageId?: string | null;   // Meta's wamid — needed to target a reaction at this message
  /** Set on a broadcast or automatic message shown in the chat from the send log (convbroadcasts.ts). */
  broadcast?: { name: string; template: string; status: string; kind: "broadcast" | "automatic" | "drip"; error: string | null } | null;
  /** Meta's delivery report for a message sent outside a campaign (RNR, drips, replies) — convbroadcasts.ts attachDelivery. */
  delivery?: { status: string; reason: string | null; fix: string | null } | null;
}

export function mapConversation(r: Record<string, unknown>): Conversation {
  return {
    id: r.id as string,
    phone: r.phone as string,
    contactId: (r.contact_id as string | null) ?? null,
    name: (r.name as string) ?? "",
    status: (r.status as ConvStatus) ?? "active",
    botEnabled: (r.bot_enabled as boolean) ?? true,
    lastMessage: (r.last_message as string | null) ?? null,
    lastInboundAt: (r.last_inbound_at as string | null) ?? null,
    lastOutboundAt: (r.last_outbound_at as string | null) ?? null,
    needsReply: (r.needs_reply as boolean) ?? false,
    labels: (r.labels as string[]) ?? [],
    assignedTo: (r.assigned_to as string | null) ?? null,
    welcomed: (r.welcomed as boolean) ?? false,
    agentId: (r.agent_id as string | null) ?? null,
    primaryKbTag: (r.primary_kb_tag as string | null) ?? null,
    aiReplyCount: (r.ai_reply_count as number) ?? 0,
    aiSkipAt: (r.ai_audience_skip_at as string | null) ?? null,
    lastAiReplyAt: (r.last_ai_reply_at as string | null) ?? null,
    platform: (r.platform as ConvPlatform) ?? "whatsapp",
    avatarUrl: (r.avatar_url as string | null) ?? null,
    isComment: (r.is_comment as boolean) ?? false,
    channelId: (r.channel_id as string | null) ?? null,
    leadPhone: (r.lead_phone as string | null) ?? null,
    country: (r.country as string | null) ?? null,
    handle: (r.handle as string | null) ?? null,
    createdAt: r.created_at as string,
    tenantId: (r.tenant_id as string | null) ?? null,
  };
}

// Store a conversation's profile image (Instagram). Only sets it when changed.
export async function setConversationAvatar(conversationId: string, url: string): Promise<void> {
  await db().from("wa_conversations").update({ avatar_url: url }).eq("id", conversationId).then(() => {}, () => {});
}

// Flag whether a conversation is an IG comment thread (vs a DM chat). A comment
// triggers the AI public-reply flow; a later DM flips it back to a chat. Tolerant
// of a missing column (pre-0031) so it never breaks the webhook.
export async function setConversationComment(conversationId: string, isComment: boolean): Promise<void> {
  await db().from("wa_conversations").update({ is_comment: isComment }).eq("id", conversationId).then(() => {}, () => {});
}

// Agent opened the chat → mark it read (no longer awaiting our reply).
export async function markConversationRead(conversationId: string): Promise<void> {
  await db().from("wa_conversations").update({ needs_reply: false }).eq("id", conversationId).then(() => {}, () => {});
}

// Bump the AI auto-reply counter (used to cap before handing off to a human).
export async function incAiReplies(conversationId: string, current: number): Promise<void> {
  await db().from("wa_conversations").update({ ai_reply_count: current + 1 }).eq("id", conversationId).then(() => {}, () => {});
}

// Hand a conversation off to a human: escalate, flag for reply, stop the bot.
export async function escalateConversation(conversationId: string): Promise<void> {
  // Read first, so the business's tools hear about a hand-off once — the
  // guard escalates on every message of a chat that is already escalated.
  const { data: before } = await db().from("wa_conversations").select("*").eq("id", conversationId).maybeSingle();
  // Flag the chat for a human (status + needs_reply) but DO NOT turn the bot off.
  // Per the rule "only a human turns the bot off", auto-disabling here was the
  // recurring "bot keeps going silent" regression: it fired on the AI reply cap and
  // on any handoff/complaint, permanently muting the bot. The bot now stays on
  // until a human actually takes over (an inbox/CRM reply or the manual toggle).
  // escalated_at (0068) lets the monthly sweep age these out; isolated retry so
  // a pre-migration DB can never break an escalation.
  const { error } = await db().from("wa_conversations")
    .update({ status: "escalated", needs_reply: true, escalated_at: new Date().toISOString() })
    .eq("id", conversationId);
  if (error && (error.code === "42703" || error.code === "PGRST204")) {
    await db().from("wa_conversations").update({ status: "escalated", needs_reply: true }).eq("id", conversationId).then(() => {}, () => {});
  }
  if (before && (before as Record<string, unknown>).status !== "escalated") {
    // Their own last words, not last_message: our replies write that column
    // too, and Instagram/Messenger send a closing line just before escalating.
    const { data: said } = await db().from("wa_conv_messages").select("body")
      .eq("conversation_id", conversationId).eq("role", "user").order("created_at", { ascending: false }).limit(1);
    const text = ((said ?? [])[0] as { body?: string } | undefined)?.body;
    announce(conversationEvent("chat.escalated", mapConversation(before as Record<string, unknown>), { text: text || undefined }));
  }
}

// Find-or-create by phone. Keeps the latest name if provided; stamps the
// channel (receiving number) on create or when it was unknown.
export async function getOrCreateConversation(phone: string, name?: string, channelId?: string | null, platform: ConvPlatform = "whatsapp"): Promise<Conversation> {
  // Only WhatsApp identifiers are phone numbers; IG IGSIDs, Messenger PSIDs and
  // web-chat visitor ids (web:<uuid>) are opaque — keep them verbatim.
  const p = platform === "whatsapp" ? digits(phone) : phone.trim();
  // ownRows: on the company's unconfined client a bare phone match found — and
  // patched — another business's conversation with the same customer.
  const existing = await ownRows(db().from("wa_conversations").select("*")).eq("phone", p).maybeSingle();
  if (existing.data) {
    const row = existing.data as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    if (name && name.trim() && !row.name) patch.name = name.trim();
    // OWNERSHIP IS STICKY. channel_id is the number/account that OWNS this lead
    // — the one a portal reply/template leaves from (credsFor(conv.channelId)).
    // It is NOT "the number they last wrote to": that used to be overwritten on
    // every inbound message and every coexistence echo, which silently sent one
    // counselor's manual reply out through ANOTHER counselor's personal number
    // (whoever the customer had messaged most recently). A customer is free to
    // message any of our numbers — each message still records its own true
    // channel on wa_conv_messages — but only a deliberate reassign
    // (reassignConversationChannel) moves ownership. Filling in a genuinely
    // UNKNOWN owner (legacy row / env single-number mode) is not a reassign.
    if (channelId && !row.channel_id) patch.channel_id = channelId;
    if (Object.keys(patch).length) {
      const { error } = await ownRows(db().from("wa_conversations").update(patch)).eq("phone", p);
      if (!error) {
        Object.assign(row, patch);
        if (patch.channel_id) void logOwnerChange(row.id as string, channelId!, "system", "First known number for this lead");
      }
    }
    return mapConversation(row);
  }
  const contact = platform === "instagram" ? null : await getContactByPhone(p);
  const base: Record<string, unknown> = { phone: p, name: (name ?? contact?.name ?? "").trim(), contact_id: contact?.id ?? null, platform };
  let ins = await db().from("wa_conversations").insert(channelId ? { ...base, channel_id: channelId } : base).select().single();
  // channel_id / platform column missing (migration not applied) — retry minimal.
  if (ins.error && (channelId || platform !== "whatsapp")) ins = await db().from("wa_conversations").insert({ phone: p, name: (name ?? contact?.name ?? "").trim(), contact_id: contact?.id ?? null }).select().single();
  if (ins.error) {
    // Race: another inbound created it first — re-read.
    const retry = await ownRows(db().from("wa_conversations").select("*")).eq("phone", p).single();
    return mapConversation(retry.data as Record<string, unknown>);
  }
  const created = mapConversation(ins.data as Record<string, unknown>);
  // Open the ownership trail with the first-touch number, so the detail panel
  // can always say where the lead came from.
  if (created.channelId) void logOwnerChange(created.id, created.channelId, "system", "First contact");
  // isNew lets an INBOUND caller announce a new lead (emitOutbound). It is not
  // announced here: this also runs when Mindbird writes first — a CRM send, a
  // sequence, a nudge — and those are not new leads.
  return { ...created, isNew: true };
}

export interface OwnerHistoryEntry {
  id: string;
  channelId: string | null;
  changedBy: string;
  reason: string | null;
  createdAt: string;
}

// Append to a conversation's ownership trail. Best-effort and isolated: a
// pre-migration DB (table absent) must never break an inbound webhook or a
// reply, so this swallows its own errors.
export async function logOwnerChange(conversationId: string, channelId: string | null, changedBy: string, reason?: string | null): Promise<void> {
  // try/catch, not just a rejected-promise handler: callers fire this with
  // `void` on the inbound path, so anything thrown here (rather than returned as
  // a Supabase error) would surface as an unhandled rejection.
  try {
    await db().from("wa_conversation_owner_history")
      .insert({ conversation_id: conversationId, channel_id: channelId, changed_by: changedBy || "system", reason: reason ?? null })
      .then(() => {}, () => {});
  } catch { /* trail is diagnostic — never break a message for it */ }
}

// A conversation's ownership trail, oldest first. Returns [] when the table
// isn't there yet (migration 0070 not applied) so the panel just renders empty.
export async function getOwnerHistory(conversationId: string): Promise<OwnerHistoryEntry[]> {
  // Never let a missing table (code deployed ahead of migration 0070) take the
  // whole Live Chat thread down with it — the trail is supplementary.
  try {
    const { data, error } = await db().from("wa_conversation_owner_history")
      .select("id,channel_id,changed_by,reason,created_at")
      .eq("conversation_id", conversationId).order("created_at", { ascending: true });
    if (error) return [];
    return (data ?? []).map(r => ({
      id: r.id as string,
      channelId: (r.channel_id as string | null) ?? null,
      changedBy: (r.changed_by as string) ?? "system",
      reason: (r.reason as string | null) ?? null,
      createdAt: r.created_at as string,
    }));
  } catch { return []; }
}

// Deliberately hand this lead to another number/counselor. The ONLY thing that
// moves ownership — inbound messages and coexistence echoes never do.
export async function reassignConversationChannel(id: string, channelId: string, changedBy: string, reason?: string | null): Promise<void> {
  const { error } = await db().from("wa_conversations").update({ channel_id: channelId }).eq("id", id);
  if (error) throw error;
  await logOwnerChange(id, channelId, changedBy, reason ?? null);
}

// Auto hand-over: a customer writing to a COUNSELLOR'S OWN LINE moves the lead
// to that counsellor.
//
// Ownership is otherwise sticky, and deliberately so — see the long note in
// getOrCreateConversation. Overwriting channel_id on every inbound was a real
// bug: it sent one counsellor's portal reply out through whichever colleague's
// number the customer had written to most recently.
//
// The discriminator is the ARRIVING NUMBER'S MODE, not recency. A `manual`
// channel is a counsellor's 1:1 line, so a customer messaging it IS the
// marketing → sales hand-off; a shared line (Organic, PPC SM, an API number)
// never claims a lead this way, which is what keeps the old bug dead — a
// broadcast reply landing on the marketing number can't pull a lead away from
// the counsellor working it.
//
// This also keeps Meta's 24-hour window honest. The window is per-NUMBER, but a
// portal reply leaves from the owner: with the lead stuck on PPC SM while the
// customer writes to Divesh, the reply went out from a number that had no open
// conversation with them at all.
//
// Returns the conversation as it should now be used, so a reply composed later
// in the same request leaves from the new owner. Takes the arriving channel
// itself rather than an id — the webhook already resolved it, and no extra
// lookup keeps this decidable from its arguments alone.
export async function autoHandoverToCounselorLine(
  conv: Conversation,
  incoming: { id: string; mode?: string | null; name?: string | null } | null | undefined,
): Promise<Conversation> {
  if (!incoming?.id) return conv;                          // env-era / unknown number
  if (conv.channelId === incoming.id) return conv;         // already the owner
  // A conversation with no owner is filled in by getOrCreateConversation and
  // logged as "first known number" — that is not a hand-over.
  if (!conv.channelId) return conv;
  if ((conv.platform ?? "whatsapp") !== "whatsapp") return conv;   // counsellor lines are a WhatsApp concept
  if (incoming.mode !== "manual") return conv;             // shared line — stays sticky
  try {
    await reassignConversationChannel(
      conv.id, incoming.id, "system",
      `Auto: customer messaged ${incoming.name ?? "this personal line"} directly`,
    );
    return { ...conv, channelId: incoming.id };
  } catch {
    return conv;   // never let a hand-over failure drop an inbound message
  }
}

/**
 * Does a counsellor's message from their OWN line take the chat over?
 *
 * Pure. Yes only when the sender is a counsellor's 1:1 line (mode "manual"), the
 * chat is a WhatsApp one with an owner, and that owner is a SHARED line. A chat
 * already on another counsellor's line stays: two counsellors writing to one
 * student must not pull it back and forth.
 */
export function counselorSendTakesOver(
  conv: { channelId: string | null; platform?: string | null },
  owner: { id: string; mode?: string | null } | null,
  sender: { id: string; mode?: string | null },
): boolean {
  if (!conv.channelId || (conv.platform ?? "whatsapp") !== "whatsapp") return false;
  if (sender.mode !== "manual" || conv.channelId === sender.id) return false;
  return !!owner && owner.mode !== "manual";
}

/**
 * A counsellor messaged the student from their own WhatsApp (a coexistence
 * echo): file the chat under their number, as when the student writes to them
 * (autoHandoverToCounselorLine). LeadSquared hands Masterclass leads to
 * counsellors, who answer from their phones; the chat used to stay listed under
 * Masterclass, and portal replies left from the Masterclass number.
 */
export async function autoHandoverOnCounselorSend(
  conv: Conversation,
  sender: { id: string; mode?: string | null; name?: string | null } | null | undefined,
): Promise<Conversation> {
  if (!sender?.id) return conv;
  try {
    // Read directly, not through channels.ts: store.ts reaches client bundles
    // and channels.ts pulls in server-only code.
    const { data: owner } = conv.channelId
      ? await ownRows(db().from("wa_channels").select("id, mode")).eq("id", conv.channelId).maybeSingle()
      : { data: null };
    if (!counselorSendTakesOver(conv, owner ? { id: owner.id as string, mode: owner.mode as string | null } : null, sender)) return conv;
    await reassignConversationChannel(conv.id, sender.id, "system", `Auto: ${sender.name ?? "a counsellor"} messaged the customer from their own WhatsApp`);
    return { ...conv, channelId: sender.id };
  } catch {
    return conv;   // never let a hand-over failure drop the message
  }
}

// Read-only lookup by phone — used by the CRM panel, which must not create
// empty conversations just because an agent opened the tab.
export async function getConversationByPhone(phone: string): Promise<Conversation | null> {
  const { data } = await db().from("wa_conversations").select("*").eq("phone", digits(phone)).maybeSingle();
  return data ? mapConversation(data as Record<string, unknown>) : null;
}

// The newest send from us that reached this person (a campaign, drip or API
// send), with the name of what sent it. counsellorreply.ts reads it to tell a
// reply to a campaign from an ordinary chat. Failed sends never count: a
// message that never arrived cannot be replied to.
export async function latestSendTo(phone: string): Promise<{ sentAt: string; campaign: string | null } | null> {
  const d = digits(phone);
  if (!d) return null;
  const forms = [...new Set([d, d.slice(-10), `91${d.slice(-10)}`])];
  const { data } = await db().from("wa_send_log").select("campaign_id, sent_at, status")
    .in("phone", forms).neq("status", "failed").order("sent_at", { ascending: false }).limit(1);
  const row = (data ?? [])[0] as { campaign_id: string | null; sent_at: string | null } | undefined;
  if (!row?.sent_at) return null;
  let campaign: string | null = null;
  if (row.campaign_id) {
    const { data: c } = await db().from("wa_campaigns").select("name").eq("id", row.campaign_id).maybeSingle();
    campaign = campaignTitle(String((c as { name?: string } | null)?.name ?? "")) || null;
  }
  return { sentAt: row.sent_at, campaign };
}

// Exact (un-normalized) lookup — for non-phone identifiers like a web-chat
// visitor's web:<uuid> key. Read-only; never creates.
export async function getConversationByExactPhone(phone: string): Promise<Conversation | null> {
  // ownRows: in the company's (unconfined) context, never another business's chat.
  const { data } = await ownRows(db().from("wa_conversations").select("*")).eq("phone", phone.trim()).maybeSingle();
  return data ? mapConversation(data as Record<string, unknown>) : null;
}

/**
 * The website chat a widget may read or write, found by its visitor key
 * (`web:<visitorId>`).
 *
 * The visitor id is whatever the browser sends, and it is the ONLY thing the
 * conversation is found by. Confinement alone did not bind it: the company's
 * widget runs on the unconfined client, enforcement-off runs everybody there,
 * and even a confined business has several widgets. So a visitor id copied from
 * one site could read (poll) or write into (message) the chat of another
 * business's — or another channel's — widget.
 *
 * A chat belongs to a widget when that widget OWNS it (channel_id), or — after
 * a deliberate reassign, or on a legacy row with no owner — when the visitor
 * has actually written to it through that widget (each message records the
 * channel it arrived on). A foreign widget can never seed that second proof,
 * because this same check refuses its first message.
 *
 * `foreign` is true when a chat exists under the key but is not this widget's;
 * callers answer exactly as for "no chat", so the key cannot probe for chats.
 */
export async function webchatConversationFor(key: string, channelId: string): Promise<{ conv: Conversation | null; foreign: boolean }> {
  const conv = await getConversationByExactPhone(key);
  if (!conv) return { conv: null, foreign: false };
  if (conv.channelId === channelId) return { conv, foreign: false };
  const { data, error } = await db().from("wa_conv_messages").select("id")
    .eq("conversation_id", conv.id).eq("role", "user").eq("channel_id", channelId).limit(1);
  return !error && (data ?? []).length ? { conv, foreign: false } : { conv: null, foreign: true };
}

// ── WhatsApp username (@handle) identity ─────────────────────────────────────
// A WhatsApp @handle is a non-phone identity, exactly like an Instagram IGSID: we
// key a conversation by it when the lead's number is hidden, then merge into their
// numbered conversation once the number is known. Stored lowercased, without the @.
export const normHandle = (h: string) => (h || "").trim().replace(/^@+/, "").toLowerCase();

// Read-only lookup by @handle (never creates). Matches the dedicated `handle`
// column, not the phone slot.
export async function getConversationByHandle(handle: string): Promise<Conversation | null> {
  const h = normHandle(handle);
  if (!h) return null;
  const { data } = await db().from("wa_conversations").select("*").eq("handle", h).maybeSingle();
  return data ? mapConversation(data as Record<string, unknown>) : null;
}

// Resolve-or-create a WhatsApp conversation keyed by @handle (used when the lead's
// number is hidden). The phone slot holds a synthetic "wa:<handle>" identity — the
// same shape web-chat uses ("web:<uuid>") — so it never collides with a real
// number; the number is backfilled + merged later via setConversationLeadPhone +
// mergeConversations once known.
export async function getOrCreateConversationByHandle(handle: string, opts: { name?: string; channelId?: string | null } = {}): Promise<Conversation | null> {
  const h = normHandle(handle);
  if (!h) return null;
  const existing = await getConversationByHandle(h);
  if (existing) {
    if (opts.channelId && !existing.channelId) await db().from("wa_conversations").update({ channel_id: opts.channelId }).eq("id", existing.id).then(() => {}, () => {});
    return existing;
  }
  const base: Record<string, unknown> = { phone: `wa:${h}`, handle: h, name: (opts.name ?? "").trim(), platform: "whatsapp" };
  if (opts.channelId) base.channel_id = opts.channelId;
  const ins = await db().from("wa_conversations").insert(base).select().single();
  if (ins.error) return (await getConversationByHandle(h)) ?? null;   // race / missing column → re-read
  return mapConversation(ins.data as Record<string, unknown>);
}

// Attach a discovered @handle to an existing conversation (e.g. a numbered one).
// Isolated + best-effort so a pre-migration DB (column absent) can't break callers.
export async function setConversationHandle(id: string, handle: string): Promise<void> {
  const h = normHandle(handle);
  if (!h) return;
  await db().from("wa_conversations").update({ handle: h }).eq("id", id).then(() => {}, () => {});
}

// Merge a (usually handle-only) conversation INTO a canonical one — used when a
// lead first seen by @handle is later matched to their real number. Moves the
// message history to the target, deletes the now-empty source, then backfills
// handle/lead_phone/name onto the target if it was missing them. Deleting the
// source first frees its handle so copying it onto the target can't trip the
// unique handle index. No-op if either conversation is missing.
export async function mergeConversations(fromId: string, intoId: string): Promise<void> {
  if (!fromId || !intoId || fromId === intoId) return;
  const [from, into] = await Promise.all([
    db().from("wa_conversations").select("*").eq("id", fromId).maybeSingle(),
    db().from("wa_conversations").select("*").eq("id", intoId).maybeSingle(),
  ]);
  if (!from.data || !into.data) return;
  const f = from.data as Record<string, unknown>, t = into.data as Record<string, unknown>;
  // 1) Move the message history to the canonical conversation.
  await db().from("wa_conv_messages").update({ conversation_id: intoId }).eq("conversation_id", fromId).then(() => {}, () => {});
  // …and its archived history (0128), or deleting the source would cascade the index away.
  await db().from("wa_message_archive").update({ conversation_id: intoId }).eq("conversation_id", fromId).then(() => {}, () => {});
  // 2) Delete the source (its messages are gone, so nothing cascades away).
  await db().from("wa_conversations").delete().eq("id", fromId).then(() => {}, () => {});
  // 3) Backfill fields the canonical record was missing (source now gone → no index clash).
  const patch: Record<string, unknown> = {};
  if (!t.handle && f.handle) patch.handle = f.handle;
  if (!t.lead_phone && f.lead_phone) patch.lead_phone = f.lead_phone;
  if (!t.name && f.name) patch.name = f.name;
  if (Object.keys(patch).length) await db().from("wa_conversations").update(patch).eq("id", intoId).then(() => {}, () => {});
}

// An Instagram conversation linked to a real phone the lead shared (lead_phone).
// Lets the CRM panel show the IG thread for a lead identified by phone.
export async function getIgConversationByLeadPhone(phone: string): Promise<Conversation | null> {
  const { data } = await db().from("wa_conversations").select("*")
    .eq("platform", "instagram").eq("lead_phone", digits(phone))
    .order("last_inbound_at", { ascending: false }).limit(1).maybeSingle();
  return data ? mapConversation(data as Record<string, unknown>) : null;
}

export async function getConversation(id: string): Promise<Conversation | null> {
  const { data } = await db().from("wa_conversations").select("*").eq("id", id).maybeSingle();
  return data ? mapConversation(data as Record<string, unknown>) : null;
}

/**
 * When something last HAPPENED on a chat — a message in either direction.
 *
 * Epoch 0 for a chat that has never been touched, so it sorts last rather than
 * throwing on a null.
 */
export function conversationActivityAt(c: Pick<Conversation, "lastInboundAt" | "lastOutboundAt">): number {
  return Math.max(
    c.lastInboundAt ? Date.parse(c.lastInboundAt) : 0,
    c.lastOutboundAt ? Date.parse(c.lastOutboundAt) : 0,
  );
}

export async function listConversations(
  opts: { status?: ConvStatus | null; limit?: number; channelIds?: string[] | null; order?: "inbound" | "activity"; only?: "needs_reply" | "escalated" | "bot_off" | "ai_replied" | null; search?: string | null } = {},
): Promise<Conversation[]> {
  // channelIds is the team/number scope (0073). Three distinct meanings, and
  // conflating them leaks or hides chats:
  //   undefined / null → no filter (admins, and the "All numbers" view)
  //   []               → match nothing (a team that owns no numbers yet)
  //   [ids…]           → only those numbers
  //
  // The filter MUST be applied here rather than in the browser: this query is
  // capped at 200 rows against 1,000+ conversations, so filtering client-side
  // would search only the newest page and quietly drop a team's older chats —
  // the same row-cap trap that broke the analytics range filter.
  if (opts.channelIds && opts.channelIds.length === 0) return [];
  const limit = Math.min(200, opts.limit ?? 100);
  const page = (col: "last_inbound_at" | "last_outbound_at") => {
    // ownRows: a super admin has no number filter, so without this the inbox
    // would list every business's chats on the company's unconfined client.
    let q = ownRows(db().from("wa_conversations").select("*"))
      .order(col, { ascending: false, nullsFirst: false })
      .limit(limit);
    if (opts.status) q = q.eq("status", opts.status);
    if (opts.channelIds) q = q.in("channel_id", opts.channelIds);
    // The inbox's own filters, applied BEFORE the page is cut. In the browser
    // they searched only the newest 150 chats, so an older chat still waiting
    // for a reply never appeared under "Needs reply".
    if (opts.only === "needs_reply") q = q.eq("needs_reply", true);
    else if (opts.only === "escalated") q = q.eq("status", "escalated");
    else if (opts.only === "bot_off") q = q.eq("bot_enabled", false);
    else if (opts.only === "ai_replied") q = q.not("last_ai_reply_at", "is", null);   // 0138
    // The search box, over EVERY chat in scope (convsearch.ts). It used to
    // filter the 150 loaded rows in the browser, which on 9 Dec reached back
    // only 7 hours, so an older chat could not be found at all.
    const search = opts.search ? conversationSearchOr(opts.search) : null;
    if (search) q = q.or(search);
    return q;
  };

  // "inbound" — who wrote to US most recently. Right for the 24-hour-window
  // pickers, wrong for an inbox, where a reply we just sent is the latest
  // thing that happened.
  if (opts.order !== "activity") {
    const { data } = await page("last_inbound_at");
    return (data ?? []).map(r => mapConversation(r as Record<string, unknown>));
  }

  // "activity" — ordered by the last message either way. PostgREST cannot sort
  // on greatest(inbound, outbound), so take the top page by each column and
  // merge. That is EXACT, not an approximation: if a row belongs in the true
  // top N by last activity, it cannot be missing from both pages — being
  // absent from the inbound page means N rows have a later inbound (so a later
  // activity), and the same argument holds for outbound.
  //
  // Sorting on inbound alone did not merely mis-order the list, it hid chats:
  // 658 of the 799 conversations messaged in the week to 7 Oct 2026 fell below
  // the 150-row page, including one messaged that morning which had never had
  // an inbound message at all and therefore sorted last of 3,734.
  const [inbound, outbound] = await Promise.all([page("last_inbound_at"), page("last_outbound_at")]);
  const byId = new Map<string, Conversation>();
  for (const r of [...(inbound.data ?? []), ...(outbound.data ?? [])]) {
    const c = mapConversation(r as Record<string, unknown>);
    byId.set(c.id, c);
  }
  return [...byId.values()]
    .sort((a, b) => conversationActivityAt(b) - conversationActivityAt(a))
    .slice(0, limit);
}

/**
 * Chats the lead wrote in since `since`, on these numbers, newest first, paged
 * past the 200-row inbox page (up to `cap`). For views that filter by something
 * the database can't (broadcastreplies.ts). Confined to this business (ownRows).
 */
export async function listConversationsInboundSince(opts: {
  since: string; channelIds: string[] | null; status?: ConvStatus | null; only?: "needs_reply" | "escalated" | "bot_off" | "ai_replied" | null; cap?: number;
}): Promise<Conversation[]> {
  if (opts.channelIds && opts.channelIds.length === 0) return [];
  const rows = await pageAll<Record<string, unknown>>(() => {
    let q = ownRows(db().from("wa_conversations").select("*")).gte("last_inbound_at", opts.since);
    if (opts.status) q = q.eq("status", opts.status);
    if (opts.channelIds) q = q.in("channel_id", opts.channelIds);
    if (opts.only === "needs_reply") q = q.eq("needs_reply", true);
    else if (opts.only === "escalated") q = q.eq("status", "escalated");
    else if (opts.only === "bot_off") q = q.eq("bot_enabled", false);
    else if (opts.only === "ai_replied") q = q.not("last_ai_reply_at", "is", null);   // 0138
    return q.order("last_inbound_at", { ascending: false }).order("id") as never;
  }, { cap: opts.cap ?? 5000, label: "conversations_inbound_since" });
  return rows.map(mapConversation);
}

// Returns the persisted row's id + created_at so callers (e.g. the web-chat
// widget) can seed their client-side dedup state and avoid double-rendering a
// reply that also arrives via polling. null when the insert was swallowed (dup).
export async function appendConvMessage(p: { conversationId: string; role: "user" | "assistant"; body: string; metaId?: string | null; source: "inbound" | "bot" | "agent" | "rnr"; channelId?: string | null; mediaUrl?: string | null; mediaType?: string | null; coverageBand?: string | null; topSim?: number | null; groundingDeferred?: boolean; groundingStripped?: unknown[] }): Promise<{ id: string; createdAt: string } | null> {
  const row: Record<string, unknown> = {
    conversation_id: p.conversationId, role: p.role, body: p.body,
    meta_message_id: p.metaId ?? null, source: p.source,
  };
  // Which number/account this message arrived on / went out from (0057) — the
  // per-message channel log for multi-number setups.
  if (p.channelId) row.channel_id = p.channelId;
  if (p.mediaUrl) { row.media_url = p.mediaUrl; row.media_type = p.mediaType ?? null; }
  // Grounding telemetry (0050) — how well the KB covered this reply + what the
  // firewall did. Optional so callers without it (inbound, flows) are unaffected.
  if (p.coverageBand != null) row.coverage_band = p.coverageBand;
  if (p.topSim != null) row.top_sim = p.topSim;
  if (p.groundingDeferred) row.grounding_deferred = true;
  if (p.groundingStripped && p.groundingStripped.length) row.grounding_stripped = p.groundingStripped;
  let { data, error } = await db().from("wa_conv_messages").insert(row).select("id, created_at").single();
  // Pre-migration safety, GRADUATED so nothing storable is lost. An unknown
  // insert column surfaces as 42703 (Postgres) OR PGRST204 (PostgREST schema
  // cache) — accept both. channel_id is the newest optional column (0057): drop
  // ONLY it first, keeping media (0038) / grounding (0050) which already exist;
  // then fall back to dropping the older optional columns too if also missing.
  if (error && (error.code === "42703" || error.code === "PGRST204") && "channel_id" in row) {
    delete row.channel_id;
    ({ data, error } = await db().from("wa_conv_messages").insert(row).select("id, created_at").single());
  }
  if (error && (error.code === "42703" || error.code === "PGRST204")) {
    for (const k of ["media_url", "media_type", "coverage_band", "top_sim", "grounding_deferred", "grounding_stripped"]) delete row[k];
    ({ data, error } = await db().from("wa_conv_messages").insert(row).select("id, created_at").single());
  }
  // Before 0136 the source check knows only inbound/bot/agent. An RNR nudge
  // is still a real message the lead got: keep it as "bot" (labelled AI, as it
  // was) rather than lose it from the thread.
  if (error && error.code === "23514" && row.source === "rnr") {
    row.source = "bot";
    ({ data, error } = await db().from("wa_conv_messages").insert(row).select("id, created_at").single());
  }
  // Duplicate meta_message_id (webhook retry) is expected — swallow unique violations.
  if (error && error.code !== "23505") throw error;
  if (!data) return null;
  return { id: (data as Record<string, unknown>).id as string, createdAt: (data as Record<string, unknown>).created_at as string };
}

// A Messenger/Instagram send failed (Standard-Access tester gate, 24h window,
// rate cap, Meta API error, …) and would otherwise vanish silently — the lead
// sees nothing, and no error surfaces anywhere in the portal. Post it as a
// visible note in the conversation instead, so an admin can see WHY.
export async function logSendFailure(conversationId: string, channelId: string | null | undefined, reason: string): Promise<void> {
  await appendConvMessage({
    conversationId, role: "assistant",
    body: `⚠️ Reply not delivered: ${reason}`,
    source: "bot", channelId: channelId ?? undefined,
  }).catch(() => undefined);
}

// ── Grounding audit (anti-hallucination L4) ──────────────────────────────────
// Records one async semantic-audit verdict. Fire-and-forget; never throws — an
// observability write must not affect the conversation. No-ops gracefully if the
// 0050 migration hasn't been applied yet (table missing → 42P01).
export interface GroundingAuditRow {
  conversationId: string; messageId?: string | null; question: string; reply: string;
  coverageBand?: string | null; topSim?: number | null; usedChunks?: number | null; chunkSims?: number[];
  grounded: boolean; unsupportedClaims?: unknown; droppedSubquestions?: unknown; sanitizerActions?: unknown; model?: string;
}
export async function recordGroundingAudit(a: GroundingAuditRow): Promise<void> {
  await db().from("wa_grounding_audits").insert({
    conversation_id: a.conversationId, message_id: a.messageId ?? null,
    question: a.question?.slice(0, 2000) ?? "", reply: a.reply?.slice(0, 4000) ?? "",
    coverage_band: a.coverageBand ?? null, top_sim: a.topSim ?? null,
    used_chunks: a.usedChunks ?? null, chunk_sims: a.chunkSims ?? null,
    grounded: a.grounded, unsupported_claims: a.unsupportedClaims ?? null,
    dropped_subquestions: a.droppedSubquestions ?? null, sanitizer_actions: a.sanitizerActions ?? null,
    model: a.model ?? null,
  }).then(() => {}, (e) => console.error("[grounding-audit] persist failed:", e?.message ?? e));
}

export interface GroundingAuditView {
  id: string; conversationId: string; question: string; reply: string;
  coverageBand: string | null; topSim: number | null; grounded: boolean;
  unsupportedClaims: unknown; droppedSubquestions: unknown; sanitizerActions: unknown;
  createdAt: string; contactName: string | null; phone: string | null;
}

// Flagged (grounded=false) audits, newest first — powers the admin grounding panel.
export async function listGroundingAudits(opts: { limit?: number; onlyFlagged?: boolean } = {}): Promise<GroundingAuditView[]> {
  let q = db().from("wa_grounding_audits")
    .select("id, conversation_id, question, reply, coverage_band, top_sim, grounded, unsupported_claims, dropped_subquestions, sanitizer_actions, created_at, wa_conversations(name, phone)")
    .order("created_at", { ascending: false }).limit(opts.limit ?? 50);
  if (opts.onlyFlagged !== false) q = q.eq("grounded", false);
  const { data, error } = await q;
  if (error) return [];   // table missing (pre-migration) or transient → empty
  return ((data ?? []) as unknown as Record<string, unknown>[]).map(r => {
    const conv = (r.wa_conversations as Record<string, unknown> | null) ?? null;
    return {
      id: r.id as string, conversationId: r.conversation_id as string,
      question: (r.question as string) ?? "", reply: (r.reply as string) ?? "",
      coverageBand: (r.coverage_band as string) ?? null, topSim: (r.top_sim as number) ?? null,
      grounded: !!r.grounded, unsupportedClaims: r.unsupported_claims, droppedSubquestions: r.dropped_subquestions,
      sanitizerActions: r.sanitizer_actions, createdAt: r.created_at as string,
      contactName: (conv?.name as string) ?? null, phone: (conv?.phone as string) ?? null,
    };
  });
}

// Aggregate grounding health for the admin header — deferral + flag rates over a window.
export async function groundingStats(sinceDays = 7): Promise<{ deferred: number; flagged: number; audited: number }> {
  const since = new Date(Date.now() - sinceDays * 86400_000).toISOString();
  const [def, flag, aud] = await Promise.all([
    db().from("wa_conv_messages").select("id", { count: "exact", head: true }).eq("grounding_deferred", true).gte("created_at", since).then(r => r.count ?? 0, () => 0),
    db().from("wa_grounding_audits").select("id", { count: "exact", head: true }).eq("grounded", false).gte("created_at", since).then(r => r.count ?? 0, () => 0),
    db().from("wa_grounding_audits").select("id", { count: "exact", head: true }).gte("created_at", since).then(r => r.count ?? 0, () => 0),
  ]);
  return { deferred: def, flagged: flag, audited: aud };
}

// Database rows only. Screens that show a full history use
// historyWithArchive (messagearchive.ts, server only), which tops this up.
export async function getConvHistory(conversationId: string, limit = 20): Promise<ConvMessage[]> {
  const fetchRows = async (cols: string) => {
    const { data, error } = await db().from("wa_conv_messages")
      .select(cols)
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false }).limit(limit);
    return { data: (data ?? []) as unknown as Record<string, unknown>[], error };
  };
  let { data, error } = await fetchRows("id, role, body, source, created_at, media_url, media_type, media_removed_at, channel_id, meta_message_id");
  // Pre-migration safety: drop the newest optional columns (removed-file 0125,
  // then channel 0057), then fall back to the columns that always exist (0038).
  if (error && (error as { code?: string }).code === "42703") ({ data, error } = await fetchRows("id, role, body, source, created_at, media_url, media_type, channel_id, meta_message_id"));
  if (error && (error as { code?: string }).code === "42703") ({ data, error } = await fetchRows("id, role, body, source, created_at, media_url, media_type, meta_message_id"));
  if (error && (error as { code?: string }).code === "42703") ({ data } = await fetchRows("id, role, body, source, created_at, meta_message_id"));
  const rows = data.reverse();
  return rows.map(r => convMessageOf(r));
}

/** A message row (database or archive file) as the app's ConvMessage. */
export function convMessageOf(r: Record<string, unknown>): ConvMessage {
  return ({
    id: r.id as string, role: r.role as "user" | "assistant", body: r.body as string,
    source: (r.source as ConvMessage["source"]) ?? "bot", createdAt: r.created_at as string,
    channelId: (r.channel_id as string | null) ?? null,
    mediaUrl: (r.media_url as string | null) ?? null, mediaType: (r.media_type as string | null) ?? null,
    mediaRemovedAt: (r.media_removed_at as string | null) ?? null,
    metaMessageId: (r.meta_message_id as string | null) ?? null,
  });
}

// Messages newer than a timestamp (oldest-first) — drives the web-chat widget's
// poll so it can fetch only agent/AI replies it hasn't seen yet. `since` null →
// the whole thread.
export async function getConvMessagesSince(conversationId: string, since: string | null): Promise<ConvMessage[]> {
  const fetchRows = async (cols: string) => {
    let q = db().from("wa_conv_messages").select(cols).eq("conversation_id", conversationId);
    if (since) q = q.gt("created_at", since);
    const { data, error } = await q.order("created_at", { ascending: true }).limit(50);
    return { data: (data ?? []) as unknown as Record<string, unknown>[], error };
  };
  const first = await fetchRows("id, role, body, source, created_at, media_url, media_type");
  let data = first.data;
  const error = first.error;
  if (error && (error as { code?: string }).code === "42703") ({ data } = await fetchRows("id, role, body, source, created_at"));
  return data.map(r => ({
    id: r.id as string, role: r.role as "user" | "assistant", body: r.body as string,
    source: (r.source as ConvMessage["source"]) ?? "bot", createdAt: r.created_at as string,
    mediaUrl: (r.media_url as string | null) ?? null, mediaType: (r.media_type as string | null) ?? null,
  }));
}

// Already-logged check (idempotency before doing LLM work on a retried webhook).
export async function messageLogged(metaId: string): Promise<boolean> {
  const { count } = await db().from("wa_conv_messages").select("*", { count: "exact", head: true }).eq("meta_message_id", metaId);
  return (count ?? 0) > 0;
}

// True when this meta message id was sent by US via the campaign path — those
// live in wa_send_log, not wa_conv_messages. Used by the coexistence echo
// handler as defense-in-depth: our own sends must never be re-logged as agent
// messages (which would also pause the bot).
export async function sendLogged(metaId: string): Promise<boolean> {
  const { count } = await db().from("wa_send_log").select("*", { count: "exact", head: true }).eq("meta_message_id", metaId);
  return (count ?? 0) > 0;
}

// Atomically claim a webhook event by a unique key. Returns true only for the
// FIRST caller to see this key; concurrent/duplicate deliveries get false and
// must skip all side effects (AI reply, sends, orders, enrollment). Degrades to
// true (process) if the dedup table is missing, so an unapplied migration never
// drops live messages.
//
// strict: an error that is not "already claimed" THROWS instead of letting the
// event through undeduplicated (audit WABA-009). For callers that can turn a
// throw into a redelivery (the WhatsApp webhook answers 500 and Meta retries).
export async function claimWebhookEvent(key: string, opts: { strict?: boolean } = {}): Promise<boolean> {
  const { error } = await serviceDb().from("wa_webhook_dedup").insert({ key });
  if (!error) return true;
  if (error.code === "23505") return false;   // already claimed (unique violation)
  if (opts.strict) throw new Error(`webhook dedup unavailable: ${error.message}`);
  return true;                                 // table missing / other → don't drop
}

// Gives a claim back, so a redelivery of the same event is handled. For an
// event whose handling failed before anything was saved (audit WABA-008).
export async function releaseWebhookEvent(key: string): Promise<void> {
  await serviceDb().from("wa_webhook_dedup").delete().eq("key", key);
}

// Housekeeping: the dedup + login-throttle tables only need rows for their short
// windows (Meta retries within ~hours; the login window is 15 min). Prune from
// the cron so they don't grow unbounded. Best-effort; returns rows removed.
export async function pruneEphemeral(): Promise<{ dedup: number; loginAttempts: number }> {
  const out = { dedup: 0, loginAttempts: 0 };
  try {
    const cutoff = new Date(Date.now() - 48 * 3600_000).toISOString();
    const { data } = await serviceDb().from("wa_webhook_dedup").delete().lt("created_at", cutoff).select("key");
    out.dedup = data?.length ?? 0;
  } catch { /* table missing */ }
  try {
    const cutoff = new Date(Date.now() - 24 * 3600_000).toISOString();
    const { data } = await serviceDb().from("wa_login_attempts").delete().lt("created_at", cutoff).select("id");
    out.loginAttempts = data?.length ?? 0;
  } catch { /* table missing */ }
  return out;
}

export async function setConversationStatus(id: string, status: ConvStatus): Promise<void> {
  // Stamp when the chat entered escalation (and clear it on the way out) so the
  // monthly sweep can tell a fresh handoff from a forgotten one (0068).
  const patch: Record<string, unknown> = { status, escalated_at: status === "escalated" ? new Date().toISOString() : null };
  const { error } = await db().from("wa_conversations").update(patch).eq("id", id);
  // Pre-migration safety: never let a missing column block an agent from
  // changing a chat's status.
  if (error && (error.code === "42703" || error.code === "PGRST204")) {
    await db().from("wa_conversations").update({ status }).eq("id", id);
  }
}

// Bulk-reset conversations that have sat escalated past `olderThanDays` back to
// active, turning the bot on again so they don't leave the escalated queue only
// to sit silent (nobody watching, AI muted). Returns what it changed so the
// caller can report and audit it.
//
// Rows with a NULL escalated_at are deliberately skipped: age is unknown, and
// resetting a chat we can't date is worse than leaving it queued. Migration 0068
// backfills existing rows so this only affects pre-migration stragglers.
export async function resetStaleEscalations(olderThanDays: number, limit = 500): Promise<{ id: string; phone: string; name: string }[]> {
  const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60_000).toISOString();
  // ownRows: see getDueScheduledCampaigns.
  const { data: due, error: findErr } = await ownRows(db().from("wa_conversations")
    .select("id, phone, name"))
    .eq("status", "escalated")
    .lt("escalated_at", cutoff)
    .limit(limit);
  if (findErr || !due?.length) return [];
  const ids = (due as Record<string, unknown>[]).map(r => r.id as string);
  const { error: updErr } = await db().from("wa_conversations")
    .update({ status: "active", bot_enabled: true, escalated_at: null })
    .in("id", ids);
  if (updErr) throw updErr;
  return (due as Record<string, unknown>[]).map(r => ({
    id: r.id as string, phone: (r.phone as string) ?? "", name: (r.name as string) ?? "",
  }));
}

export async function setBotEnabled(id: string, enabled: boolean): Promise<void> {
  await db().from("wa_conversations").update({ bot_enabled: enabled }).eq("id", id);
  // When it went off (botresume.ts counts the quiet from here), and a person
  // turning it on clears the "came back by itself" mark. A separate, best-effort
  // write: before migration 0119 these columns don't exist, and that must never
  // stop a person taking over a chat.
  await db().from("wa_conversations")
    .update(enabled ? { bot_resumed_at: null } : { bot_off_at: new Date().toISOString() })
    .eq("id", id).then(() => {}, () => {});
}

export async function touchInbound(id: string, lastMessage: string): Promise<void> {
  await db().from("wa_conversations").update({
    last_inbound_at: new Date().toISOString(), last_message: lastMessage.slice(0, 280), needs_reply: true,
  }).eq("id", id);
  // The customer is back — clear the AI-follow-up counter so a future quiet stretch
  // is eligible for a fresh nudge. Isolated + best-effort so a pre-migration DB
  // (columns absent) can NEVER break the critical inbound path.
  await db().from("wa_conversations").update({ followup_count: 0, last_followup_at: null }).eq("id", id).then(() => {}, () => {});
}

export async function touchOutbound(id: string, lastMessage: string): Promise<void> {
  await db().from("wa_conversations").update({
    last_outbound_at: new Date().toISOString(), last_message: lastMessage.slice(0, 280), needs_reply: false,
  }).eq("id", id);
}

// Atomically claim a conversation for replying: flips needs_reply true→false and
// returns true only to the caller that won. Prevents the worker + cron sweep from
// both replying to the same inbound message.
export async function claimReply(id: string): Promise<boolean> {
  const { data } = await db().from("wa_conversations")
    .update({ needs_reply: false }).eq("id", id).eq("needs_reply", true).select("id");
  return (data?.length ?? 0) > 0;
}

// Re-flag a conversation for reply (e.g. when a claimed reply attempt failed).
export async function reflagReply(id: string): Promise<void> {
  await db().from("wa_conversations").update({ needs_reply: true }).eq("id", id);
}

// True when a newer inbound (customer) message than `afterISO` already exists for
// this conversation. Lets the webhook coalesce a rapid burst — "Hi" then "I want
// to know about courses" a second later — into a single bot turn driven by the
// last message, instead of racing one reply per message. The newest inbound has
// nothing newer, so exactly one turn ever proceeds.
export async function hasNewerInbound(conversationId: string, afterISO: string): Promise<boolean> {
  const { data } = await db().from("wa_conv_messages")
    .select("id").eq("conversation_id", conversationId).eq("source", "inbound")
    .gt("created_at", afterISO).limit(1);
  return (data?.length ?? 0) > 0;
}

// Conversations with an unanswered inbound (cron fallback for dropped reply jobs).
export async function conversationsNeedingReply(limit = 20): Promise<Conversation[]> {
  const { data } = await db().from("wa_conversations").select("*")
    .eq("needs_reply", true).eq("status", "active").eq("bot_enabled", true)
    .order("last_inbound_at", { ascending: true }).limit(limit);
  return (data ?? []).map(r => mapConversation(r as Record<string, unknown>));
}

// Comprehensive cron safety net: conversations whose latest message is an
// unanswered customer inbound — REGARDLESS of the needs_reply flag. This catches
// the case where a live reply was claimed (needs_reply cleared) but then died
// mid-flight (e.g. the serverless function timed out during a slow transcription
// + reply), so nothing was ever sent and conversationsNeedingReply can't see it.
// Quiet for ≥ minAgeMs so we never race a reply that's still being generated live.
export interface WaitingChat {
  id: string; name: string; phone: string; platform: ConvPlatform;
  preview: string; lastInboundAt: string;
  /** Why it needs a person: handed over, a person took it, the AI is off, or nobody answered. */
  reason: "escalated" | "bot_off" | "ai_off" | "unanswered";
}

/** How long the AI gets before an unanswered chat is a person's to pick up. */
export const UNANSWERED_AFTER_MS = 120_000;

/**
 * Chats waiting for a PERSON — what agent alerts announce. Not every new
 * message: the AI answers most within seconds, and alerting on those is noise.
 * Waiting means: still needs a reply, from the last 24 hours, and either
 * handed to the team, taken over by a person, the AI is off, or nobody has
 * answered for UNANSWERED_AFTER_MS. `channelIds` is the team scope
 * (visibleChannelIds): null sees every number, [] sees none.
 */
export async function waitingForTeam(opts: { channelIds: string[] | null; aiOn: boolean; limit?: number; now?: number }): Promise<{ count: number; chats: WaitingChat[] }> {
  if (opts.channelIds && opts.channelIds.length === 0) return { count: 0, chats: [] };
  const now = opts.now ?? Date.now();
  const since = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  const stale = new Date(now - UNANSWERED_AFTER_MS).toISOString();
  const build = (cols: string, countOnly: boolean) => {
    let q = db().from("wa_conversations").select(cols, countOnly ? { count: "exact", head: true } : undefined)
      .eq("needs_reply", true).in("status", ["active", "escalated"]).gte("last_inbound_at", since);
    if (opts.channelIds) q = q.in("channel_id", opts.channelIds);
    // With the AI off every chat needs a person; otherwise only these.
    if (opts.aiOn) q = q.or(`status.eq.escalated,bot_enabled.eq.false,last_inbound_at.lte."${stale}"`);
    return q;
  };
  const [counted, listed] = await Promise.all([
    build("id", true),
    build("id,name,phone,platform,last_message,last_inbound_at,status,bot_enabled", false)
      .order("last_inbound_at", { ascending: false }).limit(opts.limit ?? 20),
  ]);
  const chats = ((listed.data ?? []) as unknown as Record<string, unknown>[]).map(r => ({
    id: r.id as string, name: (r.name as string) ?? "", phone: r.phone as string,
    platform: ((r.platform as ConvPlatform) ?? "whatsapp"),
    preview: ((r.last_message as string) ?? "").slice(0, 140), lastInboundAt: r.last_inbound_at as string,
    reason: (r.status === "escalated" ? "escalated" : r.bot_enabled === false ? "bot_off" : !opts.aiOn ? "ai_off" : "unanswered") as WaitingChat["reason"],
  }));
  return { count: counted.count ?? chats.length, chats };
}

export async function conversationsAwaitingReply(
  limit = 20, minAgeMs = 120_000,
  // `platforms`: only these channels. `newestFirst`: the most recent first, so
  // chats the caller will keep skipping (and which therefore stay "awaiting")
  // sink instead of taking every slot ahead of ones it can answer.
  // `excludeComments`: leave out comment threads, which are answered in public.
  opts: { platforms?: ConvPlatform[]; newestFirst?: boolean; excludeComments?: boolean } = {},
): Promise<Conversation[]> {
  const now = Date.now();
  const windowStart = new Date(now - 24 * 60 * 60 * 1000).toISOString();   // still in the 24h window
  const cutoff = new Date(now - minAgeMs).toISOString();                   // settled for ≥ minAgeMs
  // ownRows: see getDueScheduledCampaigns — the company pass answers its own chats only.
  let q = ownRows(db().from("wa_conversations").select("*"))
    // active + escalated both qualify — an escalated chat keeps the bot helping
    // until a human takes over (which flips bot_enabled off, excluding it here).
    .in("status", ["active", "escalated"]).eq("bot_enabled", true)
    .gte("last_inbound_at", windowStart)
    .lte("last_inbound_at", cutoff);
  if (opts.platforms?.length) q = q.in("platform", opts.platforms);
  if (opts.excludeComments) q = q.or("is_comment.is.null,is_comment.eq.false");
  const { data } = await q.order("last_inbound_at", { ascending: !opts.newestFirst }).limit(200);
  const rows = (data ?? []).map(r => mapConversation(r as Record<string, unknown>));
  // Unanswered = no outbound yet, or the customer messaged after our last reply.
  // (ISO timestamps compare correctly as strings.)
  return rows
    .filter(c => !c.lastOutboundAt || (c.lastInboundAt ?? "") > c.lastOutboundAt)
    // Already left to the team by the AI audience rules for this very message
    // (aiaudienceplan.ts): not the AI's to answer, so it must not take a slot.
    .filter(c => !audienceDecided(c))
    .slice(0, limit);
}

/** Record that the AI replied in this chat (any channel). Never throws (0138 may not be applied yet). */
export async function noteAiReply(conversationId: string): Promise<void> {
  await db().from("wa_conversations").update({ last_ai_reply_at: new Date().toISOString() }).eq("id", conversationId).then(() => {}, () => {});
}

/** Record that the AI audience rules left this chat to the team. Never throws (0138 may not be applied yet). */
export async function markAudienceSkip(conversationId: string): Promise<void> {
  await db().from("wa_conversations").update({ ai_audience_skip_at: new Date().toISOString() }).eq("id", conversationId).then(() => {}, () => {});
}

// ── Knowledge base (RAG) ──────────────────────────────────────────────────────
export type KbStatus = "processing" | "ready" | "failed";
export type KbSourceType = "pdf" | "docx" | "text" | "url";

export interface KbDocument {
  id: string;
  title: string;
  sourceType: KbSourceType;
  sourceRef: string | null;
  status: KbStatus;
  error: string | null;
  chunkCount: number;
  createdAt: string;
  contentHash: string | null;
  lastSyncedAt: string | null;
  tag: string | null;
  /** The business the document belongs to — whose answer cache a change to it invalidates. */
  tenantId: string | null;
}

// ── Whose knowledge ──────────────────────────────────────────────────────────
//
// Every knowledge-base read and edit names the business it is for. The company
// runs on the unconfined service client (tenantcontext.ts runAsCompany), and
// with enforcement off everybody does — so the company's KB screen listed,
// retagged, reprocessed and DELETED other businesses' documents by id, and a
// new document was filed by the column default (the company, with enforcement
// off) whoever uploaded it.
//
// The business is ai-tenant.ts aiTenantId() — the SAME answer the AI path
// searches with, so the screen shows exactly the knowledge the bot answers
// from. Null (enforcement on and no business at all) reads nothing and
// writes nothing.
function kbOwner(): string | null {
  return aiTenantId();
}

function kbOwnerOrThrow(): string {
  const t = kbOwner();
  if (!t) throw new Error("No business for this request — the knowledge base cannot be changed.");
  return t;
}

function mapDocument(r: Record<string, unknown>): KbDocument {
  return {
    id: r.id as string,
    title: r.title as string,
    sourceType: r.source_type as KbSourceType,
    sourceRef: (r.source_ref as string | null) ?? null,
    status: r.status as KbStatus,
    error: (r.error as string | null) ?? null,
    chunkCount: (r.chunk_count as number) ?? 0,
    createdAt: r.created_at as string,
    contentHash: (r.content_hash as string | null) ?? null,
    lastSyncedAt: (r.last_synced_at as string | null) ?? null,
    tag: (r.tag as string | null) ?? null,
    tenantId: (r.tenant_id as string | null) ?? null,
  };
}

export async function createDocument(p: { title: string; sourceType: KbSourceType; sourceRef?: string | null; tag?: string | null }): Promise<KbDocument> {
  // Filed under the business explicitly, not by the column default.
  const row: Record<string, unknown> = { title: p.title, source_type: p.sourceType, source_ref: p.sourceRef ?? null, status: "processing", tenant_id: kbOwnerOrThrow() };
  if (p.tag?.trim()) row.tag = p.tag.trim();   // optional; column added in 0034
  const { data, error } = await db().from("kb_documents").insert(row).select().single();
  if (error) throw error;
  return mapDocument(data as Record<string, unknown>);
}

export async function setDocStatus(id: string, status: KbStatus, extra: { chunkCount?: number; error?: string | null } = {}): Promise<void> {
  const row: Record<string, unknown> = { status };
  if (extra.chunkCount !== undefined) row.chunk_count = extra.chunkCount;
  if (extra.error !== undefined) row.error = extra.error;
  // ownRows, not kbOwner(): this is a pipeline step on a document already
  // resolved by an owner-filtered read (or by the cron's own sweep, which with
  // enforcement off is one unscoped pass over every business's URL documents).
  // In any context it is kept to that business.
  await ownRows(db().from("kb_documents").update(row).eq("id", id));
}

export async function listDocuments(): Promise<KbDocument[]> {
  const owner = kbOwner();
  if (!owner) return [];
  const { data } = await db().from("kb_documents").select("*").eq("tenant_id", owner).order("created_at", { ascending: false }).limit(200);
  return (data ?? []).map(r => mapDocument(r as Record<string, unknown>));
}

// Single document by id (used by ingest to read its title for the chunk header).
export async function getDocument(id: string): Promise<KbDocument | null> {
  const owner = kbOwner();
  if (!owner) return null;
  const { data } = await db().from("kb_documents").select("*").eq("id", id).eq("tenant_id", owner).maybeSingle();
  return data ? mapDocument(data as Record<string, unknown>) : null;
}

// A document's chunk bodies in order (used to reconstruct text for re-processing).
/**
 * Every chunk of a document, in order.
 *
 * Paged, because a truncated answer here is not a short read but DATA LOSS.
 * PostgREST caps each response at 1,000 rows and says nothing about it, and
 * knowledge-base-export-website.md holds 1,171 — so a plain select handed back
 * a prefix that looked complete. reingestDocument rebuilds a document's text
 * from this and then calls replaceChunks, which deletes every chunk before
 * inserting; pressing "Reprocess" on that document would have destroyed 171 of
 * them permanently, the original upload being long gone.
 */
export async function getChunks(documentId: string): Promise<string[]> {
  const rows = await pageAll<{ content: string }>(
    () => ownRows(db().from("kb_chunks").select("content").eq("document_id", documentId)).order("chunk_index", { ascending: true }),
    { cap: 50_000, label: "kb_chunks" },
  );
  return rows.map(r => r.content);
}

export async function deleteDocument(id: string): Promise<void> {
  await db().from("kb_documents").delete().eq("id", id).eq("tenant_id", kbOwnerOrThrow());   // chunks cascade
}

// Set/clear a document's topic tag (used as a flow's primary knowledge).
export async function setDocTag(id: string, tag: string | null): Promise<void> {
  const { error } = await db().from("kb_documents").update({ tag }).eq("id", id).eq("tenant_id", kbOwnerOrThrow());
  if (error) throw error;
}

// Record a document's content hash + sync time after a (re-)crawl. Best-effort:
// if the 0032 columns aren't migrated yet the update simply errors out unused.
export async function setDocSync(id: string, contentHash: string): Promise<void> {
  // ownRows: a pipeline step, like setDocStatus.
  await ownRows(db().from("kb_documents").update({ content_hash: contentHash, last_synced_at: new Date().toISOString() }).eq("id", id));
}

// URL documents due for a re-crawl: never synced, or last synced before the cutoff.
// Returns [] if the auto-sync columns aren't migrated yet (feature simply dormant).
export async function listSyncableUrlDocs(olderThanMs: number, max: number): Promise<KbDocument[]> {
  const cutoff = new Date(Date.now() - olderThanMs).toISOString();
  // ownRows: see getDueScheduledCampaigns.
  const { data, error } = await ownRows(db().from("kb_documents")
    .select("*")).eq("source_type", "url")
    .or(`last_synced_at.is.null,last_synced_at.lt.${cutoff}`)
    .order("created_at", { ascending: true }).limit(max);
  if (error) return [];
  return (data ?? []).map(r => mapDocument(r as Record<string, unknown>));
}

// Replace a document's chunks (delete-then-insert) so re-ingest doesn't duplicate.
export async function replaceChunks(documentId: string, chunks: { content: string; embedding: number[] }[]): Promise<number> {
  // Chunks carry their DOCUMENT's business, read from the document row, rather
  // than the column default — retrieval (0117) requires the two to agree.
  // ownRows: in any context, only that business's document can be rewritten.
  const { data: doc, error: docErr } = await ownRows(db().from("kb_documents").select("tenant_id").eq("id", documentId)).maybeSingle();
  if (docErr) throw docErr;
  if (!doc) throw new Error("Document not found");
  const tenantId = (doc as { tenant_id: string | null }).tenant_id;
  await db().from("kb_chunks").delete().eq("document_id", documentId);
  if (chunks.length === 0) return 0;
  const rows = chunks.map((c, i) => ({ document_id: documentId, chunk_index: i, content: c.content, embedding: c.embedding, ...(tenantId ? { tenant_id: tenantId } : {}) }));
  // Insert in batches to stay under request-size limits.
  for (let i = 0; i < rows.length; i += 100) {
    const { error } = await db().from("kb_chunks").insert(rows.slice(i, i + 100));
    if (error) throw error;
  }
  return rows.length;
}

// ── Knowledge-base search, filtered by business (0117) ────────────────────────
//
// Every search names the business it is for, and filters by it INSIDE the
// query. RLS alone is not enough: the company runs on the unconfined service
// client, so the old tenant-less functions searched every business's
// knowledge base for the company bot (2026-11 AI security audit). A null
// tenant returns nothing — fail closed.
//
// Until 0117 is applied the new functions do not exist. Rather than serving
// nothing, the old function is asked for a larger pool and every hit is then
// checked against its document's (or concept's) owner and status, dropping
// anything not this business's and not 'ready'/'active'. Recall can suffer in
// that mode (another business's chunks may fill the pool); isolation cannot.

type ChunkHit = { content: string; documentId: string; conceptId?: string | null };
type VecHit = ChunkHit & { similarity: number };
type TextHit = ChunkHit & { rank: number };

/** PostgREST / Postgres "no such function" — the migration is not applied yet. */
export function isMissingFunction(e: { code?: string; message?: string } | null | undefined): boolean {
  if (!e) return false;
  return e.code === "PGRST202" || e.code === "42883" || /could not find the function/i.test(e.message ?? "");
}

const LEGACY_POOL = 4;   // over-fetch factor for the post-filtered fallback

async function keepOwned<T extends ChunkHit>(tenantId: string, hits: T[], by: "documents" | "concepts"): Promise<T[]> {
  const ids = [...new Set(hits.map(h => (by === "documents" ? h.documentId : h.conceptId) ?? "").filter(Boolean))];
  if (!ids.length) return [];
  const q = by === "documents"
    ? db().from("kb_documents").select("id").in("id", ids).eq("tenant_id", tenantId).eq("status", "ready")
    : db().from("kb_concepts").select("id").in("id", ids).eq("tenant_id", tenantId).eq("status", "active");
  const { data, error } = await q;
  if (error) throw error;   // cannot prove ownership → serve nothing
  const owned = new Set((data ?? []).map((r: { id: string }) => r.id));
  return hits.filter(h => owned.has(((by === "documents" ? h.documentId : h.conceptId) ?? "") as string));
}

async function scopedSearch<T extends ChunkHit>(o: {
  tenantId: string | null | undefined;
  k: number;
  rpc: string; args: Record<string, unknown>;
  legacyRpc: string; legacyArgs: (pool: number) => Record<string, unknown>;
  owner: "documents" | "concepts";
  map: (r: Record<string, unknown>) => T;
  onError: "throw" | "empty";
}): Promise<T[]> {
  if (!o.tenantId) return [];
  const fail = (e: unknown): T[] => { if (o.onError === "throw") throw e; return []; };
  const { data, error } = await db().rpc(o.rpc, { p_tenant: o.tenantId, ...o.args, match_count: o.k });
  if (!error) return ((data ?? []) as Record<string, unknown>[]).map(o.map);
  if (!isMissingFunction(error)) return fail(error);
  const legacy = await db().rpc(o.legacyRpc, o.legacyArgs(o.k * LEGACY_POOL));
  if (legacy.error) return fail(legacy.error);
  try {
    return (await keepOwned(o.tenantId, ((legacy.data ?? []) as Record<string, unknown>[]).map(o.map), o.owner)).slice(0, o.k);
  } catch (e) { return fail(e); }
}

const vecRow = (r: Record<string, unknown>): VecHit => ({ content: r.content as string, documentId: (r.document_id as string) ?? "", conceptId: (r.concept_id as string | null) ?? null, similarity: r.similarity as number });
const textRow = (r: Record<string, unknown>): TextHit => ({ content: r.content as string, documentId: (r.document_id as string) ?? "", conceptId: (r.concept_id as string | null) ?? null, rank: r.rank as number });

export async function matchChunks(queryEmbedding: number[], k: number, tenantId: string | null | undefined): Promise<VecHit[]> {
  return scopedSearch({ tenantId, k, rpc: "kb_match_chunks", args: { query_embedding: queryEmbedding, doc_tag: null },
    legacyRpc: "match_kb_chunks", legacyArgs: n => ({ query_embedding: queryEmbedding, match_count: n }),
    owner: "documents", map: vecRow, onError: "throw" });
}

// Vector search restricted to documents with a given tag (a flow's primary topic).
export async function matchChunksByTag(queryEmbedding: number[], k: number, tag: string, tenantId: string | null | undefined): Promise<VecHit[]> {
  return scopedSearch({ tenantId, k, rpc: "kb_match_chunks", args: { query_embedding: queryEmbedding, doc_tag: tag },
    legacyRpc: "match_kb_chunks_by_tag", legacyArgs: n => ({ query_embedding: queryEmbedding, match_count: n, doc_tag: tag }),
    owner: "documents", map: vecRow, onError: "empty" });
}

// Keyword (full-text) search. [] on error — retrieval degrades to vector-only.
export async function matchChunksText(queryText: string, k: number, tenantId: string | null | undefined): Promise<TextHit[]> {
  return scopedSearch({ tenantId, k, rpc: "kb_match_chunks_text", args: { query_text: queryText, doc_tag: null },
    legacyRpc: "match_kb_chunks_text", legacyArgs: n => ({ query_text: queryText, match_count: n }),
    owner: "documents", map: textRow, onError: "empty" });
}

export async function matchChunksTextByTag(queryText: string, k: number, tag: string, tenantId: string | null | undefined): Promise<TextHit[]> {
  return scopedSearch({ tenantId, k, rpc: "kb_match_chunks_text", args: { query_text: queryText, doc_tag: tag },
    legacyRpc: "match_kb_chunks_text_by_tag", legacyArgs: n => ({ query_text: queryText, match_count: n, doc_tag: tag }),
    owner: "documents", map: textRow, onError: "empty" });
}

// OKF library search (0106 concepts). [] on error, as before.
export async function matchConceptChunks(queryEmbedding: number[], k: number, tag: string | null | undefined, tenantId: string | null | undefined): Promise<VecHit[]> {
  return scopedSearch({ tenantId, k, rpc: "kb_match_concept_chunks", args: { query_embedding: queryEmbedding, concept_tag: tag ?? null },
    legacyRpc: "match_kb_concept_chunks", legacyArgs: n => ({ query_embedding: queryEmbedding, match_count: n, concept_tag: tag ?? null }),
    owner: "concepts", map: vecRow, onError: "empty" });
}

export async function matchConceptChunksText(queryText: string, k: number, tag: string | null | undefined, tenantId: string | null | undefined): Promise<TextHit[]> {
  return scopedSearch({ tenantId, k, rpc: "kb_match_concept_chunks_text", args: { query_text: queryText, concept_tag: tag ?? null },
    legacyRpc: "match_kb_concept_chunks_text", legacyArgs: n => ({ query_text: queryText, match_count: n, concept_tag: tag ?? null }),
    owner: "concepts", map: textRow, onError: "empty" });
}

// ── Analytics ─────────────────────────────────────────────────────────────────
export interface Analytics {
  /** Which window these figures cover — the UI labels itself from this. */
  range: { key: RangeKey; label: string; short: string; granularity: Granularity };
  contacts: { active: number; optedOut: number; newInRange: number };
  campaigns: { total: number; automations: number };
  conversations: { total: number; active: number; escalated: number; needsReply: number; botOn: number; whatsapp: number; instagram: number; webchat: number; messenger: number };
  kb: { documents: number; ready: number };
  messaging: { sentToday: number; totals: { sent: number; delivered: number; read: number; failed: number }; repliedInRange: number; aiRepliesInRange: number };
  automation: { flows: number; flowsActive: number; sequences: number; sequencesActive: number; activeEnrollments: number };
  recentCampaigns: { name: string; sent: number; total: number; status: string }[];
  /** One entry per bucket. Buckets are days, weeks or months — see range.granularity. */
  daily: { date: string; sent: number; delivered: number; read: number; failed: number }[];
}

// countWhere for a table whose rows are per business and whose count must not
// include another business's — the Do Not Contact list (ownRows; see addOptout).
async function countOwn(table: string): Promise<number> {
  const { count } = await ownRows(db().from(table).select("*", { count: "exact", head: true }));
  return count ?? 0;
}

async function countWhere(table: string, filters: Record<string, unknown> = {}): Promise<number> {
  let q = db().from(table).select("*", { count: "exact", head: true });
  for (const [col, val] of Object.entries(filters)) q = q.eq(col, val);
  const { count } = await q;
  return count ?? 0;
}

// Broadcasts the dashboard counts: deleted ones (0114) are gone from History, so
// they leave this number too. Every series run counts — each was a real send.
async function countLiveBroadcasts(): Promise<number> {
  let q = db().from("wa_campaigns").select("*", { count: "exact", head: true }).eq("auto_send_enabled", false);
  if (await hasCampaignColumn("deleted_at")) q = q.is("deleted_at", null);
  const { count } = await q;
  return count ?? 0;
}

export async function getAnalytics(rangeKey: RangeKey = DEFAULT_RANGE): Promise<Analytics> {
  const now = new Date();
  // null for "all time" — every gte() below becomes unbounded rather than being
  // silently clamped to some very old date, which would still be a lie.
  const since = rangeStart(rangeKey, now);
  const sinceIso = since?.toISOString();
  const todayStart = startOfDayIn(new Date());   // the business's day, not the UTC server's

  const [active, optedOut, campaignsTotal, automations, convTotal, convActive, convEscalated, convNeedsReply, kbTotal, kbReady] = await Promise.all([
    countWhere("contacts", { status: "active" }),
    countOwn("wa_optouts"),
    countLiveBroadcasts(),
    countWhere("wa_campaigns", { auto_send_enabled: true }),
    countWhere("wa_conversations"),
    countWhere("wa_conversations", { status: "active" }),
    countWhere("wa_conversations", { status: "escalated" }),
    countWhere("wa_conversations", { needs_reply: true }),
    countWhere("kb_documents"),
    countWhere("kb_documents", { status: "ready" }),
  ]);

  // Send-log rows for the window, aggregated in JS (internal-tool scale).
  //
  // pageAll, NOT a plain .limit(): PostgREST caps every response at 1,000 rows
  // and asking for 20,000 does not raise that ceiling. That silently truncated
  // the whole range filter. With 3,327 log rows whose newest 1,000 all sit
  // inside the last 18 days, "30 days", "90 days" and "all time" each received
  // the SAME newest 1,000 rows — identical totals, an identical chart, and an
  // "all time" span computed from the 1,000th row rather than the oldest, so
  // 77 days of history rendered as 18 days of daily bars. Only 7d and 14d,
  // which match fewer than 1,000 rows, responded to the picker at all.
  // 50 pages. Deliberately not higher: paging is sequential, so a cap of 200k
  // would spend ~16s in round-trips and hit the platform timeout BEFORE the
  // warning below could ever log. This cap is reachable, so the cliff is visible.
  const ANALYTICS_CAP = 50_000;
  const logRows = await pageAll<{ status: string; sent_at: string | null }>(
    () => {
      let q = db().from("wa_send_log").select("status, sent_at");
      if (sinceIso) q = q.gte("sent_at", sinceIso);
      // sent_at alone is not a stable sort: a bulk send can write many rows on
      // the same timestamp, and pageAll would then repeat some rows on one page
      // and miss others on the next. id breaks the tie.
      return q.order("sent_at", { ascending: false }).order("id", { ascending: false });
    },
    { cap: ANALYTICS_CAP, label: `analytics:${rangeKey}` },
  );
  // Past this cap the chart under-counts — flag the scale cliff (move the
  // aggregation into a Postgres function when this starts firing). "All time"
  // reaches it first, which is exactly when a silent under-count would be least
  // noticeable, so the warning names the range.
  if (logRows.length >= ANALYTICS_CAP) {
    console.warn(JSON.stringify({ tag: "analytics_truncated", cap: ANALYTICS_CAP, range: rangeKey }));
  }

  // Bucket span. For a bounded range it is the range; for "all time" it starts
  // at the OLDEST row we actually have, so the chart doesn't open with a run of
  // empty buckets stretching back to whenever the account was created.
  // Rows are newest-first, so the oldest is last. Fall back to now when the log
  // is empty, or when the oldest row has no timestamp to start from.
  // Send records older than 180 days are rolled up into daily totals by the
  // housekeeping job (wa_send_daily, 0125). Read them for old dates so charts
  // and "all time" totals do not change when the detail is deleted. A day is
  // an India business day; noon IST puts it in the right bucket.
  const dailyRows = await (async () => {
    try {
      let q = db().from("wa_send_daily").select("day, sent, delivered, read, failed");
      if (sinceIso) q = q.gte("day", sinceIso.slice(0, 10));
      const { data, error } = await q.order("day", { ascending: true }).limit(2000);
      return error ? [] : ((data ?? []) as { day: string; sent: number; delivered: number; read: number; failed: number }[]);
    } catch { return []; }
  })();
  const dayIso = (day: string) => new Date(`${day}T12:00:00+05:30`).toISOString();
  const oldestLog = logRows[logRows.length - 1]?.sent_at ?? now.toISOString();
  const oldestIso = dailyRows.length && dayIso(dailyRows[0].day) < oldestLog ? dayIso(dailyRows[0].day) : oldestLog;
  const from = since ?? new Date(oldestIso);
  const spanDays = Math.max(1, Math.ceil((now.getTime() - from.getTime()) / 86400_000));
  const granularity = granularityFor(spanDays);

  const byDay = new Map<string, { sent: number; delivered: number; read: number; failed: number }>();
  for (const k of bucketKeys(from, now, granularity)) {
    byDay.set(k, { sent: 0, delivered: 0, read: 0, failed: 0 });
  }
  const totals = { sent: 0, delivered: 0, read: 0, failed: 0 };
  let sentToday = 0;
  for (const r of logRows) {
    if (!r.sent_at) continue;                 // never sent — not a data point
    const bucket = byDay.get(bucketKey(r.sent_at, granularity));
    const s = r.status as string;
    // read implies delivered implies sent
    const inc = (k: "sent" | "delivered" | "read" | "failed") => { if (bucket) bucket[k]++; totals[k]++; };
    if (s === "read") { inc("sent"); inc("delivered"); inc("read"); }
    else if (s === "delivered") { inc("sent"); inc("delivered"); }
    else if (s === "sent") inc("sent");
    else if (s === "failed") inc("failed");
    if (s !== "failed" && s !== "skipped" && new Date(r.sent_at) >= todayStart) sentToday++;
  }
  for (const d of dailyRows) {
    const bucket = byDay.get(bucketKey(dayIso(d.day), granularity));
    for (const k of ["sent", "delivered", "read", "failed"] as const) {
      const n = Number(d[k]) || 0;
      if (bucket) bucket[k] += n;
      totals[k] += n;
    }
  }

  // Storyline metrics: engagement, conversation health, automation, growth.
  const countSince = async (table: string, eq: Record<string, unknown> = {}): Promise<number> => {
    let q = db().from(table).select("*", { count: "exact", head: true });
    if (sinceIso) q = q.gte("created_at", sinceIso);
    for (const [k, v] of Object.entries(eq)) q = q.eq(k, v);
    const { count } = await q; return count ?? 0;
  };
  const [botOn, igConv, webConv, fbConv, flows, flowsActive, sequences, sequencesActive, activeEnrollments, replied14d, aiReplies14d, new14d] = await Promise.all([
    countWhere("wa_conversations", { bot_enabled: true }),
    countWhere("wa_conversations", { platform: "instagram" }),
    countWhere("wa_conversations", { platform: "webchat" }),
    countWhere("wa_conversations", { platform: "messenger" }),
    countWhere("wa_flows"),
    countWhere("wa_flows", { active: true }),
    countWhere("wa_sequences"),
    countWhere("wa_sequences", { active: true }),
    countWhere("wa_sequence_enrollments", { status: "active" }),
    countSince("wa_conv_messages", { role: "user" }),
    countSince("wa_conv_messages", { source: "bot" }),
    countSince("contacts"),
  ]);
  let recent = db().from("wa_campaigns")
    .select("name, template_name, sent_count, total_recipients, status")
    .eq("auto_send_enabled", false);
  if (await hasCampaignColumn("deleted_at")) recent = recent.is("deleted_at", null);
  const { data: campRows } = await recent.order("created_at", { ascending: false }).limit(5);
  const recentCampaigns = (campRows ?? []).map(c => ({
    name: (c.name as string) || (c.template_name as string) || "Campaign",
    sent: (c.sent_count as number) ?? 0, total: (c.total_recipients as number) ?? 0, status: c.status as string,
  }));

  return {
    range: { key: rangeKey, label: rangeLabel(rangeKey), short: rangeShort(rangeKey), granularity },
    contacts: { active, optedOut, newInRange: new14d },
    campaigns: { total: campaignsTotal, automations },
    // whatsapp = everything not explicitly another platform (covers legacy rows with a null platform).
    conversations: { total: convTotal, active: convActive, escalated: convEscalated, needsReply: convNeedsReply, botOn, whatsapp: Math.max(0, convTotal - igConv - webConv - fbConv), instagram: igConv, webchat: webConv, messenger: fbConv },
    kb: { documents: kbTotal, ready: kbReady },
    messaging: { sentToday, totals, repliedInRange: replied14d, aiRepliesInRange: aiReplies14d },
    automation: { flows, flowsActive, sequences, sequencesActive, activeEnrollments },
    recentCampaigns,
    daily: [...byDay.entries()].map(([date, v]) => ({ date, ...v })),
  };
}

// ── Quick replies (canned responses) ─────────────────────────────────────────
export interface QuickReply { id: string; shortcut: string; body: string; createdAt: string }

export async function listQuickReplies(): Promise<QuickReply[]> {
  const { data } = await db().from("wa_quick_replies").select("*").order("shortcut");
  return (data ?? []).map(r => ({ id: r.id as string, shortcut: r.shortcut as string, body: r.body as string, createdAt: r.created_at as string }));
}

export async function createQuickReply(shortcut: string, body: string): Promise<void> {
  const { error } = await db().from("wa_quick_replies").upsert({ shortcut: shortcut.trim().toLowerCase(), body: body.trim() }, { onConflict: "tenant_id,shortcut" });
  if (error) throw error;
}

export async function deleteQuickReply(id: string): Promise<void> {
  const { error } = await db().from("wa_quick_replies").delete().eq("id", id);
  if (error) throw error;
}

// ── Settings (welcome message, working hours, away message) ──────────────────
export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  // ownRows: wa_settings is one row per (tenant, key). Unfiltered, the
  // company's unconfined client read another business's value — or none, when
  // two businesses had the key and maybeSingle() refused (tenantfilter.ts).
  const { data } = await ownRows(db().from("wa_settings").select("value")).eq("key", key).maybeSingle();
  return (data?.value as T) ?? fallback;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  const { error } = await db().from("wa_settings").upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: "tenant_id,key" });
  if (error) throw error;
}

// ── Conversation labels / assignment / welcome tracking ──────────────────────
export async function setConvLabels(id: string, labels: string[]): Promise<void> {
  const clean = [...new Set(labels.map(l => l.trim().toLowerCase()).filter(Boolean))].slice(0, 10);
  const { error } = await db().from("wa_conversations").update({ labels: clean }).eq("id", id);
  if (error) throw error;
}

export async function assignConversation(id: string, assignedTo: string | null): Promise<void> {
  const { error } = await db().from("wa_conversations").update({ assigned_to: assignedTo?.trim() || null }).eq("id", id);
  if (error) throw error;
}

// Pin a conversation to a specific AI agent (null → globally active agent).
export async function setConversationAgent(id: string, agentId: string | null): Promise<void> {
  const { error } = await db().from("wa_conversations").update({ agent_id: agentId }).eq("id", id);
  if (error) throw error;
}

// Scope this conversation's AI knowledge to a flow's primary tag (null = global).
// Best-effort: errors (e.g. column missing pre-0034) are ignored, never thrown.
export async function setConversationKbTag(id: string, tag: string | null): Promise<void> {
  await db().from("wa_conversations").update({ primary_kb_tag: tag }).eq("id", id);
}

// Remembers a real phone the lead shared (mainly Instagram, whose id isn't a
// phone) so the chat can be matched to a CRM lead. No-ops if the column is
// missing (migration 0036 not applied).
export async function setConversationLeadPhone(id: string, phone: string): Promise<void> {
  await db().from("wa_conversations").update({ lead_phone: phone }).eq("id", id).then(undefined, () => undefined);
}

// Fill a conversation's display name once we learn who the person is (e.g. the AI
// captured their name on web chat) — but ONLY over an empty name or the generic
// "Website visitor" placeholder, so a real WhatsApp/Instagram profile name is never
// clobbered. Keyed by the conversation's phone slot, which for web/IG/FB is the
// opaque visitor id passed to the reply engine.
export async function setConversationName(phoneKey: string, name: string): Promise<void> {
  const n = (name || "").trim();
  if (!n || !phoneKey) return;
  const { data } = await db().from("wa_conversations").select("id, name").eq("phone", phoneKey).maybeSingle();
  if (!data) return;
  const cur = ((data.name as string) || "").trim();
  if (cur && cur.toLowerCase() !== "website visitor") return;   // never overwrite a real name
  await db().from("wa_conversations").update({ name: n }).eq("id", data.id as string).then(undefined, () => undefined);
}

// A captured phone number lands the lead in Contacts. Web chat / Instagram /
// Messenger conversations are keyed by opaque ids, so until now a visitor who
// shared their number existed only on the conversation (lead_phone) — never as
// a contact. New number → a contact row tagged with the channel, visible in the
// Contacts tab immediately. Known number (a returning lead) → merge instead of
// duplicate: the channel tag is added to their contact, an empty contact name
// is filled from the chat, and the conversation's placeholder name is replaced
// with who we already know they are. Pass rawPhone=null to re-land from the
// stored lead_phone (e.g. the name arrived after the number).
export async function landCapturedLead(phoneKey: string, rawPhone: string | null, channel: string): Promise<void> {
  if (!phoneKey) return;
  try {
    const { data: conv } = await ownRows(db().from("wa_conversations").select("name, lead_phone")).eq("phone", phoneKey).maybeSingle();
    const d = digits((rawPhone ?? (conv?.lead_phone as string | null)) || "");
    if (d.length < 10 || d.length > 15) return;
    const convName = ((conv?.name as string) || "").trim();
    const chatName = convName && convName.toLowerCase() !== "website visitor" ? convName : undefined;
    // Country-code tolerant lookup — a lead typing 83688… must merge into the
    // stored 9183688… contact, not become a duplicate.
    const { data: cand } = await ownRows(db().from("contacts").select("id, phone, name, tags")).like("phone", `%${d.slice(-10)}`);
    const existing = (cand ?? [])
      .map(c => ({ id: c.id as string, phone: digits((c.phone as string) || ""), name: ((c.name as string) || "").trim(), tags: (c.tags as string[]) ?? [] }))
      .filter(c => samePerson(c.phone, d))
      .sort((a, b) => b.phone.length - a.phone.length)[0];
    if (!existing) {
      await upsertContacts([{ phone: d, ...(chatName ? { name: chatName } : {}), tags: [channel] }], channel.replace(/-/g, "_"));
      return;
    }
    const patch: Record<string, unknown> = {};
    if (!existing.tags.includes(channel)) patch.tags = [...existing.tags, channel];
    if (!existing.name && chatName) patch.name = chatName;
    if (Object.keys(patch).length) await db().from("contacts").update(patch).eq("id", existing.id);
    if (existing.name) await setConversationName(phoneKey, existing.name);   // returning lead recognized
  } catch (err) {
    console.error("[contacts] landCapturedLead failed:", err);   // best-effort — never breaks the message flow
  }
}

// Atomically claims the welcome send: only the first caller gets true.
export async function claimWelcome(id: string): Promise<boolean> {
  const { data } = await db().from("wa_conversations").update({ welcomed: true }).eq("id", id).eq("welcomed", false).select("id");
  return (data?.length ?? 0) > 0;
}

// ── Campaign funnel + smart retargeting ──────────────────────────────────────
export interface CampaignFunnel {
  total: number;
  sent: number;        // reached Meta but no delivery receipt yet
  delivered: number;   // delivered, not read
  read: number;
  failed: number;
  skipped: number;
}

export type RetargetSegment = "delivered_not_read" | "sent_not_delivered" | "read" | "failed";
const SEGMENT_STATUS: Record<RetargetSegment, string> = {
  delivered_not_read: "delivered", sent_not_delivered: "sent", read: "read", failed: "failed",
};

// The delivery funnel, counted in PEOPLE.
//
// This counted log ROWS, one COUNT per status. With several rows per person
// that inflates every tile: the 13 Aug campaign showed 1,431 in a workspace of
// 1,223 contacts, and disagreed with its own stored sent_count and recipient
// total. Reducing to one row per person makes the funnel, logCounts and
// total_recipients three views of the same number.
export async function campaignFunnel(campaignIds: CampaignIds, opts: { acrossRuns?: boolean } = {}): Promise<CampaignFunnel> {
  const f: CampaignFunnel = { total: 0, sent: 0, delivered: 0, read: 0, failed: 0, skipped: 0 };
  for (const s of (await bestStatusPerPhone(campaignIds, opts.acrossRuns)).values()) {
    if (s === "sent" || s === "delivered" || s === "read" || s === "failed" || s === "skipped") f[s]++;
  }
  // Callers roll sent/delivered/read up cumulatively, so total must stay the
  // sum of the exclusive buckets — which is now exactly the people reached.
  f.total = f.sent + f.delivered + f.read + f.failed + f.skipped;
  return f;
}

// Dry run for the escalation sweep: how many chats WOULD be reset right now.
// Lets the settings card show the blast radius before anyone enables it.
export async function countStaleEscalations(olderThanDays: number): Promise<number> {
  const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60_000).toISOString();
  const { count, error } = await db().from("wa_conversations")
    .select("id", { count: "exact", head: true })
    .eq("status", "escalated")
    .lt("escalated_at", cutoff);
  if (error) return 0;   // escalated_at missing (0068 not applied)
  return count ?? 0;
}

export interface BatchDeliveryStats {
  campaignId: string;
  attempted: number;   // excludes opt-out skips
  accepted: number;    // Meta took the send (may still fail later)
  delivered: number;
  read: number;
  failed: number;
  skipped: number;
}

// Delivery rollup for MANY campaigns in one query (view 0069). Computing this
// per campaign would be five COUNTs each, i.e. hundreds of queries for one
// screen. Returns an empty map pre-migration so the batch view degrades to
// stored counts instead of erroring.
export async function batchDeliveryStats(campaignIds: string[]): Promise<Map<string, BatchDeliveryStats>> {
  const out = new Map<string, BatchDeliveryStats>();
  if (!campaignIds.length) return out;
  // Ids travel in the URL (.in), and a long-running series has hundreds of
  // runs: ask in chunks so the request stays well under URL length limits.
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < campaignIds.length; i += 150) {
    const { data, error } = await db().from("wa_campaign_delivery_stats")
      .select("campaign_id, attempted, accepted, delivered, read, failed, skipped")
      .in("campaign_id", campaignIds.slice(i, i + 150));
    if (error) return out;   // view missing (0069 not applied) → caller falls back
    rows.push(...((data ?? []) as Record<string, unknown>[]));
  }
  for (const r of rows) {
    out.set(r.campaign_id as string, {
      campaignId: r.campaign_id as string,
      attempted: Number(r.attempted ?? 0), accepted: Number(r.accepted ?? 0),
      delivered: Number(r.delivered ?? 0), read: Number(r.read ?? 0),
      failed: Number(r.failed ?? 0), skipped: Number(r.skipped ?? 0),
    });
  }
  return out;
}

// Why a campaign's sends failed, worst first. error_detail has been written on
// every failure since day one but never read — this is what surfaces it.
export async function campaignFailureReasons(campaignIds: CampaignIds, limit = 20): Promise<{ reason: string; count: number }[]> {
  // Per campaign in the view; a series adds each reason up across its runs.
  const byReason = new Map<string, number>();
  for (const part of idChunks(campaignIdList(campaignIds))) {
    const q = db().from("wa_campaign_failure_reasons").select("reason, count");
    const { data, error } = await (part.length === 1 ? q.eq("campaign_id", part[0]) : q.in("campaign_id", part))
      .order("count", { ascending: false })
      .limit(1000);
    if (error) return [];   // view missing (0069 not applied)
    for (const r of (data ?? []) as Record<string, unknown>[]) {
      const reason = (r.reason as string) ?? "Unknown";
      byReason.set(reason, (byReason.get(reason) ?? 0) + Number(r.count ?? 0));
    }
  }
  return [...byReason].map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count).slice(0, limit);
}

// Recipients for a behavioral retarget — excludes anyone who has opted out since.
// People whose BEST result in a run is the segment, as the page's numbers count
// them: someone who failed and then went through is not "failed". In a recurring
// sender each run counts on its own; a person is listed once. Opted-out people
// are left out.
export async function retargetRecipients(campaignIds: CampaignIds, segment: RetargetSegment): Promise<{ phone: string; fullName: string }[]> {
  const rank: Record<string, number> = { read: 4, delivered: 3, sent: 2, failed: 1, skipped: 0 };
  const best = new Map<string, { phone: string; name: string; status: string }>();
  for (const part of idChunks(campaignIdList(campaignIds))) {
    const rows = await pageAll<Record<string, unknown>>(() => {
      const q = db().from("wa_send_log").select("campaign_id, phone, recipient_name, status");
      return (part.length === 1 ? q.eq("campaign_id", part[0]) : q.in("campaign_id", part)).order("id");
    }, { label: "retarget_recipients" });
    for (const r of rows) {
      const phone = (r.phone as string) ?? "";
      const key = `${r.campaign_id as string}|${last10(phone)}`, st = r.status as string;
      const cur = best.get(key);
      if (!cur || (rank[st] ?? -1) > (rank[cur.status] ?? -1)) best.set(key, { phone, name: (r.recipient_name as string) ?? "", status: st });
    }
  }
  const optedOut = await optoutSet();
  const seen = new Set<string>();
  const out: { phone: string; fullName: string }[] = [];
  for (const b of best.values()) {
    const k = last10(b.phone);
    if (b.status !== SEGMENT_STATUS[segment] || seen.has(k) || optedOut.has(k)) continue;
    seen.add(k);
    out.push({ phone: b.phone, fullName: b.name });
  }
  return out;
}

// ── Cross-WABA WhatsApp form replicas (0058) ──────────────────────────────────
// A WhatsApp Form is bound to one WABA, so the "Publish to all numbers" action
// clones + publishes a copy per WABA and records source id -> copy id here.
export interface FormLink { wabaId: string; formId: string; name?: string | null; status?: string | null }

export async function saveFormLinks(sourceFormId: string, links: FormLink[]): Promise<void> {
  if (!sourceFormId || !links.length) return;
  const rows = links.map(l => ({
    source_form_id: sourceFormId, waba_id: l.wabaId, form_id: l.formId,
    name: l.name ?? null, status: l.status ?? null, updated_at: new Date().toISOString(),
  }));
  await db().from("wa_form_links").upsert(rows, { onConflict: "source_form_id,waba_id" }).then(undefined, () => undefined);
}

// The published copy of `sourceFormId` on `wabaId`, or null — the flow engine
// uses this to send the native form from a number on another WABA. Missing table
// (migration 0058 not applied) resolves to null, so sends fall back gracefully.
export async function formLinkForWaba(sourceFormId: string, wabaId: string): Promise<string | null> {
  if (!sourceFormId || !wabaId) return null;
  try {
    const { data } = await db().from("wa_form_links").select("form_id")
      .eq("source_form_id", sourceFormId).eq("waba_id", wabaId).maybeSingle();
    return (data?.form_id as string) ?? null;
  } catch { return null; }
}

export async function getFormLinks(sourceFormId: string): Promise<FormLink[]> {
  if (!sourceFormId) return [];
  try {
    const { data } = await db().from("wa_form_links").select("*").eq("source_form_id", sourceFormId);
    return (data ?? []).map(r => ({
      wabaId: r.waba_id as string, formId: r.form_id as string,
      name: (r.name as string) ?? null, status: (r.status as string) ?? null,
    }));
  } catch { return []; }
}

// ── Private team notes on a conversation (0116) ───────────────────────────────
// Their own table so they can never reach the customer, the AI or the CRM —
// see the migration. Reads and writes go through db(), so they are confined to
// the signed-in business; the route checks the conversation is in the
// person's team scope before either.

export interface ConversationNote {
  id: string;
  authorEmail: string;
  authorName: string;
  body: string;
  createdAt: string;
}

export const NOTE_MAX = 2000;

const mapNote = (r: Record<string, unknown>): ConversationNote => ({
  id: r.id as string, authorEmail: r.author_email as string, authorName: (r.author_name as string) ?? "",
  body: r.body as string, createdAt: r.created_at as string,
});

/** One conversation's notes, oldest first. Empty before 0116, rather than an error. */
export async function listConversationNotes(conversationId: string): Promise<ConversationNote[]> {
  const { data, error } = await db().from("wa_conversation_notes").select("*")
    .eq("conversation_id", conversationId).order("created_at", { ascending: true }).limit(200);
  if (error) return [];
  return ((data ?? []) as Record<string, unknown>[]).map(mapNote);
}

export async function addConversationNote(conversationId: string, author: { email: string; name?: string }, body: string): Promise<ConversationNote> {
  const text = body.trim().slice(0, NOTE_MAX);
  if (!text) throw new Error("A note needs some text.");
  const { data, error } = await db().from("wa_conversation_notes")
    .insert({ conversation_id: conversationId, author_email: author.email, author_name: author.name ?? "", body: text })
    .select("*").single();
  if (error) {
    if (/wa_conversation_notes/.test(error.message) && /exist|schema cache/.test(error.message)) {
      throw new Error("Team notes need migration 0116_conversation_notes.sql — apply it in Supabase, then try again.");
    }
    throw new Error(error.message);
  }
  return mapNote(data as Record<string, unknown>);
}

/** Delete a note — its author's, or anyone's for an admin. False when there was nothing of theirs to delete. */
export async function deleteConversationNote(conversationId: string, noteId: string, by: { email: string; isAdmin: boolean }): Promise<boolean> {
  let q = db().from("wa_conversation_notes").delete().eq("id", noteId).eq("conversation_id", conversationId);
  if (!by.isAdmin) q = q.eq("author_email", by.email);
  const { data, error } = await q.select("id");
  if (error) throw new Error(error.message);
  return (data ?? []).length > 0;
}
