// The fields a broadcast blank can use: those people in the CHOSEN audience
// have (11 Dec 2026). Pick the list in step 1, then the field; each field
// comes with how many in the list have it and the top person's value as an
// example of its format (contactfacets.ts countListFields).
//
// Sending to everyone offers no fields: across all of a business's contacts
// no detail is held by even half, so a per-person field would skip most of
// them. Everyone gets their first name or the same text instead.
//
// Contacts are read through the business-scoped client (detailsByPhone), the
// same read the send fills blanks with, so the counts match what is sent.

import { recipientsForAudience } from "./store";
import { detailsByPhone } from "./contactdetails";
import { countListFields, type ListField } from "./contactfacets";
import { MAX_AUDIENCE_BATCHES } from "./batchids";

type Audience = { mode: "all" | "tag" | "attribute" | "batch"; tag?: string; key?: string; value?: string; batchIds?: string[] };
export type FieldsRequest = { audience: Audience } | { phones: string[] };
export interface AudienceFields { total: number; name: string; fields: ListField[] }

const MAX_PHONES = 20_000;
const isText = (v: unknown, max = 200): v is string => typeof v === "string" && v.length <= max;

/** The request body, checked; null when it is anything else. */
export function parseFieldsRequest(body: unknown): FieldsRequest | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (b.phones !== undefined) {
    const p = b.phones;
    if (!Array.isArray(p) || p.length > MAX_PHONES || !p.every(x => typeof x === "string" && /^\d{10,15}$/.test(x))) return null;
    return { phones: p as string[] };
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
  return { audience };
}

const last10 = (p: string) => String(p ?? "").replace(/\D/g, "").slice(-10);

/**
 * How many people, the first one's first name (for the preview), and the
 * fields they have. Throws when details can't be read: the screen then says so
 * rather than offering a wrong menu.
 */
export async function audienceFields(req: FieldsRequest): Promise<AudienceFields> {
  const people = "phones" in req
    ? [...new Set(req.phones)].map(phone => ({ phone, fullName: "" }))
    : await recipientsForAudience(req.audience);
  const named = people.find(p => p.fullName.trim());
  const name = named ? named.fullName.trim().split(/\s+/)[0] : "";
  if (!people.length || ("audience" in req && req.audience.mode === "all")) return { total: people.length, name, fields: [] };
  const details = await detailsByPhone(people.map(p => p.phone));
  return { total: people.length, name, fields: countListFields(people.map(p => details.get(last10(p.phone)) ?? null)) };
}
