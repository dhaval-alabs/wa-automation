// How a contact record (contactrecords.ts) reads in the contact profile: its
// short facts as label/value pairs. Pure, so the browser can use it.
//
// Left out: what the profile already shows (name, phone, email), internal ids,
// links (they can carry personal tokens), click ids, long text and anything
// nested. The whole record is in the business's data export.

const SKIP = /^(id|.*_id|full_name|name|first_name|last_name|email|phone|.*_url|url|link|fbc|fbp|fbclid|gclid|created_at|updated_at)$/i;
const MAX_FACTS = 8;

/** "sign_ups" → "Sign ups"; "lead_score" → "Lead score". */
export const humanizeKey = (k: string) => { const s = k.replace(/[_.]+/g, " ").trim(); return s ? s[0].toUpperCase() + s.slice(1) : k; };
const label = humanizeKey;

export function recordHighlights(data: Record<string, unknown>): [string, string][] {
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(data ?? {})) {
    if (out.length >= MAX_FACTS || SKIP.test(k)) continue;
    let text: string;
    if (typeof v === "boolean") text = v ? "Yes" : "No";
    else if (typeof v === "number" && Number.isFinite(v)) text = String(v);
    else if (typeof v === "string") text = v.trim();
    else continue;
    if (!text || text.length > 60 || /^https?:\/\//i.test(text)) continue;
    out.push([label(k), text]);
  }
  return out;
}
