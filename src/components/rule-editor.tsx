"use client";

// The simple rule editor (Broadcast → API broadcasting → New / Edit rule).
// Every setting is a dropdown of real choices: events this business has
// received, the fields in them, the template's own blanks. The rule saved is
// exactly the rule the old typed panel saved (rulesimple.ts does the
// translation and keeps anything it cannot show as "Custom").

import { useEffect, useMemo, useState } from "react";
import { Plus, X, Loader2, Check } from "lucide-react";
import { TemplateSelect } from "@/components/template-select";
import { templatePlaceholders } from "@/lib/template-params";
import type { TemplateLite } from "@/lib/template-choices";
import {
  ruleToForm, formToRule, describeRule, formProblem, fitSlots, showFieldInput, OP_LABELS,
  type StoredRule, type RuleForm, type SlotPick, type UiCond, type Timing, type Unit, type Repeat,
} from "@/lib/rulesimple";
import type { ChoiceEvent } from "@/lib/rulechoices";
import { tzLabel } from "@/lib/businesslocale";
import { useBusinessLocale } from "@/lib/usebusinesslocale";

const inp = "border border-line rounded-control px-3 py-2 text-sm bg-white text-ink-900 placeholder:text-ink-400";
const label = "text-[11px] font-bold text-slate-400 uppercase mb-1";
const OTHER = "__other";

export interface RuleChoices { events: ChoiceEvent[]; contactAttributes: string[] }

const humanize = (k: string) => { const s = k.replace(/[_.]+/g, " ").trim(); return s ? s[0].toUpperCase() + s.slice(1) : k; };
const hourLabel = (h: number) => (h === 24 ? "midnight" : `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "AM" : "PM"}`);
const KIND_LABEL: Record<string, string> = { link: "link", datetime: "date & time", number: "number", yesno: "yes / no", text: "text" };

// The stored template's body and header, so an existing rule shows its blanks
// without anyone re-picking the template. One request per number.
const tplCache = new Map<string, Promise<TemplateLite[]>>();
function templatesFor(channelId: string | null): Promise<TemplateLite[]> {
  const k = channelId ?? "";
  if (!tplCache.has(k)) {
    tplCache.set(k, fetch(`/api/admin/templates${channelId ? `?channelId=${encodeURIComponent(channelId)}` : ""}`)
      .then(r => r.json()).then(d => (d.templates ?? []) as TemplateLite[]).catch(() => { tplCache.delete(k); return []; }));
  }
  return tplCache.get(k)!;
}
const bodyOf = (t?: TemplateLite) => t?.components?.find(c => c.type === "BODY")?.text ?? "";
const headerOf = (t?: TemplateLite) => String(t?.components?.find(c => c.type === "HEADER")?.format ?? "").toUpperCase();

/** A field dropdown that also takes a field it does not list yet. */
function FieldSelect({ value, fields, onChange, placeholder, onlyKinds }: {
  value: string; fields: ChoiceEvent["fields"]; onChange: (v: string) => void; placeholder: string; onlyKinds?: string[];
}) {
  const list = onlyKinds ? fields.filter(f => f.kind === null || onlyKinds.includes(f.kind)) : fields;
  // Decided from the list as it is now: the choices arrive after the panel
  // opens, and a stored field that turns out to be listed then shows as a pick.
  const [chose, setChose] = useState(false);
  const typing = showFieldInput(chose, value, list.map(f => f.name));
  return (
    <span className="flex gap-1.5 min-w-0">
      <select className={`${inp} min-w-0`} value={typing ? OTHER : value}
        onChange={e => { if (e.target.value === OTHER) { setChose(true); onChange(""); } else { setChose(false); onChange(e.target.value); } }}>
        <option value="">{placeholder}</option>
        {list.map(f => <option key={f.name} value={f.name}>{f.label}{f.kind ? ` (${KIND_LABEL[f.kind]})` : ""}</option>)}
        <option value={OTHER}>Another field… (type its name)</option>
      </select>
      {typing && <input className={`${inp} w-40 font-mono`} placeholder="field_name" value={value}
        onChange={e => onChange(e.target.value.replace(/[^A-Za-z0-9_.]/g, "_"))} />}
    </span>
  );
}

