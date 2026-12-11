// What a sender can pick on the broadcast screen: the tags in use, the contact
// details people are grouped by, and each detail's values, all with how many of
// this business's contacts each one reaches (3 Dec: pick, don't type).
//
// Read from the contacts themselves (paged past the 1,000-row cap) and kept for a
// few minutes per business: opening the dropdowns must not re-read 12,000
// contacts every time.

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { tenantCache } from "./tenantcache";
import { pageAll } from "./pagedselect";
import { detailToken, detailLabel, EMAIL_TOKEN, fillDetails, maskPersonal, type DetailSource } from "./detailtokens";

export interface Facet { value: string; count: number }

const KEY_RE = /^[A-Za-z0-9_]{1,64}$/;
// Timestamps, ids, links and our own internal logs are never how people pick an audience.
// Nor are one-per-person details (email, phone, name, ad click ids).
const TECHNICAL = /(_at|_id|_url|_link|_token|_hash|_log|_sig)$|^rnr_|^wa_|^mc_join|^mc_attend_minutes$|phone|email|^(full|first|last)?_?name$|gclid|fbclid|^fbc$|^fbp$/i;
const TTL_MS = 5 * 60_000;
// Per business (tenantcache.ts), never one cache for the whole process.
const tagsCache = tenantCache<Facet[]>(TTL_MS);
const keysCache = tenantCache<string[]>(TTL_MS);
const valuesCache = tenantCache<Map<string, { values: Facet[]; tooMany: boolean }>>(TTL_MS);

export function isPickableKey(key: string): boolean {
  return KEY_RE.test(key) && !TECHNICAL.test(key);
}

const byCount = (m: Map<string, number>): Facet[] =>
  [...m].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));

/** Pure: tags in use, most people first. */
export function countTags(rows: { tags: string[] | null }[]): Facet[] {
  const m = new Map<string, number>();
  for (const r of rows) for (const t of new Set((r.tags ?? []).map(x => String(x).trim()).filter(Boolean))) m.set(t, (m.get(t) ?? 0) + 1);
  return byCount(m);
}

/** Pure: a detail's values in use, most people first; too many to list → the top `cap` and tooMany. */
export function countValues(values: (string | null | undefined)[], cap = 300): { values: Facet[]; tooMany: boolean } {
  const m = new Map<string, number>();
  for (const v of values) { const s = String(v ?? "").trim(); if (s) m.set(s, (m.get(s) ?? 0) + 1); }
  const all = byCount(m);
  return { values: all.slice(0, cap), tooMany: all.length > cap };
}

export async function tagFacets(): Promise<Facet[]> {
  const hit = tagsCache.get();
  if (hit) return hit;
  return tagsCache.set(countTags(await pageAll<{ tags: string[] | null }>(
    () => ownRows(db().from("contacts").select("tags")).order("id") as never, { label: "facet_tags" })));
}

/** The details contacts have, from a recent sample, minus technical ones. */
export async function detailKeys(): Promise<string[]> {
  const hit = keysCache.get();
  if (hit) return hit;
  {
    const { data } = await ownRows(db().from("contacts").select("attributes")).order("created_at", { ascending: false }).limit(1000);
    const keys = new Set<string>();
    for (const r of (data ?? []) as { attributes: Record<string, unknown> | null }[]) {
      for (const k of Object.keys(r.attributes ?? {})) if (isPickableKey(k)) keys.add(k);
    }
    return keysCache.set([...keys].sort().slice(0, 150));
  }
}

// ── Details a broadcast blank can be filled from (11 Dec 2026) ─────────────
// Unlike the audience list above, one-per-person details are exactly what a
// blank wants (a join link, an email, a full name). Only our own bookkeeping
// and ad click ids are left out. Any key a contact import wrote is allowed,
// spaces included; "{" / "}" would break the token, so those keys are not.
const INTERNAL = /(_token|_hash|_log|_sig)$|^rnr_|^wa_|^lsq_profile|gclid|fbclid|^fbc$|^fbp$/i;
// The fields offered are only those people in the CHOSEN audience have
// (listfields.ts): every contact's details made a menu of 80+ fields where a
// "yes/no" one could pass for a join link (11 Dec 2026).
export interface ListField { key: string; token: string; label: string; people: number; example: string }

export function isBlankKey(key: string): boolean {
  return /^[^{}\r\n]{1,64}$/.test(key) && key.trim() === key && !INTERNAL.test(key);
}

/**
 * Pure: the details these people have, most common first, each with how many
 * have it and the first (top) person's value as an example of its format:
 * written as the send writes it (timestamps in IST), phone numbers and emails
 * masked. Two details that read alike are told apart by their key.
 */
export function countListFields(people: readonly (DetailSource | null)[]): ListField[] {
  const found = new Map<string, { people: number; example: string }>();
  const add = (key: string, person: DetailSource) => {
    const f = found.get(key);
    if (f) { f.people++; return; }
    const token = key === "email" ? EMAIL_TOKEN : detailToken(key);
    found.set(key, { people: 1, example: maskPersonal(fillDetails([token], person).values[0]).slice(0, 200) });
  };
  for (const p of people) {
    if (!p) continue;
    if (String(p.email ?? "").trim()) add("email", p);
    for (const [k, v] of Object.entries(p.attributes ?? {})) {
      if (isBlankKey(k) && v !== null && v !== undefined && typeof v !== "object" && String(v).trim()) add(k, p);
    }
  }
  const list = [...found].map(([key, f]) => ({ key, token: key === "email" ? EMAIL_TOKEN : detailToken(key), label: key === "email" ? "Email" : detailLabel(key), ...f }));
  const sameLabel = new Map<string, number>();
  for (const d of list) sameLabel.set(d.label, (sameLabel.get(d.label) ?? 0) + 1);
  return list
    .map(d => ({ ...d, label: (sameLabel.get(d.label) ?? 0) > 1 ? `${d.label} (${d.key})` : d.label }))
    .sort((a, b) => b.people - a.people || a.label.localeCompare(b.label))
    .slice(0, 150);
}

export async function detailValues(key: string): Promise<{ values: Facet[]; tooMany: boolean }> {
  if (!isPickableKey(key)) return { values: [], tooMany: false };
  const map = valuesCache.get() ?? valuesCache.set(new Map());
  const hit = map.get(key);
  if (hit) return hit;
  const result = countValues((await pageAll<{ v: string | null }>(
    () => ownRows(db().from("contacts").select(`v:attributes->>${key}`)).not(`attributes->>${key}`, "is", null).order("id") as never,
    { label: "facet_values" })).map(r => r.v));
  map.set(key, result);
  return result;
}
