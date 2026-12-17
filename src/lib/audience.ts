// Broadcast audiences (batches) and the WhatsApp opt-in ledger.
//
// Batches exist because the send composer could not target a chosen group: it
// offered all / tag / attribute / pasted-list, and the only tags in the database
// are auto-stamped provenance labels, so "send to these people" was impossible.
//
// Consent exists because there was no opt-in record at all — only wa_optouts,
// a suppression list. Meta requires opt-in before a MARKETING template and
// expects records of it, and exposes NO API to check a number's opt-in status,
// so this ledger is the record. See migration 0071.
//
// Deliberately uses db() directly and re-declares its own phone helpers rather
// than importing store.ts: store.ts delegates batch resolution here, and an
// import back would be a cycle.

import { db } from "./supabase";
import { ownRows, contextTenantId } from "./tenantfilter";
import { pageAll } from "./pagedselect";

const digits = (p: string) => (p || "").replace(/\D/g, "");
const last10 = (p: string) => digits(p).slice(-10);

// Matches recipientsForAudience: a bigger audience is capped, and the cap is
// reported rather than silently under-sending.
const AUDIENCE_LIMIT = 50_000;

export type BatchKind = "static" | "dynamic";

// AND-combined optional criteria. Empty object on a dynamic batch means "every
// active contact", which is allowed but shown as such in the UI.
export interface BatchFilter {
  tag?: string;
  attributeKey?: string;
  attributeValue?: string;
  source?: string;
  stageId?: string;
}

export interface Batch {
  id: string;
  name: string;
  description: string | null;
  kind: BatchKind;
  filter: BatchFilter;
  createdBy: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Recipient { phone: string; fullName: string }

function rowToBatch(r: Record<string, unknown>): Batch {
  return {
    id: r.id as string,
    name: (r.name as string) ?? "",
    description: (r.description as string) ?? null,
    kind: ((r.kind as string) === "dynamic" ? "dynamic" : "static"),
    filter: (r.filter as BatchFilter) ?? {},
    createdBy: (r.created_by as string) ?? null,
    archivedAt: (r.archived_at as string) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  };
}

// ── Batch CRUD ───────────────────────────────────────────────────────────────

export async function listBatches(includeArchived = false): Promise<Batch[]> {
  let q = db().from("wa_batches").select("*").order("created_at", { ascending: false });
  if (!includeArchived) q = q.is("archived_at", null);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []).map(rowToBatch);
}

export async function getBatch(id: string): Promise<Batch | null> {
  // ownRows: a batch id from a request must belong to the caller's business.
  const { data, error } = await ownRows(db().from("wa_batches").select("*")).eq("id", id).maybeSingle();
  if (error) throw error;
  return data ? rowToBatch(data) : null;
}

export async function createBatch(p: {
  name: string; description?: string | null; kind?: BatchKind;
  filter?: BatchFilter; createdBy?: string | null;
}): Promise<Batch> {
  const name = p.name.trim();
  if (!name) throw new Error("Batch name is required");
  const kind: BatchKind = p.kind === "dynamic" ? "dynamic" : "static";
  const { data, error } = await db().from("wa_batches").insert({
    name, description: p.description?.trim() || null, kind,
    filter: kind === "dynamic" ? (p.filter ?? {}) : {},
    created_by: p.createdBy ?? null,
  }).select("*").single();
  // The unique index is on lower(name) for live batches only — turn the raw
  // constraint error into something a person can act on.
  if (error) throw new Error(/duplicate key|unique/i.test(error.message) ? `A batch named "${name}" already exists` : error.message);
  return rowToBatch(data);
}

/**
 * The live batches with these names, created as static batches where missing.
 * Keyed by trimmed lower-case name — batch names are unique per workspace
 * regardless of case (0087), so "Masterclass" and "masterclass" are one batch.
 * Two requests creating the same name at once is not an error: the loser of the
 * unique index re-reads the winner's batch.
 */