export function RuleEditor({ rule, isNew, choices, channelSelect, imageUpload, channelName, onSave, onCancel }: {
  rule: StoredRule; isNew: boolean; choices: RuleChoices | null;
  channelSelect: (value: string | null, onChange: (v: string | null) => void) => React.ReactNode;
  imageUpload: (onUploaded: (url: string) => void) => React.ReactNode;
  channelName: (id: string | null) => string;
  onSave: (rule: StoredRule) => Promise<string | null>;
  onCancel: () => void;
}) {
  const bizZone = useBusinessLocale().timeZone;   // windows run in the business's own time zone
  const [form, setForm] = useState<RuleForm>(() => ruleToForm(rule, null));
  const [tpl, setTpl] = useState<TemplateLite | undefined>(undefined);
  const [nameTouched, setNameTouched] = useState(!isNew);
  const [eventTyping, setEventTyping] = useState(false);
  const [typingChecks, setTypingChecks] = useState<Set<number>>(new Set());
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const patch = (p: Partial<RuleForm>) => setForm(f => ({ ...f, ...p }));

  // The chosen template's text, and its blanks sized to it.
  useEffect(() => {
    let live = true;
    if (!form.templateName) { setTpl(undefined); return; }
    void templatesFor(form.channelId).then(list => {
      if (!live) return;
      const t = list.find(x => x.name === form.templateName && x.language === form.languageCode) ?? list.find(x => x.name === form.templateName);
      setTpl(t);
      if (t) setForm(f => ({ ...f, slots: fitSlots(f.slots, templatePlaceholders(bodyOf(t)).length) }));
    });
    return () => { live = false; };
  }, [form.channelId, form.templateName, form.languageCode]);

  const events = useMemo(() => choices?.events ?? [], [choices]);
  const ev = events.find(e => e.key === form.eventKey);
  const fields = ev?.fields ?? [];
  const attrs = choices?.contactAttributes ?? [];
  const eventLabel = (k: string) => events.find(e => e.key === k)?.label ?? humanize(k);
  const fieldLabel = (f: string) => fields.find(x => x.name === f)?.label ?? humanize(f);
  const tokens = templatePlaceholders(bodyOf(tpl));
  const header = headerOf(tpl);
  const showImage = header === "IMAGE" || form.image.mode !== "none";
  const suggestedName = form.eventKey && form.templateName ? `${eventLabel(form.eventKey)} → ${form.templateName}` : "";
  const summary = describeRule(form, { event: eventLabel, field: fieldLabel, channel: channelName(form.channelId), zone: tzLabel(bizZone) });
  const occasion = form.timing.mode === "before_field" || form.timing.mode === "after_field" ? form.timing.field
    : form.image.mode === "creative" ? form.image.field : "";

  async function save() {
    const f = !nameTouched && !form.name.trim() && suggestedName ? { ...form, name: suggestedName } : form;
    const problem = formProblem(f, isNew, tpl ? tokens.length : null);
    if (problem) { setMsg(problem); return; }
    setSaving(true); setMsg(null);
    const err = await onSave(formToRule(f));
    setSaving(false);
    if (err) setMsg(err);
  }

  // ── Conditions ──
  const setCond = (i: number, p: Partial<UiCond>) => patch({ conditions: form.conditions.map((c, j) => (j === i ? { ...c, ...p } : c)) });
  const condTarget = (c: UiCond) => `${c.source}:${c.key}`;

  // ── Template blanks ──
  const slotValue = (s: SlotPick) => s.kind === "event" ? `event:${s.field}` : s.kind === "contact" ? `contact:${s.key}` : s.kind;
  function setSlot(i: number, v: string, current: SlotPick) {
    let next: SlotPick;
    if (v === "name" || v === "phone" || v === "email") next = { kind: v };
    else if (v.startsWith("event:")) next = { kind: "event", field: v.slice(6) === OTHER ? "" : v.slice(6) };
    else if (v.startsWith("contact:")) next = { kind: "contact", key: v.slice(8) };
    else if (v === "custom") next = current.kind === "custom" ? current : { kind: "custom", raw: "" };
    else next = { kind: "fixed", text: current.kind === "fixed" ? current.text : "" };
    patch({ slots: form.slots.map((s, j) => (j === i ? next : s)) });
  }

  const timingMode = form.timing.mode;
  const setTiming = (t: Timing) => patch({ timing: t });
  const tv = form.timing.mode === "now" ? { value: 1, unit: "minutes" as Unit } : { value: form.timing.value, unit: form.timing.unit };

  return (
    <section className="space-y-5">
      <div>
        <p className={label}>Name</p>
        <input className={`${inp} w-full`} placeholder={suggestedName || "e.g. Order placed → confirmation"} value={form.name}
          onChange={e => { setNameTouched(true); patch({ name: e.target.value }); }} />
      </div>

      {/* WHEN */}
      <div>
        <p className={label}>When this happens</p>
        <div className="flex gap-1.5 flex-wrap">
          <select className={`${inp} flex-1 min-w-[220px]`} aria-label="Event"
            value={eventTyping || (form.eventKey && !ev) ? OTHER : form.eventKey}
            onChange={e => { if (e.target.value === OTHER) { setEventTyping(true); patch({ eventKey: "" }); } else { setEventTyping(false); patch({ eventKey: e.target.value }); } }}>
            <option value="">{choices ? "Choose what happens…" : "Loading events…"}</option>
            {(["seen", "rule", "integration"] as const).map(src => {
              const list = events.filter(e => e.source === src);
              if (!list.length) return null;
              const title = src === "seen" ? "Received recently" : src === "rule" ? "Used by your rules" : "From your connected tools";
              return <optgroup key={src} label={title}>{list.map(e => <option key={e.key} value={e.key}>{e.label} · {e.key}</option>)}</optgroup>;
            })}
            <option value={OTHER}>Another event… (type its name)</option>
          </select>
          {(eventTyping || (form.eventKey && !ev)) && (
            <input className={`${inp} w-56 font-mono`} placeholder="event_name" value={form.eventKey}
              onChange={e => patch({ eventKey: e.target.value.toLowerCase().replace(/[^a-z0-9_.-]/g, "_") })} />
          )}
        </div>
        {(eventTyping || (form.eventKey && !ev)) && <p className="text-[11px] text-slate-500 mt-1">The exact name your system sends. Once it arrives, it appears in this list with its fields.</p>}
      </div>

      {/* ONLY IF */}
      <div className="space-y-2">
        <p className={label}>Only if <span className="font-normal normal-case">(optional, all must be true)</span></p>
        {form.conditions.map((c, i) => {
          const field = c.source === "payload" ? fields.find(f => f.name === c.key) : undefined;
          const dateLike = field?.kind === "datetime" || c.op === "in_future";
          const ops = (Object.keys(OP_LABELS) as UiCond["op"][]).filter(o => (o === "in_future" ? dateLike : true));
          const target = condTarget(c);
          const listed = c.source === "payload" ? fields.map(f => f.name) : c.source === "contact_attr" ? attrs : ["name", "email", "source"];
          const typingThis = c.source !== "contact_tag" && showFieldInput(typingChecks.has(i), c.key, listed);
          const known = !typingThis;
          return (
            <div key={i} className="flex items-center gap-1.5 flex-wrap">
              <select className={`${inp} min-w-[200px]`} aria-label="What to check"
                value={c.source === "contact_tag" ? "contact_tag:" : known ? (c.key ? target : "payload:") : `${c.source}:${OTHER}`}
                onChange={e => {
                  const [src, ...rest] = e.target.value.split(":");
                  const key = rest.join(":");
                  setTypingChecks(t => { const n = new Set(t); if (key === OTHER) n.add(i); else n.delete(i); return n; });
                  setCond(i, { source: src as UiCond["source"], key: key === OTHER ? "" : key, ...(src === "contact_tag" ? { op: "exists" as const } : {}) });
                }}>
                <option value="payload:">Choose what to check…</option>
                <optgroup label="From the event">
                  {fields.map(f => <option key={f.name} value={`payload:${f.name}`}>{f.label}{f.kind ? ` (${KIND_LABEL[f.kind]})` : ""}</option>)}
                  <option value={`payload:${OTHER}`}>Another event field…</option>
                </optgroup>
                <optgroup label="About the person">
                  <option value="contact_field:name">Their name</option>
                  <option value="contact_field:email">Their email</option>
                  <option value="contact_field:source">Where they came from</option>
                  {attrs.map(a => <option key={a} value={`contact_attr:${a}`}>{humanize(a)}</option>)}
                  <option value={`contact_attr:${OTHER}`}>Another contact detail…</option>
                  <option value="contact_tag:">They have a tag…</option>
                </optgroup>
              </select>
              {(!known || c.source === "contact_tag") && (
                <input className={`${inp} w-40 font-mono`} placeholder={c.source === "contact_tag" ? "tag" : "field_name"} value={c.key}
                  onChange={e => setCond(i, { key: e.target.value })} />
              )}
              {c.source !== "contact_tag" && (
                <select className={inp} value={c.op} onChange={e => setCond(i, { op: e.target.value as UiCond["op"] })} aria-label="Condition">
                  {ops.map(o => <option key={o} value={o}>{OP_LABELS[o]}</option>)}
                </select>
              )}
              {c.op !== "exists" && c.op !== "in_future" && c.source !== "contact_tag" && (
                <input className={`${inp} flex-1 min-w-[120px]`} placeholder="value" value={c.value} onChange={e => setCond(i, { value: e.target.value })} />
              )}
              <button onClick={() => { setTypingChecks(new Set()); patch({ conditions: form.conditions.filter((_, j) => j !== i) }); }} aria-label="Remove this check"
                className="p-1 text-slate-300 hover:text-red-500"><X className="w-4 h-4" /></button>
            </div>
          );
        })}
        <button onClick={() => patch({ conditions: [...form.conditions, { source: "payload", key: "", op: "exists", value: "" }] })}
          className="text-xs font-semibold text-brand-dark flex items-center gap-1 hover:underline"><Plus className="w-3.5 h-3.5" /> Add a check</button>
      </div>

      {/* SEND */}
      <div className="space-y-2">
        <p className={label}>Send this message</p>
        <div className="grid grid-cols-1 sm:grid-cols-[14rem_1fr] gap-2">
          {channelSelect(form.channelId, v => patch({ channelId: v }))}
          <TemplateSelect channelId={form.channelId} name={form.templateName} language={form.languageCode} className={`${inp} w-full`}
            onChange={t => patch({ templateName: t.name, languageCode: t.language || form.languageCode })} />
        </div>
        {tpl && bodyOf(tpl) && <p className="text-xs text-slate-600 bg-canvas border border-line rounded-lg p-3 whitespace-pre-wrap">{bodyOf(tpl)}</p>}
        {form.slots.map((s, i) => (
          <div key={i} className="flex items-center gap-1.5 flex-wrap">
            <span className="text-xs font-mono text-slate-500 w-24 shrink-0">{i < tokens.length ? `{{${tokens[i]}}}` : "(extra)"} →</span>
            <select className={`${inp} min-w-[200px]`} aria-label={`Value for blank ${i + 1}`}
              value={s.kind === "event" && !fields.some(f => f.name === s.field) ? `event:${OTHER}` : s.kind === "contact" && !attrs.includes(s.key) ? "contact:" + s.key : slotValue(s)}
              onChange={e => setSlot(i, e.target.value, s)}>
              <optgroup label="About the person">
                <option value="name">Their name</option>
                <option value="phone">Their phone</option>
                <option value="email">Their email</option>
                {attrs.map(a => <option key={a} value={`contact:${a}`}>{humanize(a)}</option>)}
                {s.kind === "contact" && !attrs.includes(s.key) && <option value={`contact:${s.key}`}>{humanize(s.key)}</option>}
              </optgroup>
              <optgroup label="From the event">
                {fields.map(f => <option key={f.name} value={`event:${f.name}`}>{f.label}{f.kind ? ` (${KIND_LABEL[f.kind]})` : ""}</option>)}
                <option value={`event:${OTHER}`}>Another event field…</option>
              </optgroup>
              <option value="fixed">Fixed text…</option>
              <option value="custom">Custom (advanced)</option>
            </select>
            {s.kind === "event" && !fields.some(f => f.name === s.field) && (
              <input className={`${inp} w-40 font-mono`} placeholder="field_name" value={s.field}
                onChange={e => patch({ slots: form.slots.map((x, j) => (j === i ? { kind: "event", field: e.target.value.replace(/[^A-Za-z0-9_.]/g, "_") } : x)) })} />
            )}
            {s.kind === "fixed" && (
              <input className={`${inp} flex-1 min-w-[160px]`} placeholder="the same text for everyone" value={s.text}
                onChange={e => patch({ slots: form.slots.map((x, j) => (j === i ? { kind: "fixed", text: e.target.value } : x)) })} />
            )}
            {s.kind === "custom" && (
              <input className={`${inp} flex-1 min-w-[160px] font-mono`} value={s.raw}
                onChange={e => patch({ slots: form.slots.map((x, j) => (j === i ? { kind: "custom", raw: e.target.value } : x)) })} />
            )}
          </div>
        ))}
        {form.templateName && tpl && tokens.length === 0 && <p className="text-[11px] text-slate-500">This template has no blanks to fill.</p>}
      </div>

      {/* IMAGE */}
      {showImage && (
        <div className="space-y-1.5">
          <p className={label}>Image at the top</p>
          <div className="flex gap-1.5 items-center flex-wrap">
            <select className={inp} aria-label="Image" value={form.image.mode}
              onChange={e => patch({ image: e.target.value === "fixed" ? { mode: "fixed", url: form.image.mode === "fixed" ? form.image.url : "" }
                : e.target.value === "creative" ? { mode: "creative", set: form.image.mode === "creative" ? form.image.set : "", field: form.image.mode === "creative" ? form.image.field : "" }
                : { mode: "none" } })}>
              <option value="none">No image</option>
              <option value="fixed">The same image every time</option>
              <option value="creative">From campaign images</option>
            </select>
            {form.image.mode === "fixed" && (<>
              <input className={`${inp} flex-1 min-w-[200px]`} placeholder="https://… image link" value={form.image.url}
                onChange={e => patch({ image: { mode: "fixed", url: e.target.value } })} />
              {imageUpload(url => patch({ image: { mode: "fixed", url } }))}
            </>)}
          </div>
          {form.image.mode === "creative" && (() => {
            const img = form.image;
            return (
              <div className="flex gap-1.5 items-center flex-wrap text-sm text-ink-700">
                Campaign <input className={`${inp} w-40 font-mono`} placeholder="campaign name" value={img.set}
                  onChange={e => patch({ image: { ...img, set: e.target.value.toLowerCase() } })} />
                which round:
                <FieldSelect value={img.field} fields={fields} placeholder="Which field says which round…"
                  onChange={v => patch({ image: { ...img, field: v } })} />
              </div>
            );
          })()}
          {header === "IMAGE" && form.image.mode === "none" && <p className="text-[11px] text-amber-700">This template needs an image, or the message will not be sent.</p>}
        </div>
      )}

      {/* TIMING + REPEAT */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <p className={label}>When to send</p>
          <div className="flex gap-1.5 items-center flex-wrap">
            <select className={inp} aria-label="When to send" value={timingMode}
              onChange={e => {
                const m = e.target.value as Timing["mode"];
                if (m === "now") setTiming({ mode: "now" });
                else if (m === "after_event") setTiming({ mode: "after_event", ...tv });
                else setTiming({ mode: m, field: form.timing.mode === "before_field" || form.timing.mode === "after_field" ? form.timing.field : "", ...tv });
              }}>
              <option value="now">Right away</option>
              <option value="after_event">Some time after it happens</option>
              <option value="before_field">Before a date or time in the event</option>
              <option value="after_field">After a date or time in the event</option>
            </select>
            {form.timing.mode !== "now" && (() => {
              const t = form.timing;
              return (<>
                <input type="number" min={0} className={`${inp} w-20`} value={t.value} aria-label="How long"
                  onChange={e => setTiming({ ...t, value: Math.max(0, parseInt(e.target.value || "0", 10)) })} />
                <select className={inp} value={t.unit} aria-label="Unit" onChange={e => setTiming({ ...t, unit: e.target.value as Unit })}>
                  <option value="minutes">minutes</option><option value="hours">hours</option><option value="days">days</option>
                </select>
                {(t.mode === "before_field" || t.mode === "after_field") && (
                  <FieldSelect value={t.field} fields={fields} onlyKinds={["datetime"]} placeholder="Which date or time…"
                    onChange={v => setTiming({ ...t, field: v })} />
                )}
              </>);
            })()}
          </div>
        </div>
        <div>
          <p className={label}>How often per person</p>
          <div className="flex gap-1.5 items-center flex-wrap">
            <select className={inp} aria-label="How often" value={form.repeat.preset}
              onChange={e => patch({ repeat: e.target.value === "custom" ? { preset: "custom", hours: form.repeat.preset === "custom" ? form.repeat.hours : 12 } : { preset: e.target.value as Exclude<Repeat["preset"], "custom"> } as Repeat })}>
              <option value="every">Every time it happens</option>
              <option value="day">At most once a day</option>
              <option value="3days">At most once every 3 days</option>
              <option value="week">At most once a week</option>
              <option value="custom">At most once every … hours</option>
            </select>
            {form.repeat.preset === "custom" && (
              <input type="number" min={1} className={`${inp} w-20`} value={form.repeat.hours} aria-label="Hours"
                onChange={e => patch({ repeat: { preset: "custom", hours: Math.max(1, parseInt(e.target.value || "1", 10)) } })} />
            )}
          </div>
          {form.repeat.preset !== "every" && (
            <p className="text-[11px] text-slate-500 mt-1">{occasion
              ? `Counted per person for each ${fieldLabel(occasion)}: a new one gets its own message.`
              : "Counted per person."}</p>
          )}
        </div>
      </div>

      {/* MORE */}
      <details className="rounded-lg border border-line p-3">
        <summary className="text-xs font-bold text-slate-500 cursor-pointer">More options</summary>
        <div className="space-y-3 pt-3">
          <div className="flex gap-1.5 items-center flex-wrap text-sm text-ink-700">
            <select className={inp} aria-label="Send hours" value={form.window ? "between" : "any"}
              onChange={e => patch({ window: e.target.value === "any" ? null : { start: 9, end: 21 } })}>
              <option value="any">Send at any hour</option>
              <option value="between">Only send between…</option>
            </select>
            {form.window && (() => {
              const w = form.window;
              return (<>
                <select className={inp} value={w.start} aria-label="From" onChange={e => patch({ window: { ...w, start: Number(e.target.value) } })}>
                  {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
                </select>
                and
                <select className={inp} value={w.end} aria-label="Until" onChange={e => patch({ window: { ...w, end: Number(e.target.value) } })}>
                  {Array.from({ length: 24 }, (_, h) => h + 1).map(h => <option key={h} value={h}>{hourLabel(h)}</option>)}
                </select>
                {tzLabel(bizZone)}
              </>);
            })()}
          </div>
          <label className="flex items-center gap-2 text-sm text-ink-700 cursor-pointer">
            <input type="checkbox" checked={form.recheck} onChange={e => patch({ recheck: e.target.checked })} />
            Just before sending, check these conditions still hold, and cancel it if not
          </label>
        </div>
      </details>

      <p className="text-sm text-brand-dark bg-brand-green/10 border border-brand-green/30 rounded-lg px-3 py-2"><b>In plain words:</b> {summary}</p>

      {msg && <p className="text-xs text-red-600 font-semibold">{msg}</p>}
      <div className="flex gap-2">
        <button onClick={save} disabled={saving} className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-60">
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} Save rule
        </button>
        <button onClick={onCancel} className="px-3 py-2 text-sm font-semibold text-slate-400 hover:text-slate-600">Cancel</button>
      </div>
    </section>
  );
}
