// The person the broadcast preview shows (11 Dec 2026).
//
// The preview fills the blanks the way one real person in the chosen audience
// would get them (detailtokens.ts previewValues). This picks that person: the
// first in the audience who has every saved detail the blanks use, else the
// first. It returns their first name and ONLY those details, never the rest of
// their contact. Contacts are read through the business-scoped client, so only
// this business's own people can be shown.

import { recipientsForAudience } from "./store";
import { detailsByPhone } from "./contactdetails";
import { MAX_AUDIENCE_BATCHES } from "./batchids";
import type { DetailSource } from "./detailtokens";

type Audience = { mode: "all" | "tag" | "attribute" | "batch"; tag?: string; key?: string; value?: string; batchIds?: string[] };
export type PreviewRequest = { audience: Audience; keys: string[] } | { phones: string[]; keys: string[] };
export interface PreviewResult { index: number; name: string; details: DetailSource | null }

const MAX_KEYS = 30, MAX_PHONES = 200, LOOK_AT = 300;
const KEY = /^[^{}\r\n]{1,64}$/;
const isText = (v: unknown, max = 200): v is string => typeof v === "string" && v.length <= max;

/** The request body, checked; null when it is anything else. */
export function parsePreviewRequest(body: unknown): PreviewRequest | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const keys = b.keys;
  if (!Array.isArray(keys) || keys.length > MAX_KEYS || !keys.every(k => typeof k === "string" && KEY.test(k))) return null;
  if (b.phones !== undefined) {
    const p = b.phones;
    if (!Array.isArray(p) || p.length > MAX_PHONES || !p.every(x => typeof x === "string" && /^\d{10,15}$/.test(x))) return null;
    return { phones: p as string[], keys: keys as string[] };
  }
  const a = b.audience as Record<string, unknown> | undefined;
  if (!a || typeof a !== "object" || !["all", "tag", "attribute", "batch"].includes(a.mode as string)) return null;
  for (const f of ["tag", "key", "value"]) if (a[f] !== undefined && !isText(a[f])) return null;
  if (a.batchIds !== undefined && (!Array.isArray(a.batchIds) || a.batchIds.length > MAX_AUDIENCE_BATCHES || !a.batchIds.every(x => isText(x, 100)))) return null;
  const audience: Audience = { mode: a.mode as Audience["mode"] };
  if (a.tag !== undefined) audience.tag = a.tag as string;
  if (a.key !== undefined) audience.key = a.key as string;
  if (a.value !== undefined) audience.value = a.value as string;
  if (a.batchIds !== undefined) audience.batchIds = a.batchIds as string[];
  return { audience, keys: keys as string[] };
}

const last10 = (p: string) => String(p ?? "").replace(/\D/g, "").slice(-10);
const firstOf = (n: string) => String(n ?? "").trim().split(/\s+/)[0] ?? "";
const valueOf = (d: DetailSource | null, k: string): string => {
  const raw = k === "email" ? d?.email : d?.attributes?.[k];
  return raw === null || raw === undefined || typeof raw === "object" ? "" : String(raw).trim();
};

/**
 * One person to show, or null for an empty audience. Throws when details can't
 * be read, so the screen shows no one rather than someone with wrong blanks.
 */
export async function previewPerson(req: PreviewRequest): Promise<PreviewResult | null> {
  const people = "phones" in req
    ? req.phones.map(phone => ({ phone, fullName: "" }))
    : (await recipientsForAudience(req.audience)).slice(0, LOOK_AT);
  if (!people.length) return null;
  if (!req.keys.length) return { index: 0, name: firstOf(people[0].fullName), details: null };
  const details = await detailsByPhone(people.map(p => p.phone));
  const of = (i: number) => details.get(last10(people[i].phone)) ?? null;
  let index = people.findIndex((_, i) => req.keys.every(k => valueOf(of(i), k)));
  if (index < 0) index = 0;
  const d = of(index);
  const attributes: Record<string, string> = {};
  for (const k of req.keys) if (k !== "email" && valueOf(d, k)) attributes[k] = valueOf(d, k);
  return {
    index,
    name: firstOf(people[index].fullName),
    details: { email: req.keys.includes("email") ? (valueOf(d, "email") || null) : null, attributes },
  };
}
