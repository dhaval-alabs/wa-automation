// The simple rule editor (Broadcast → API broadcasting) shows a rule as plain
// dropdown picks; the rule itself is stored exactly as before (apirules.ts).
// This file is the two-way translation, and the plain-words summary.
//
// The promise it keeps: a stored rule opened here and saved without changes
// comes back identical. Anything the picks cannot express is kept as "Custom"
// (a template value) or carried through from the stored rule untouched.

export type UiCond = {
  source: "payload" | "contact_attr" | "contact_tag" | "contact_field";
  key: string;
  op: "equals" | "not_equals" | "contains" | "exists" | "gt" | "lt" | "in_future";
  value: string;
};

/** A rule as the portal loads and saves it (POST /api/admin/api-rules). */
export type StoredRule = {
  id?: string; campaignId?: string | null; name: string; active: boolean; eventKey: string;
  conditions: UiCond[]; templateName: string; languageCode: string; variables: string[];
  headerImageUrl: string | null; delayValue: number; delayUnit: string;
  windowStartHour: number | null; windowEndHour: number | null; frequencyCapHours: number;
  channelId: string | null;
  anchorField?: string | null; anchorDirection?: "before" | "after" | null; recheckAtSend?: boolean;
  headerImageMode?: "fixed" | "creative"; creativeSet?: string | null; creativeRefField?: string | null;
};

export type SlotPick =
  | { kind: "name" | "phone" | "email" }
  | { kind: "event"; field: string }
  | { kind: "contact"; key: string }
  | { kind: "fixed"; text: string }
  | { kind: "custom"; raw: string };

export type Unit = "minutes" | "hours" | "days";
export type Timing =
  | { mode: "now" }
  | { mode: "after_event"; value: number; unit: Unit }
  | { mode: "before_field" | "after_field"; field: string; value: number; unit: Unit };

export type Repeat = { preset: "every" | "day" | "3days" | "week" } | { preset: "custom"; hours: number };

export type ImagePick = { mode: "none" } | { mode: "fixed"; url: string } | { mode: "creative"; set: string; field: string };

export interface RuleForm {
  base: StoredRule;
  name: string;
  eventKey: string;
  conditions: UiCond[];
  channelId: string | null;
  templateName: string;
  languageCode: string;
  slots: SlotPick[];
  image: ImagePick;
  timing: Timing;
  repeat: Repeat;
  window: { start: number; end: number } | null;
  recheck: boolean;
}

export const REPEAT_HOURS: Record<"every" | "day" | "3days" | "week", number> = { every: 0, day: 24, "3days": 72, week: 168 };

export const OP_LABELS: Record<UiCond["op"], string> = {
  equals: "is", not_equals: "is not", contains: "contains", exists: "is filled in",
  gt: "is more than", lt: "is less than", in_future: "is still ahead",
};

// ── Template values ─────────────────────────────────────────────────────────
// Only the exact spellings the editor writes become picks, so turning a pick
// back into text always gives the original. Anything else is Custom.

export function pickFromValue(raw: string): SlotPick {
  if (raw === "{{contact.name}}") return { kind: "name" };
  if (raw === "{{contact.phone}}") return { kind: "phone" };
  if (raw === "{{contact.email}}") return { kind: "email" };
  const ev = /^\{\{payload\.([A-Za-z0-9_.]+)\}\}$/.exec(raw);
  if (ev) return { kind: "event", field: ev[1] };
  const attr = /^\{\{contact\.attr\.([A-Za-z0-9_]+)\}\}$/.exec(raw);
  if (attr) return { kind: "contact", key: attr[1] };
  if (!raw.includes("{{")) return { kind: "fixed", text: raw };
  return { kind: "custom", raw };
}

export function valueFromPick(p: SlotPick): string {
  switch (p.kind) {
    case "name": return "{{contact.name}}";
    case "phone": return "{{contact.phone}}";
    case "email": return "{{contact.email}}";
    case "event": return `{{payload.${p.field}}}`;
    case "contact": return `{{contact.attr.${p.key}}}`;
    case "fixed": return p.text;
    case "custom": return p.raw;
  }
}

/**
 * Fit the picks to a template's blank count once the template is known: empty
 * picks for missing blanks; every value beyond the last blank kept exactly, as
 * Custom, so opening and saving never drops one.
 */
export function fitSlots(slots: SlotPick[], n: number): SlotPick[] {
  const out = slots.slice(0, Math.max(n, 0));
  while (out.length < n) out.push({ kind: "fixed", text: "" });
  for (const extra of slots.slice(Math.max(n, 0))) out.push(extra.kind === "custom" ? extra : { kind: "custom", raw: valueFromPick(extra) });
  return out;
}

/** A field-name box shows only when the person chose to type one, or the stored field is not in the list. */
export function showFieldInput(chosenToType: boolean, value: string, listed: string[]): boolean {
  return chosenToType || (!!value && !listed.includes(value));
}

// ── Rule → picks ────────────────────────────────────────────────────────────

const asUnit = (u: string): Unit => (u === "hours" || u === "days" ? u : "minutes");

