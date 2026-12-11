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
import { detailToken, detailLabel, EMAIL_TOKEN } from "./detailtokens";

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
export interface BlankDetail { token: string; label: string; people: number }
const blanksCache = tenantCache<BlankDetail[]>(TTL_MS);

export function isBlankKey(key: string): boolean {
  return /^[^{}\r\n]{1,64}$/.test(key) && key.trim() === key && !INTERNAL.test(key);
}

/**
 * Pure: every detail these contacts have a value for, with how many people
 * have it, A to Z. Two details that read the same ("city", "mc_city") are told
 * apart by their saved name. At most 150, the most widely held kept.
 */
export function countBlankDetails(rows: { email: string | null; attributes: Record<string, unknown> | null }[]): BlankDetail[] {
  const people = new Map<string, number>();
  let emails = 0;
  for (const r of rows) {
    if (String(r.email ?? "").trim()) emails++;
    for (const [k, v] of Object.entries(r.attributes ?? {})) {
      if (isBlankKey(k) && v !== null && v !== undefined && typeof v !== "object" && String(v).trim()) people.set(k, (people.get(k) ?? 0) + 1);
    }
  }
  const list = [...people].map(([key, n]) => ({ key, token: detailToken(key), label: detailLabel(key), people: n }));
  if (emails) list.push({ key: "email", token: EMAIL_TOKEN, label: "Email", people: emails });
  const sameLabel = new Map<string, number>();
  for (const d of list) sameLabel.set(d.label, (sameLabel.get(d.label) ?? 0) + 1);
  return list
    .sort((a, b) => b.people - a.people).slice(0, 150)
    .map(d => ({ token: d.token, label: (sameLabel.get(d.label) ?? 0) > 1 ? `${d.label} (${d.key})` : d.label, people: d.people }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * The details a blank can be filled from. Every contact is read (paged past
 * the 1,000-row cap): a recent sample left out 39 of one business's 82 details,
 * fee amounts and payment status among them. Kept a few minutes per business.
 */
export async function blankDetails(): Promise<BlankDetail[]> {
  const hit = blanksCache.get();
  if (hit) return hit;
  const rows = await pageAll<{ email: string | null; attributes: Record<string, unknown> | null }>(
    () => ownRows(db().from("contacts").select("email, attributes")).order("id") as never, { label: "facet_blanks" });
  return blanksCache.set(countBlankDetails(rows));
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