export async function ensureBatchIds(names: string[], createdBy: string | null = "api"): Promise<Map<string, string>> {
  const wanted = new Map<string, string>();   // lower → name as first given
  for (const n of names) { const t = n.trim(); if (t && !wanted.has(t.toLowerCase())) wanted.set(t.toLowerCase(), t); }
  const out = new Map<string, string>();
  if (!wanted.size) return out;
  const live = async () => {
    const { data, error } = await db().from("wa_batches").select("id, name").is("archived_at", null);
    if (error) throw error;
    for (const r of (data ?? []) as { id: string; name: string }[]) {
      const k = r.name.trim().toLowerCase();
      if (wanted.has(k)) out.set(k, r.id);
    }
  };
  await live();
  for (const [k, name] of wanted) {
    if (out.has(k)) continue;
    try { out.set(k, (await createBatch({ name, kind: "static", createdBy })).id); }
    catch (e) {
      if (!/already exists/.test(e instanceof Error ? e.message : "")) throw e;
      await live();
      if (!out.has(k)) throw e;
    }
  }
  return out;
}

export async function updateBatch(id: string, patch: {
  name?: string; description?: string | null; filter?: BatchFilter;
}): Promise<void> {
  const row: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (patch.name !== undefined) {
    const n = patch.name.trim();
    if (!n) throw new Error("Batch name is required");
    row.name = n;
  }
  if (patch.description !== undefined) row.description = patch.description?.trim() || null;
  if (patch.filter !== undefined) row.filter = patch.filter;
  const { error } = await db().from("wa_batches").update(row).eq("id", id);
  if (error) throw new Error(/duplicate key|unique/i.test(error.message) ? "Another batch already uses that name" : error.message);
}