/** `blanks`: placeholders in the chosen template, or null when not known yet. */
export function ruleToForm(rule: StoredRule, blanks: number | null): RuleForm {
  const n = blanks ?? rule.variables.length;
  const slots: SlotPick[] = [];
  for (let i = 0; i < Math.max(n, rule.variables.length); i++) {
    const v = rule.variables[i];
    if (v === undefined) slots.push({ kind: "fixed", text: "" });
    else if (i >= n) slots.push({ kind: "custom", raw: v });   // more stored values than the template has blanks
    else slots.push(pickFromValue(v));
  }

  const anchor = rule.anchorField?.trim() || "";
  const unit = asUnit(rule.delayUnit);
  const timing: Timing = anchor
    ? { mode: rule.anchorDirection === "after" ? "after_field" : "before_field", field: anchor, value: rule.delayValue, unit }
    : rule.delayValue > 0 ? { mode: "after_event", value: rule.delayValue, unit } : { mode: "now" };

  const cap = rule.frequencyCapHours;
  const repeat: Repeat = cap === 0 ? { preset: "every" } : cap === 24 ? { preset: "day" } : cap === 72 ? { preset: "3days" } : cap === 168 ? { preset: "week" } : { preset: "custom", hours: cap };

  const image: ImagePick = rule.headerImageMode === "creative"
    ? { mode: "creative", set: rule.creativeSet ?? "", field: rule.creativeRefField ?? "" }
    : rule.headerImageUrl ? { mode: "fixed", url: rule.headerImageUrl } : { mode: "none" };

  const s = rule.windowStartHour, e = rule.windowEndHour;
  return {
    base: rule,
    name: rule.name,
    eventKey: rule.eventKey,
    conditions: rule.conditions.map(c => ({ ...c })),
    channelId: rule.channelId,
    templateName: rule.templateName,
    languageCode: rule.languageCode,
    slots,
    image,
    timing,
    repeat,
    window: s !== null && e !== null && s < e ? { start: s, end: e } : null,
    recheck: !!rule.recheckAtSend,
  };
}

// ── Picks → rule ────────────────────────────────────────────────────────────

// "Nothing" in its several spellings: an untouched field keeps the stored one.
const blank = (v: unknown) => v === null || v === undefined || v === false || v === "";

export function formToRule(form: RuleForm): StoredRule {
  const b = form.base;
  const out: StoredRule = { ...b };
  const set = <K extends keyof StoredRule>(k: K, v: StoredRule[K]) => {
    if (!(blank(b[k]) && blank(v))) out[k] = v;
  };

  out.name = form.name;
  out.eventKey = form.eventKey;
  out.conditions = form.conditions.map(c => ({ ...c }));
  out.channelId = form.channelId;
  out.templateName = form.templateName;
  out.languageCode = form.languageCode;

  // Empty slots added only because the template has more blanks are not saved.
  const vars = form.slots.map(valueFromPick);
  while (vars.length > b.variables.length && vars[vars.length - 1] === "") vars.pop();
  out.variables = vars;

  const t = form.timing;
  if (t.mode === "now") {
    out.delayValue = 0;
    set("anchorField", null);
    set("anchorDirection", null);
  } else if (t.mode === "after_event") {
    out.delayValue = t.value;
    out.delayUnit = t.unit;
    set("anchorField", null);
    set("anchorDirection", null);
  } else {
    out.delayValue = t.value;
    out.delayUnit = t.unit;
    out.anchorField = t.field;
    const dir = t.mode === "after_field" ? "after" : "before";
    // The engine reads a missing direction as "before": keep it missing.
    if (!(dir === "before" && blank(b.anchorDirection) && b.anchorField === t.field)) out.anchorDirection = dir;
  }

  out.frequencyCapHours = form.repeat.preset === "custom" ? Math.max(0, Math.floor(form.repeat.hours)) : REPEAT_HOURS[form.repeat.preset];

  if (form.window) {
    out.windowStartHour = form.window.start;
    out.windowEndHour = form.window.end;
  } else {
    // No hours chosen: keep a stored pair the engine ignores anyway (incomplete
    // or reversed) rather than rewriting it.
    const s = b.windowStartHour, e = b.windowEndHour;
    if (s !== null && e !== null && s < e) { out.windowStartHour = null; out.windowEndHour = null; }
  }

  set("recheckAtSend", form.recheck);

  const img = form.image;
  if (img.mode === "creative") {
    out.headerImageMode = "creative";
    set("creativeSet", img.set || null);
    set("creativeRefField", img.field || null);
  } else {
    if (b.headerImageMode === "creative") out.headerImageMode = "fixed";
    set("headerImageUrl", img.mode === "fixed" ? img.url : null);
  }
  return out;
}

// ── Plain words ─────────────────────────────────────────────────────────────

const hourLabel = (h: number) => (h === 24 ? "midnight" : `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "AM" : "PM"}`);
const amount = (n: number, unit: Unit) => `${n} ${n === 1 ? unit.replace(/s$/, "") : unit}`;

