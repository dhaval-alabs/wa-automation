// Contacts table: any saved field (contacts.attributes) can be shown as its own
// column. Which fields are shown is a per-browser preference, so it lives in
// localStorage; it is never needed for anything to work.

export const COLUMNS_STORAGE_KEY = "contacts.shownFields";
export const MAX_SHOWN_FIELDS = 12;

/** Fields present on these contacts (most filled first), plus any already shown. */
export function fieldKeysOf(contacts: { attributes?: Record<string, string> | null }[], shown: string[]): string[] {
  const count = new Map<string, number>();
  for (const c of contacts) {
    for (const [k, v] of Object.entries(c.attributes ?? {})) {
      if (v === null || v === undefined || String(v).trim() === "") continue;
      count.set(k, (count.get(k) ?? 0) + 1);
    }
  }
  for (const k of shown) if (!count.has(k)) count.set(k, 0);
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/** A value as the table shows it: dates as local date and time, blanks as a dash. */
export function fieldValueText(v: string | null | undefined): string {
  const s = String(v ?? "").trim();
  if (!s) return "—";
  if (ISO_DATE.test(s)) {
    const t = Date.parse(s);
    if (Number.isFinite(t)) {
      return s.includes("T")
        ? new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" })
        : new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
    }
  }
  return s;
}

/** The saved choice; empty when nothing (or nothing readable) was saved. */
export function readShownFields(storage: Pick<Storage, "getItem"> | null | undefined): string[] {
  try {
    const raw = storage?.getItem(COLUMNS_STORAGE_KEY);
    if (!raw) return [];
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "").slice(0, MAX_SHOWN_FIELDS) : [];
  } catch {
    return [];
  }
}

export function saveShownFields(storage: Pick<Storage, "setItem"> | null | undefined, fields: string[]): void {
  try { storage?.setItem(COLUMNS_STORAGE_KEY, JSON.stringify(fields.slice(0, MAX_SHOWN_FIELDS))); } catch { /* private window etc.: the choice just isn't remembered */ }
}
