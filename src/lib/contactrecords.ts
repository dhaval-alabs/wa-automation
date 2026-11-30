// Contact records (0134): full records from a business's other systems, kept
// with the person by phone. PUT /api/records writes them; the contact profile
// shows them as history.
//
// The caller may delete its own copy once Mindbird has confirmed it, so every
// saved record comes back with the SHA-256 of the data AS READ BACK from the
// database. The caller hashes its own copy the same way (stableJson: keys
// sorted at every depth) and compares. A pinned value in the tests of both
// systems keeps the two hash functions the same.

import { createHash } from "crypto";
import { db } from "./supabase";

export const RECORD_SOURCE_RE = /^[a-z0-9_]{1,40}$/;
const MAX_RECORDS = 500;
const MAX_RECORD_BYTES = 200_000;
const TABLE = "wa_contact_records";

/** A record id already kept under a different round: refused, so the only copy is never overwritten. */
export class RecordConflictError extends Error {
  constructor(message: string) { super(message); this.name = "RecordConflictError"; }
}

// The same person with or without a country code, as contacts are matched (store.ts upsertContacts).
const samePerson = (a: string, b: string) => a === b || a.endsWith(b) || b.endsWith(a);

export interface RecordIn { externalId: string; phone: string; occurredAt: string | null; data: Record<string, unknown> }
export interface RecordBatch { source: string; round: string | null; roundLabel: string | null; records: RecordIn[] }
export interface SavedRecord { externalId: string; sha256: string; contactFound: boolean }
export interface StoredRecord { externalId: string; source: string; round: string | null; roundLabel: string | null; occurredAt: string | null; data: Record<string, unknown> }