// Archive rather than delete: a past broadcast should still be able to show the
// name of the audience it went to.
export async function archiveBatch(id: string, archived = true): Promise<void> {
  const { error } = await db().from("wa_batches")
    .update({ archived_at: archived ? new Date().toISOString() : null, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw error;
}

// Permanently delete a batch and its memberships (wa_batch_members has on delete cascade).
export async function deleteBatch(id: string): Promise<void> {
  const { error } = await db().from("wa_batches").delete().eq("id", id);
  if (error) throw error;
}

// Transfer or copy members from one batch to another.
export async function transferBatchMembers(
  fromBatchId: string,
  toBatchId: string,
  mode: "move" | "copy" = "move",
  actor?: string | null
): Promise<{ transferred: number }> {
  if (fromBatchId === toBatchId) throw new Error("Cannot transfer to the same batch");
  const source = await getBatch(fromBatchId);
  const target = await getBatch(toBatchId);
  if (!target) throw new Error("Target batch not found");
  if (target.kind !== "static") throw new Error("Can only transfer contacts to a static batch");

  let ids: string[] = [];
  if (source?.kind === "dynamic") {
    const rows = await contactsMatching(source.filter, ["id"]);
    ids = rows.map(r => r.id as string);
  } else {
    // Paged: PostgREST returns at most 1,000 rows per response, so one read
    // moved the first thousand people of a larger batch and left the rest.
    for (let from = 0; ; from += 1000) {
      const { data: members, error: mErr } = await db().from("wa_batch_members")
        .select("contact_id").eq("batch_id", fromBatchId).order("contact_id").range(from, from + 999);
      if (mErr) throw mErr;
      ids.push(...(members ?? []).map(m => m.contact_id as string));
      if (!members || members.length < 1000) break;
    }
  }
  if (!ids.length) return { transferred: 0 };

  const transferred = await addBatchMembers(toBatchId, ids, actor);
  if (mode === "move" && source?.kind === "static") {
    await removeBatchMembers(fromBatchId, ids);
  }
  return { transferred };
}

// ── Membership (static batches) ──────────────────────────────────────────────

export async function addBatchMembers(batchId: string, contactIds: string[], addedBy?: string | null): Promise<number> {
  const ids = [...new Set(contactIds.filter(Boolean))];
  if (!ids.length) return 0;
  // ignoreDuplicates so re-adding someone already in the batch is a no-op
  // instead of an error — the UI adds from multi-select and from filters, and
  // overlap between the two is normal.
  const { data, error } = await db().from("wa_batch_members")
    .upsert(ids.map(contact_id => ({ batch_id: batchId, contact_id, added_by: addedBy ?? null })),
            { onConflict: "batch_id,contact_id", ignoreDuplicates: true })
    .select("contact_id");
  if (error) throw error;
  return data?.length ?? 0;
}

export async function removeBatchMembers(batchId: string, contactIds: string[]): Promise<void> {
  const ids = contactIds.filter(Boolean);
  if (!ids.length) return;
  const { error } = await db().from("wa_batch_members").delete().eq("batch_id", batchId).in("contact_id", ids);
  if (error) throw error;
}

// Bulk "add everyone matching this filter" — the bridge between the two batch
// kinds: it materialises a dynamic-style query into static membership, so you
// get a filter's reach with a static batch's auditability.
export async function addBatchMembersFromFilter(batchId: string, filter: BatchFilter, addedBy?: string | null): Promise<number> {
  const rows = await contactsMatching(filter, ["id"]);
  return addBatchMembers(batchId, rows.map(r => r.id as string), addedBy);
}

// ── Filter → contacts ────────────────────────────────────────────────────────

// One place that turns a BatchFilter into a contacts query, shared by dynamic
// resolution, add-from-filter and the count preview — so a batch can never
// preview one number and send to another.
async function contactsMatching(filter: BatchFilter, cols: string[]): Promise<Record<string, unknown>[]> {
  // Paged — see pagedselect.ts. .limit(AUDIENCE_LIMIT) never raised PostgREST's
  // 1,000-row ceiling, so a dynamic batch over a big workspace resolved to its
  // first 1,000 contacts and previewed that number as if it were the whole set.
  return pageAll<Record<string, unknown>>(() => {
    let q = ownRows(db().from("contacts").select(cols.join(","))).eq("status", "active").order("id");
    if (filter.tag) q = q.contains("tags", [filter.tag]);
    if (filter.attributeKey) q = q.contains("attributes", { [filter.attributeKey]: filter.attributeValue ?? "" });
    if (filter.source) q = q.eq("source", filter.source);
    if (filter.stageId) q = q.eq("pipeline_stage_id", filter.stageId);
    return q as unknown as { range: (a: number, b: number) => PromiseLike<{ data: Record<string, unknown>[] | null; error: unknown }> };
  }, { cap: AUDIENCE_LIMIT, label: "batch_filter" });
}

// ── Resolution: batch → recipients ───────────────────────────────────────────

export async function resolveBatch(batchId: string): Promise<Recipient[]> {
  const batch = await getBatch(batchId);
  if (!batch) throw new Error("Batch not found");
  if (batch.kind === "dynamic") {
    const rows = await contactsMatching(batch.filter, ["phone", "name"]);
    return rows.map(r => ({ phone: r.phone as string, fullName: (r.name as string) ?? "" }));
  }
  // Static: read membership, then the contacts behind it. Members whose contact
  // has since been deactivated are dropped here rather than sent to.
  // Paged: a batch imported from a large CSV has more members than PostgREST
  // will return in one response, and every one of them is a person who was
  // deliberately put in this audience.
  const data = await pageAll<{ contacts?: { phone?: string; name?: string; status?: string } }>(
    () => db().from("wa_batch_members")
      .select("contact_id, contacts!inner(phone, name, status)")
      .eq("batch_id", batchId)
      .order("contact_id") as unknown as { range: (a: number, b: number) => PromiseLike<{ data: { contacts?: { phone?: string; name?: string; status?: string } }[] | null; error: unknown }> },
    { cap: AUDIENCE_LIMIT, label: "batch_members" },
  );
  const out: Recipient[] = [];
  for (const row of data) {
    const c = row.contacts;
    if (!c?.phone || c.status !== "active") continue;
    out.push({ phone: c.phone, fullName: c.name ?? "" });
  }
  return out;
}

export interface BatchMember {
  id: string;
  name: string;
  phone: string;
  optinAt: string | null;
  addedAt: string | null;
}

// One page of a batch's people, for the detail view. Returns contact IDs —
// resolveBatch deliberately returns only what a SEND needs (phone + name), so
// a UI built on it could display members but never remove one.
//
// Static batches page in the database. Dynamic ones are resolved and sliced in
// memory: their membership is a query result, so there is no stable ordering to
// page against, and the AUDIENCE_LIMIT cap already bounds the work.
export async function batchMembers(
  batchId: string, offset = 0, limit = 50,
): Promise<{ members: BatchMember[]; total: number }> {
  const batch = await getBatch(batchId);
  if (!batch) return { members: [], total: 0 };

  if (batch.kind === "dynamic") {
    const rows = await contactsMatching(batch.filter, ["id", "name", "phone", "optin_at"]);
    return {
      total: rows.length,
      members: rows.slice(offset, offset + limit).map(r => ({
        id: r.id as string,
        name: (r.name as string) ?? "",
        phone: (r.phone as string) ?? "",
        optinAt: (r.optin_at as string) ?? null,
        addedAt: null,                     // membership is implied by the filter
      })),
    };
  }

  const { data, error, count } = await db().from("wa_batch_members")
    .select("added_at, contacts!inner(id, name, phone, optin_at, status)", { count: "exact" })
    .eq("batch_id", batchId)
    .order("added_at", { ascending: false })
    .range(offset, offset + limit - 1);
  if (error) throw error;
  const members = ((data ?? []) as unknown as {
    added_at: string; contacts?: { id: string; name?: string; phone?: string; optin_at?: string | null };
  }[]).flatMap(r => r.contacts ? [{
    id: r.contacts.id,
    name: r.contacts.name ?? "",
    phone: r.contacts.phone ?? "",
    optinAt: r.contacts.optin_at ?? null,
    addedAt: r.added_at ?? null,
  }] : []);
  return { members, total: count ?? members.length };
}

// Headline count for the picker. Cheap for static (a count query); for dynamic
// it resolves, because a filter's reach is only knowable by running it.
export async function batchSize(batchId: string): Promise<number> {
  const batch = await getBatch(batchId);
  if (!batch) return 0;
  if (batch.kind === "dynamic") return (await resolveBatch(batchId)).length;
  const { count, error } = await db().from("wa_batch_members")
    .select("contact_id", { count: "exact", head: true }).eq("batch_id", batchId);
  if (error) throw error;
  return count ?? 0;
}

// ── Live Chat: this lead's batches ──────────────────────────────────────────

// Batches key on contacts.id but Live Chat keys on a conversation, so the phone
// is the join. Matching is country-code tolerant for the same reason the contact
// sync is: a lead who typed "8368872108" must resolve to the stored
// "918368872108" rather than looking like a different person.
export async function contactIdForPhone(phone: string): Promise<string | null> {
  const d = digits(phone);
  if (d.length < 10) return null;
  const { data, error } = await db().from("contacts").select("id, phone").like("phone", `%${d.slice(-10)}`);
  if (error) return null;
  // Longest match wins — the country-coded row is the canonical one.
  const hit = (data ?? [])
    .map(c => ({ id: c.id as string, phone: digits((c.phone as string) || "") }))
    .filter(c => last10(c.phone) === last10(d))
    .sort((a, b) => b.phone.length - a.phone.length)[0];
  return hit?.id ?? null;
}

// Static batches this contact belongs to. Dynamic ones are excluded on purpose:
// membership there is a filter result, so "add to" / "remove from" is not a
// thing that can be done to one person.
export async function batchesForContact(contactId: string): Promise<{ id: string; name: string }[]> {
  const { data, error } = await db().from("wa_batch_members")
    .select("wa_batches!inner(id, name, kind, archived_at)")
    .eq("contact_id", contactId);
  if (error) return [];
  return ((data ?? []) as unknown as { wa_batches?: { id: string; name: string; kind: string; archived_at: string | null } }[])
    .flatMap(r => (r.wa_batches && r.wa_batches.kind === "static" && !r.wa_batches.archived_at)
      ? [{ id: r.wa_batches.id, name: r.wa_batches.name }] : []);
}

// ── Consent ─────────────────────────────────────────────────────────────────

export interface ConsentInput {
  phone: string;
  source: string;             // inbound_message | website_form | csv_import | offline_signup | …
  method: string;             // how it was given, in words
  evidence?: string | null;   // form id, page URL, file name — the proof
  actor?: string;             // admin who recorded it
}

// Records consent for one contact and appends to the ledger. Writing both is
// the point: contacts.optin_* is what the send path gates on, the log is what
// answers "prove it".
export async function grantConsent(p: ConsentInput): Promise<void> {
  const phone = digits(p.phone);
  if (!phone) throw new Error("phone required");
  const now = new Date().toISOString();
  let { data } = await db().from("contacts").select("id").eq("phone", phone).maybeSingle();
  // WhatsApp reports the country-coded number; a contact saved as the bare 10
  // digits is the same person, and the send gate already matches them so.
  if (!data?.id && phone.length >= 10) {
    ({ data } = await db().from("contacts").select("id").like("phone", `%${last10(phone)}`).limit(1).maybeSingle());
  }
  if (data?.id) {
    const { error } = await db().from("contacts").update({
      optin_at: now, optin_source: p.source, optin_method: p.method, optin_evidence: p.evidence ?? null,
    }).eq("id", data.id);
    if (error) throw error;
  }
  await db().from("wa_consent_log").insert({
    contact_id: data?.id ?? null, phone, event: "granted",
    source: p.source, method: p.method, evidence: p.evidence ?? null, actor: p.actor ?? "system",
  });
}

/**
 * What a contact sends to say "yes, message me" in English: the "Opt-In" quick
 * reply on a template, or the same words typed. The whole message, never a
 * substring — "how do I opt in?" is a question, not consent. The webhooks use
 * optwords.ts isOptInReply, which accepts this plus Arabic and Hindi.
 */
export const OPTIN_REPLY_RE = /^\s*(opt[\s-]?in|subscribe)\s*$/i;

/**
 * Consent given on WhatsApp itself. A MARKETING template only goes to someone
 * with an opt-in on record, and that record used to come only from an import
 * with the consent box ticked — a student who tapped "Opt-In" was still
 * skipped by every marketing broadcast. The message they sent is the evidence.
 *
 * Never throws: it runs inside the inbound webhook, where an error would turn
 * a delivered message into a redelivered one.
 */
export async function grantConsentFromReply(p: {
  phone: string; text: string; messageId: string; repliedTo?: string | null; tapped: boolean;
}): Promise<boolean> {
  const said = p.text.trim();
  try {
    await grantConsent({
      phone: p.phone,
      source: "inbound_message",
      method: p.tapped ? `Tapped "${said}" on a WhatsApp message` : `Replied "${said}" on WhatsApp`,
      evidence: `WhatsApp message ${p.messageId}${p.repliedTo ? `, replying to ${p.repliedTo}` : ""}`,
      actor: "contact",
    });
    return true;
  } catch (e) {
    console.error(JSON.stringify({ tag: "consent_from_reply_failed", phone: digits(p.phone).slice(-4), error: String(e) }));
    return false;
  }
}

// Bulk consent for an import. One declaration covers every row in the file,
// which is how consent is actually obtained in practice (one form, one event,
// one list) — and doing it per row would be thousands of round trips.
//
// `at` lets the importer record WHEN consent was really given rather than when
// the file was uploaded; back-dating is the honest option for a list collected
// last month.
export async function grantConsentBulk(
  phones: string[],
  p: { source: string; method: string; evidence?: string | null; actor?: string; at?: string; onlyMissing?: boolean },
): Promise<number> {
  // onlyMissing: a declaration about people already here (a batch) records an
  // opt-in only for those with none, and never for someone who opted out. An
  // import keeps its old behaviour: the file's consent is the newer evidence.
  const clean = [...new Set(phones.map(digits).filter(d => d.length >= 10))];
  if (!clean.length) return 0;
  const at = p.at || new Date().toISOString();
  let updated = 0;
  for (let i = 0; i < clean.length; i += 500) {
    const chunk = clean.slice(i, i + 500);
    // ownRows: matched by phone, and the same number can be a contact of
    // several businesses. Unfiltered, a company import recorded an opt-in on
    // every business's contact with that number.
    let q = ownRows(db().from("contacts").update({
      optin_at: at, optin_source: p.source, optin_method: p.method, optin_evidence: p.evidence ?? null,
    })).in("phone", chunk);
    if (p.onlyMissing) q = q.is("optin_at", null).neq("status", "optedout");
    const { data, error } = await q.select("id, phone");
    if (error) throw error;
    const rows = data ?? [];
    updated += rows.length;
    if (rows.length) {
      const tenant = contextTenantId();
      const { error: logErr } = await db().from("wa_consent_log").insert(rows.map(r => ({
        ...(tenant ? { tenant_id: tenant } : {}),
        contact_id: r.id as string, phone: r.phone as string, event: "granted",
        source: p.source, method: p.method, evidence: p.evidence ?? null,
        actor: p.actor ?? "system", created_at: at,
      })));
      // The ledger IS the compliance artifact — if it can't be written, the
      // consent claim is unevidenced, so fail loudly rather than leave
      // contacts.optin_at asserting something nothing backs up.
      if (logErr) throw logErr;
    }
  }
  return updated;
}

// Consent withdrawn. Clears optin_at so the send gate stops immediately —
// suppression via wa_optouts still applies independently, and both must hold.
export async function withdrawConsent(phone: string, reason?: string | null, actor = "system"): Promise<void> {
  const p = digits(phone);
  if (!p) return;
  const { data } = await db().from("contacts").select("id").eq("phone", p).maybeSingle();
  if (data?.id) {
    await db().from("contacts").update({ optin_at: null }).eq("id", data.id);
  }
  await db().from("wa_consent_log").insert({
    contact_id: data?.id ?? null, phone: p, event: "withdrawn",
    method: reason ?? null, actor,
  });
}

// The send gate. Returns the last-10 keys of recipients that have NO opt-in on
// record, so the caller can skip them and say why.
//
// Keyed on last 10 digits to match how wa_optouts suppression already works.
// A number with no contacts row is reported as missing consent — an unknown
// number has no record, and defaulting to "send" would be exactly the mistake
// this gate exists to prevent.
export async function consentMissing(phones: string[]): Promise<Set<string>> {
  const wanted = new Map<string, string>();   // last10 -> full digits
  for (const p of phones) {
    const d = digits(p);
    if (d.length >= 10) wanted.set(last10(d), d);
  }
  if (!wanted.size) return new Set();

  const granted = new Set<string>();
  const all = [...wanted.values()];
  // Fast path. Audience and batch recipients ARE contacts.phone values, so an
  // exact match resolves practically all of them, cheaply. Chunked so a
  // 50k-recipient broadcast doesn't build one enormous URL.
  for (let i = 0; i < all.length; i += 500) {
    const { data, error } = await db().from("contacts")
      .select("phone, optin_at").in("phone", all.slice(i, i + 500));
    if (error) throw error;
    for (const r of data ?? []) {
      if (r.optin_at) granted.add(last10(r.phone as string));
    }
  }
  // Tolerant pass over whatever is left. A TYPED number ("8368872108") is not
  // equal to the stored country-coded row ("918368872108"), so an exact-match
  // gate reported a pasted recipient as having NO opt-in and skipped them —
  // even though that contact had consented. Match on the last 10 digits, the
  // same key the opt-out suppression list uses. Usually runs on zero phones,
  // so the extra queries only happen for hand-entered lists.
  const unresolved = [...wanted.keys()].filter(k => !granted.has(k));
  for (let i = 0; i < unresolved.length; i += 50) {
    const chunk = unresolved.slice(i, i + 50);
    const { data, error } = await db().from("contacts")
      .select("phone, optin_at").or(chunk.map(k => `phone.like.*${k}`).join(","));
    if (error) throw error;
    for (const r of data ?? []) {
      if (r.optin_at) granted.add(last10(r.phone as string));
    }
  }
  const missing = new Set<string>();
  for (const key of wanted.keys()) if (!granted.has(key)) missing.add(key);
  return missing;
}

// Compliance panel: how much of the contact base can legally receive marketing.
export async function consentStats(): Promise<{ granted: number; missing: number; withdrawn: number }> {
  const head = (t: string) => db().from(t).select("id", { count: "exact", head: true });
  const [g, m, w] = await Promise.all([
    head("contacts").eq("status", "active").not("optin_at", "is", null),
    head("contacts").eq("status", "active").is("optin_at", null),
    db().from("wa_consent_log").select("id", { count: "exact", head: true }).eq("event", "withdrawn"),
  ]);
  return { granted: g.count ?? 0, missing: m.count ?? 0, withdrawn: w.count ?? 0 };
}

export interface ConsentEvent {
  event: "granted" | "withdrawn";
  source: string | null;
  method: string | null;
  evidence: string | null;
  actor: string;
  createdAt: string;
}

// One contact's consent history for the contact drawer.
export async function consentHistory(phone: string): Promise<ConsentEvent[]> {
  const { data, error } = await db().from("wa_consent_log")
    .select("event, source, method, evidence, actor, created_at")
    .eq("phone", digits(phone)).order("created_at", { ascending: false }).limit(50);
  if (error) return [];
  return (data ?? []).map(r => ({
    event: r.event as "granted" | "withdrawn",
    source: (r.source as string) ?? null,
    method: (r.method as string) ?? null,
    evidence: (r.evidence as string) ?? null,
    actor: (r.actor as string) ?? "system",
    createdAt: r.created_at as string,
  }));
}
