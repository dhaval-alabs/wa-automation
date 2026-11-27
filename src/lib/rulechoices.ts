// The choices behind the simple rule editor's dropdowns, for the caller's own
// business: events it has received (seenevents.ts), events its rules already
// use, and the events of the integrations it has connected, each with the
// fields known for it. Read-only; nothing here affects how rules run.

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import type { FieldKind, SeenEvent } from "./seenevents";

export interface ChoiceField { name: string; kind: FieldKind | null; label: string }
export interface ChoiceEvent { key: string; label: string; source: "seen" | "rule" | "integration"; fields: ChoiceField[] }

/** "mc_session_title" → "Mc session title"; "order.created" → "Order created". */
export function humanize(key: string): string {
  const s = key.replace(/[_.]+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : key;
}

/** The event fields a rule refers to: conditions, {{payload.x}} values, its timing field, its image round. */
export function ruleEventFields(rule: {
  conditions: { source: string; key: string }[]; variables: string[];
  anchorField?: string | null; creativeRefField?: string | null;
}): string[] {
  const out: string[] = [];
  const add = (f: string | null | undefined) => { const t = (f ?? "").trim(); if (t && !out.includes(t)) out.push(t); };
  for (const c of rule.conditions) if (c.source === "payload") add(c.key);
  for (const v of rule.variables) for (const m of v.matchAll(/\{\{\s*payload\.([A-Za-z0-9_.]+)\s*\}\}/g)) add(m[1]);
  add(rule.anchorField);
  add(rule.creativeRefField);
  return out;
}

const ORDER = { seen: 0, rule: 1, integration: 2 } as const;

export function buildChoices(
  seen: SeenEvent[],
  ruleEvents: { key: string; fields: string[] }[],
  catalogEvents: { key: string; label: string; fields: { name: string; label: string }[] }[],
): ChoiceEvent[] {
  const byKey = new Map<string, { source: ChoiceEvent["source"]; label: string | null; fields: Map<string, ChoiceField> }>();
  const entry = (key: string, source: ChoiceEvent["source"]) => {
    let e = byKey.get(key);
    if (!e) { e = { source, label: null, fields: new Map() }; byKey.set(key, e); }
    else if (ORDER[source] < ORDER[e.source]) e.source = source;
    return e;
  };
  for (const s of seen) {
    const e = entry(s.key, "seen");
    for (const [name, kind] of Object.entries(s.fields)) e.fields.set(name, { name, kind, label: humanize(name) });
  }
  for (const r of ruleEvents) {
    const e = entry(r.key, "rule");
    for (const name of r.fields) if (!e.fields.has(name)) e.fields.set(name, { name, kind: null, label: humanize(name) });
  }
  for (const c of catalogEvents) {
    const e = entry(c.key, "integration");
    e.label = c.label;
    for (const f of c.fields) {
      const had = e.fields.get(f.name);
      e.fields.set(f.name, { name: f.name, kind: had?.kind ?? null, label: f.label });
    }
  }
  return [...byKey.entries()]
    .map(([key, e]) => ({ key, label: e.label ?? humanize(key), source: e.source, fields: [...e.fields.values()] }))
    .sort((a, b) => ORDER[a.source] - ORDER[b.source] || a.label.localeCompare(b.label));
}

/** Contact detail names the business uses, from its 500 most recently added contacts. */
export async function contactAttributeKeys(): Promise<string[]> {
  const { data, error } = await ownRows(db().from("contacts").select("attributes"))
    .order("created_at", { ascending: false }).limit(500);
  if (error) return [];
  const keys = new Set<string>();
  for (const r of (data ?? []) as { attributes: Record<string, unknown> | null }[]) {
    for (const k of Object.keys(r.attributes ?? {})) if (/^[A-Za-z0-9_]{1,64}$/.test(k)) keys.add(k);
  }
  return [...keys].sort().slice(0, 200);
}