/** JSON with object keys sorted at every depth: the same data always gives the same text. */
export function stableJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().filter(k => o[k] !== undefined).map(k => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(",")}}`;
}

export function recordHash(data: unknown): string {
  return createHash("sha256").update(stableJson(data), "utf8").digest("hex");
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const optText = (v: unknown, max: number): string | null | undefined => {
  if (v === undefined || v === null || v === "") return null;
  return typeof v === "string" && v.length <= max ? v : undefined;
};

export function parseRecordBatch(body: unknown): { ok: true; value: RecordBatch } | { ok: false; error: string } {
  if (!isPlainObject(body)) return { ok: false, error: "Send a JSON object." };
  const source = typeof body.source === "string" ? body.source.trim() : "";
  if (!RECORD_SOURCE_RE.test(source)) return { ok: false, error: "source: lowercase letters, digits and _ only, up to 40." };
  const round = optText(body.round, 100), roundLabel = optText(body.roundLabel, 100);
  if (round === undefined || roundLabel === undefined) return { ok: false, error: "round and roundLabel: text up to 100 characters." };
  if (!Array.isArray(body.records) || body.records.length === 0) return { ok: false, error: "records: at least one." };
  if (body.records.length > MAX_RECORDS) return { ok: false, error: `records: at most ${MAX_RECORDS} per call.` };
  const seen = new Set<string>();
  const records: RecordIn[] = [];
  for (const [i, r] of body.records.entries()) {
    if (!isPlainObject(r)) return { ok: false, error: `records[${i}]: not an object.` };
    const externalId = typeof r.externalId === "string" ? r.externalId.trim() : "";
    if (!externalId || externalId.length > 200) return { ok: false, error: `records[${i}].externalId: 1 to 200 characters.` };
    if (seen.has(externalId)) return { ok: false, error: `records[${i}].externalId "${externalId}" appears twice.` };
    seen.add(externalId);
    if (!isPlainObject(r.data)) return { ok: false, error: `records[${i}].data: must be an object.` };
    if (Buffer.byteLength(stableJson(r.data), "utf8") > MAX_RECORD_BYTES) return { ok: false, error: `records[${i}].data: larger than ${MAX_RECORD_BYTES} bytes.` };
    let occurredAt: string | null = null;
    if (r.occurredAt !== undefined && r.occurredAt !== null && r.occurredAt !== "") {
      const t = typeof r.occurredAt === "string" ? Date.parse(r.occurredAt) : NaN;
      if (!Number.isFinite(t)) return { ok: false, error: `records[${i}].occurredAt: not a date and time.` };
      occurredAt = new Date(t).toISOString();
    }
    const digits = typeof r.phone === "string" ? r.phone.replace(/\D/g, "") : "";
    records.push({ externalId, phone: digits.length >= 7 && digits.length <= 15 ? digits : "", occurredAt, data: r.data });
  }
  return { ok: true, value: { source, round, roundLabel, records } };
}

/**
 * Upserts the batch for one business and reads it back. A contact is linked
 * only when it is this business's own; no record is ever linked across businesses.
 */
export async function saveRecords(tenantId: string, batch: RecordBatch): Promise<{ records: SavedRecord[] }> {
  if (!tenantId) throw new Error("saveRecords needs a business");
  const client = db();
  const ids = batch.records.map(r => r.externalId);

  // A record id is never moved to another round: the stored one may be the only copy.
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await client.from(TABLE).select("external_id, round")
      .eq("tenant_id", tenantId).eq("source", batch.source).in("external_id", ids.slice(i, i + 200));
    if (error) throw error;
    const clash = ((data ?? []) as { external_id: string; round: string | null }[]).find(r => (r.round ?? null) !== batch.round);
    if (clash) throw new RecordConflictError(`Record "${clash.external_id}" is already kept under another round. Nothing was saved.`);
  }

  // The person's contact, matched by the last 10 digits like contact imports are.
  const phones = [...new Set(batch.records.map(r => r.phone).filter(Boolean))];
  const contactByPhone = new Map<string, string>();
  const keys = [...new Set(phones.map(p => p.slice(-10)))];
  for (let i = 0; i < keys.length; i += 100) {
    const { data, error } = await client.from("contacts").select("id, phone").eq("tenant_id", tenantId)
      .or(keys.slice(i, i + 100).map(k => `phone.like.*${k}`).join(","));
    if (error) throw error;
    const found = ((data ?? []) as { id: string; phone: string }[]).map(c => ({ id: c.id, phone: String(c.phone ?? "").replace(/\D/g, "") }));
    for (const p of phones) {
      if (contactByPhone.has(p)) continue;
      // The longest matching number is the canonical contact (store.ts keeps that one on a merge).
      const hit = found.filter(c => c.phone && samePerson(c.phone, p)).sort((a, b) => b.phone.length - a.phone.length)[0];
      if (hit) contactByPhone.set(p, hit.id);
    }
  }
  const now = new Date().toISOString();
  const rows = batch.records.map(r => ({
    tenant_id: tenantId, source: batch.source, external_id: r.externalId,
    phone: r.phone || null, contact_id: (r.phone && contactByPhone.get(r.phone)) || null,
    round: batch.round, round_label: batch.roundLabel, occurred_at: r.occurredAt, data: r.data, updated_at: now,
  }));
  const { error } = await client.from(TABLE).upsert(rows, { onConflict: "tenant_id,source,external_id" });
  if (error) throw error;

  const stored = new Map<string, unknown>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error: e2 } = await client.from(TABLE).select("external_id, data")
      .eq("tenant_id", tenantId).eq("source", batch.source).in("external_id", ids.slice(i, i + 200));
    if (e2) throw e2;
    for (const r of (data ?? []) as { external_id: string; data: unknown }[]) stored.set(r.external_id, r.data);
  }
  return {
    records: batch.records.map(r => ({
      externalId: r.externalId,
      sha256: stored.has(r.externalId) ? recordHash(stored.get(r.externalId)) : "",
      contactFound: !!(r.phone && contactByPhone.has(r.phone)),
    })),
  };
}

/** How many records the business holds for one round of a source. */
export async function roundCount(tenantId: string, source: string, round: string): Promise<number> {
  const { count, error } = await db().from(TABLE).select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId).eq("source", source).eq("round", round);
  if (error) throw error;
  return count ?? 0;
}

/** A person's records for the business, newest first. */
export async function recordsForPhone(tenantId: string, phone: string, limit = 25): Promise<StoredRecord[]> {
  const digits = phone.replace(/\D/g, "");
  if (!tenantId || !digits) return [];
  // With or without the country code, as contacts are matched.
  const { data, error } = await db().from(TABLE).select("external_id, source, round, round_label, occurred_at, data, phone")
    .eq("tenant_id", tenantId).or(`phone.like.*${digits.slice(-10)}`).order("occurred_at", { ascending: false }).limit(limit);
  if (error) return [];
  return ((data ?? []) as Record<string, unknown>[]).filter(r => samePerson(String(r.phone ?? ""), digits)).map(r => ({
    externalId: r.external_id as string, source: r.source as string, round: (r.round as string | null) ?? null,
    roundLabel: (r.round_label as string | null) ?? null, occurredAt: (r.occurred_at as string | null) ?? null,
    data: (r.data as Record<string, unknown>) ?? {},
  }));
}
