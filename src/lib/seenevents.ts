// Which events reach this business's rules, and which fields they carry, so the
// simple rule editor can offer them as dropdowns instead of typed codes.
//
// Names and kinds only (link, date & time, number, yes/no, text), never values:
// events carry names, phone numbers and personal links, and none of that is
// needed to build a dropdown. Kept per business in wa_settings ("seen_events"),
// written only when a new event or field appears, and never allowed to affect
// the event itself: any failure is swallowed.

import { getSetting, setSetting } from "./store";
import { contextTenantId } from "./tenantfilter";

export type FieldKind = "link" | "datetime" | "number" | "yesno" | "text";
export interface SeenEvent { key: string; fields: Record<string, FieldKind>; lastSeen: string }

const SETTING = "seen_events";
const MAX_EVENTS = 100;
const MAX_FIELDS = 60;
const FIELD_RE = /^[A-Za-z0-9_]{1,64}$/;
// A name with no letter is a value used as a key (a phone number, an id):
// recording it would store personal data, so it is never a field.
const isFieldName = (n: string) => FIELD_RE.test(n) && /[A-Za-z]/.test(n);

export function fieldKind(v: unknown): FieldKind {
  if (typeof v === "boolean") return "yesno";
  if (typeof v === "number") return Number.isFinite(v) ? "number" : "text";
  if (typeof v !== "string") return "text";
  const s = v.trim();
  if (/^https?:\/\//i.test(s)) return "link";
  if (/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}.*)?$/.test(s)) return "datetime";
  if (/^-?\d+(\.\d+)?$/.test(s)) return "number";
  if (/^(yes|no|true|false)$/i.test(s)) return "yesno";
  return "text";
}

export function mergeSeen(prev: SeenEvent[], event: string, payload: Record<string, unknown>, now: string): { next: SeenEvent[]; changed: boolean } {
  const key = event.trim();
  if (!key) return { next: prev, changed: false };
  const at = prev.findIndex(e => e.key === key);
  const fields: Record<string, FieldKind> = at >= 0 ? { ...prev[at].fields } : {};
  let changed = at < 0;
  for (const [name, value] of Object.entries(payload ?? {})) {
    if (!isFieldName(name) || name in fields) continue;
    if (Object.keys(fields).length >= MAX_FIELDS) break;
    fields[name] = fieldKind(value);
    changed = true;
  }
  if (!changed) return { next: prev, changed: false };
  const entry: SeenEvent = { key, fields, lastSeen: now };
  let next = at >= 0 ? prev.map((e, i) => (i === at ? entry : e)) : [...prev, entry];
  if (next.length > MAX_EVENTS) {
    // Drop the least recently seen, never the one just recorded.
    next = [...next].sort((a, b) => (a.key === key ? 1 : b.key === key ? -1 : a.lastSeen.localeCompare(b.lastSeen))).slice(next.length - MAX_EVENTS);
  }
  return { next, changed: true };
}

// Shapes already recorded in this process, per business: the same event with the
// same fields (every registration, every verification) causes no read or write.
const known = new Set<string>();

export async function recordSeenEvent(event: string, payload: Record<string, unknown>): Promise<void> {
  try {
    const shape = `${contextTenantId() ?? ""}|${event.trim()}|${Object.keys(payload ?? {}).filter(isFieldName).sort().join(",")}`;
    if (known.has(shape)) return;
    const prev = await getSetting<SeenEvent[]>(SETTING, []);
    const { next, changed } = mergeSeen(Array.isArray(prev) ? prev : [], event, payload, new Date().toISOString());
    if (changed) await setSetting(SETTING, next);
    known.add(shape);
  } catch {
    /* a dropdown helper must never touch the event it watches */
  }
}

export async function readSeenEvents(): Promise<SeenEvent[]> {
  const v = await getSetting<SeenEvent[]>(SETTING, []).catch(() => []);
  return Array.isArray(v) ? v : [];
}