function conditionWords(c: UiCond, field: (f: string) => string): string {
  const op = OP_LABELS[c.op];
  const val = c.op === "exists" || c.op === "in_future" ? "" : ` "${c.value}"`;
  if (c.source === "contact_tag") return c.op === "exists" ? `they have the tag "${c.key}"` : `the tag "${c.key}" ${op}${val}`;
  if (c.source === "contact_field") return `their ${c.key} ${op}${val}`;
  if (c.source === "contact_attr") return `their ${field(c.key)} ${op}${val}`;
  return `${field(c.key)} ${op}${val}`;
}

// `zone` names the business's time zone in the sentence ("IST", "UAE time"); India when not given.
export function describeRule(form: RuleForm, labels: { event: (k: string) => string; field: (f: string) => string; channel: string; zone?: string }): string {
  const conds = form.conditions.filter(c => c.key.trim()).map(c => conditionWords(c, labels.field));
  const t = form.timing;
  const when = t.mode === "now" ? "right away"
    : t.mode === "after_event" ? `${amount(t.value, t.unit)} later`
    : `${amount(t.value, t.unit)} ${t.mode === "after_field" ? "after" : "before"} ${labels.field(t.field)}`;
  const hours = form.window ? `, only between ${hourLabel(form.window.start)} and ${hourLabel(form.window.end)} ${labels.zone ?? "IST"}` : "";
  const r = form.repeat;
  const repeat = r.preset === "every" ? "every time it happens"
    : r.preset === "day" ? "at most once a day per person"
    : r.preset === "3days" ? "at most once every 3 days per person"
    : r.preset === "week" ? "at most once a week per person"
    : `at most once every ${r.preset === "custom" ? r.hours : 0} hours per person`;
  return `When "${labels.event(form.eventKey)}" happens${conds.length ? ` and ${conds.join(" and ")}` : ""}, `
    + `send ${form.templateName || "(no template yet)"} from ${labels.channel} ${when}${hours}, ${repeat}.`;
}

/** A saved rule as short phrases for its row in the list: when, which checks,
 *  and how often. Field names read as words ("session_at" → "session at"). */
export function ruleLine(r: StoredRule, zone = "IST"): string[] {
  const words = (f: string) => f.replace(/[_.]+/g, " ").trim();
  const unit = (["minutes", "hours", "days"].includes(r.delayUnit) ? r.delayUnit : "minutes") as Unit;
  const out: string[] = [];
  if (r.anchorField) out.push(`${amount(r.delayValue, unit)} ${r.anchorDirection === "after" ? "after" : "before"} ${words(r.anchorField)}`);
  else out.push(r.delayValue > 0 ? `${amount(r.delayValue, unit)} later` : "Right away");
  const n = r.conditions.length;
  if (n > 0) out.push(n === 1 ? "only if 1 check passes" : `only if ${n} checks pass`);
  if (r.recheckAtSend) out.push("checked again just before sending");
  if (r.headerImageMode === "creative" && r.creativeSet) out.push(`picture from the ${r.creativeSet} set`);
  if (r.windowStartHour !== null && r.windowEndHour !== null) out.push(`only ${hourLabel(r.windowStartHour)} to ${hourLabel(r.windowEndHour)} ${zone}`);
  const h = r.frequencyCapHours;
  out.push(h <= 0 ? "every time" : h === 24 ? "at most once a day per person" : h === 72 ? "at most once every 3 days per person"
    : h === 168 ? "at most once a week per person" : `at most once every ${h} hours per person`);
  return out;
}

// ── Checks before saving ────────────────────────────────────────────────────

/** `blanks`: the chosen template's blank count when known; each must be filled. */
export function formProblem(form: RuleForm, isNew: boolean, blanks: number | null = null): string | null {
  if (!form.eventKey.trim()) return "When should it send? Pick the event.";
  if (!form.templateName.trim()) return "Pick the template to send.";
  for (let i = 0; i < (blanks ?? 0); i++) {
    const s = form.slots[i];
    const empty = !s || (s.kind === "fixed" && !s.text.trim()) || (s.kind === "event" && !s.field.trim())
      || (s.kind === "contact" && !s.key.trim()) || (s.kind === "custom" && !s.raw.trim());
    if (empty) return `Fill in blank ${i + 1} of the template, or the message cannot be sent.`;
  }
  if (form.image.mode === "creative") {
    if (!form.image.set.trim()) return "Name the campaign whose images to use.";
    // A rule that already used campaign images keeps working as stored; one
    // newly set to use them must say which field names the round.
    if ((isNew || form.base.headerImageMode !== "creative") && !form.image.field.trim()) {
      return "Pick which field says which round (for example which event or date).";
    }
  }
  if (form.image.mode === "fixed" && !form.image.url.trim()) return "Add the image, or choose no image.";
  if ((form.timing.mode === "before_field" || form.timing.mode === "after_field") && !form.timing.field.trim()) {
    return "Pick the date or time field the timing counts from.";
  }
  if (form.timing.mode !== "now" && (!Number.isFinite(form.timing.value) || form.timing.value < 0)) return "The timing needs a number of 0 or more.";
  if (form.window && !(form.window.start < form.window.end)) return "The send hours must start before they end.";
  if (!form.name.trim()) return "Give the rule a name.";
  return null;
}
