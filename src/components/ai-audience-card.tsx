"use client";
// Settings → Automation → "Who the AI answers" (lib/aiaudience.ts).
//
// A business lists rules — who each is for, and whether the AI answers them
// (as which agent, from which knowledge, with hand-offs going to whom) or
// leaves them to the team — plus what happens to everyone else. Off by
// default, which is exactly the old behaviour. Editors open in a side panel
// (overlays-not-inline); removing a rule and switching the rules on confirm
// through the shared dialog. Plain words throughout: no CRM jargon beyond the
// field names the business's own CRM uses.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Plus, Pencil, Trash2, ArrowUp, ArrowDown, Search, X } from "lucide-react";
import { Drawer, Modal } from "@/components/overlay";
import { useConfirm } from "@/components/confirm-dialog";
import { getJson, postJson, apiErrorText } from "@/lib/apicall";
import { describeRule, CRM_PREFIX, type AiAudience, type AiAudienceRule, type AiReply } from "@/lib/aiaudience";
import type { AudienceRule } from "@/lib/seqaudience";

const inp = "border border-line rounded-control px-3 py-2 text-sm bg-white text-ink-900 placeholder:text-ink-400";
const label = "block text-[11px] font-bold text-slate-400 uppercase mb-1";

interface CrmField { name: string; label: string; options: string[] }
interface Ctx {
  audience: AiAudience;
  handoff: { enabled: boolean };
  disclosure: { enabled: boolean; text: string | null; defaults: Record<"en" | "ar" | "hi", string> };
  aiOn: boolean;
  agents: { id: string; name: string; active: boolean }[];
  crm: { connected: boolean; ready: boolean; fields: CrmField[] };
}
interface Check {
  answer: boolean; rule: number | null; agentId: string | null; kbTag: string | null; handoffTo: string | null; skippedForCrm: number;
  crm: { needed: boolean; source: string | null; why: string | null; records: Record<string, string>[] };
}

// ── Conditions as rows (the editor) ↔ an audience rule (what is stored) ──────
type Kind = "crm" | "detail" | "tag";
interface Row { kind: Kind; field: string; op: "is" | "isnot"; values: string[] }

function toRows(who: AudienceRule): Row[] {
  const rows: Row[] = [];
  const attr = (m: Record<string, string[]> | undefined, op: Row["op"]) => {
    for (const [k, values] of Object.entries(m ?? {})) {
      rows.push(k.startsWith(CRM_PREFIX) ? { kind: "crm", field: k.slice(CRM_PREFIX.length), op, values } : { kind: "detail", field: k, op, values });
    }
  };
  attr(who.attrIn, "is"); attr(who.attrNotIn, "isnot");
  if (who.hasTag?.length) rows.push({ kind: "tag", field: "", op: "is", values: who.hasTag });
  if (who.lacksTag?.length) rows.push({ kind: "tag", field: "", op: "isnot", values: who.lacksTag });
  return rows;
}

function fromRows(rows: Row[]): AudienceRule {
  const who: AudienceRule = {};
  for (const r of rows) {
    const values = r.values.map(v => v.trim()).filter(Boolean);
    if (!values.length) continue;
    if (r.kind === "tag") {
      const k = r.op === "is" ? "hasTag" : "lacksTag";
      who[k] = [...new Set([...(who[k] ?? []), ...values])];
      continue;
    }
    if (!r.field.trim()) continue;
    const key = r.kind === "crm" ? `${CRM_PREFIX}${r.field.trim()}` : r.field.trim();
    const m = r.op === "is" ? (who.attrIn ??= {}) : (who.attrNotIn ??= {});
    m[key] = [...new Set([...(m[key] ?? []), ...values])];
  }
  return who;
}

const blankRule = (): AiAudienceRule => ({ id: "", who: {}, reply: "answer", agentId: null, kbTag: null, handoffTo: null });

export function AiAudienceCard({ isAdmin }: { isAdmin: boolean }) {
  const ask = useConfirm();
  const [ctx, setCtx] = useState<Ctx | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [kbTags, setKbTags] = useState<string[]>([]);
  const [editing, setEditing] = useState<{ index: number | null; rule: AiAudienceRule } | null>(null);
  const [checking, setChecking] = useState(false);
  const [wording, setWording] = useState<string | null>(null);   // the AI-line editor, when open

  const load = useCallback(() => {
    getJson<Ctx>("/api/admin/ai-audience").then(d => { setCtx(d); setLoadError(null); }).catch(e => setLoadError(apiErrorText(e)));
  }, []);
  useEffect(() => {
    if (!isAdmin) return;
    load();
    // Knowledge topics live on the documents (same derivation as the numbers editor).
    fetch("/api/admin/kb").then(r => r.json())
      .then(d => setKbTags([...new Set(((d.documents ?? []) as { tag?: string | null }[]).map(x => x.tag).filter((t): t is string => !!t))].sort()))
      .catch(() => {});
  }, [isAdmin, load]);

  const crmLabels = useMemo(() => Object.fromEntries((ctx?.crm.fields ?? []).map(f => [f.name, f.name === "ProspectStage" ? "CRM stage" : `CRM ${f.label}`])), [ctx]);
  const agentName = useCallback((id: string | null) => (id ? ctx?.agents.find(a => a.id === id)?.name ?? "an agent that no longer exists" : null), [ctx]);

  async function save(patch: { audience?: AiAudience; handoff?: { enabled: boolean }; disclosure?: { enabled: boolean; text: string | null } }): Promise<boolean> {
    setBusy(true); setMsg(null);
    try {
      const d = await postJson<Ctx>("/api/admin/ai-audience", patch);
      setCtx(d);
      return true;
    } catch (e) {
      setMsg(apiErrorText(e));
      return false;
    } finally { setBusy(false); }
  }

  if (!isAdmin) return null;
  if (!ctx) {
    return (
      <section className="bg-white rounded-card border border-line p-5">
        <p className="text-xs font-bold text-slate-400 uppercase">Who the AI answers</p>
        {loadError ? <p className="text-xs text-red-600 mt-1">{loadError}</p> : <Loader2 className="w-4 h-4 animate-spin text-slate-300 mt-2" />}
      </section>
    );
  }

  const a = ctx.audience;
  const setAudience = (next: AiAudience) => save({ audience: next });

  async function toggle() {
    if (!a.enabled) {
      if (!a.rules.length && a.everyoneElse === "answer") { setMsg("Add a rule first: with no rules and “everyone else” set to the AI, nothing would change."); return; }
      const ok = await ask({
        title: "Use these rules for the AI?", tone: "neutral", confirmLabel: "Turn on",
        message: ctx!.aiOn
          ? "From now on the AI only answers the people your rules pick. Everyone else is handled as you chose below."
          : "AI auto-replies are OFF, so nothing changes yet. When you turn them on, the AI will only answer the people these rules pick.",
        facts: [
          { label: "Rules", value: String(a.rules.length) },
          { label: "Everyone else", value: a.everyoneElse === "answer" ? "The AI answers" : "Left to your team" },
        ],
      });
      if (!ok) return;
    }
    await setAudience({ ...a, enabled: !a.enabled });
  }

  async function remove(i: number) {
    const ok = await ask({ title: "Remove this rule?", tone: "danger", confirmLabel: "Remove", message: describeRule(a.rules[i], crmLabels) });
    if (ok) await setAudience({ ...a, rules: a.rules.filter((_, j) => j !== i) });
  }

  async function move(i: number, by: -1 | 1) {
    const j = i + by;
    if (j < 0 || j >= a.rules.length) return;
    const rules = [...a.rules];
    [rules[i], rules[j]] = [rules[j], rules[i]];
    await setAudience({ ...a, rules });
  }

  const crmNote = !ctx.crm.connected
    ? "Connect LeadSquared (Integrations) to use CRM fields in rules."
    : !ctx.crm.ready ? "CRM fields can be used after a database update (migration 0138)." : null;

  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-bold text-slate-400 uppercase">Who the AI answers</p>
          <p className="text-xs text-slate-500 mt-0.5">
            Choose which people the AI replies to, by a CRM field, a contact detail or a tag. The first rule that fits a person decides.
            Chatbot flows, welcome messages and your team are not affected.
          </p>
        </div>
        <button onClick={toggle} disabled={busy}
          className={`px-3 py-1.5 rounded-full text-xs font-bold shrink-0 disabled:opacity-60 ${a.enabled ? "bg-brand-100 text-brand-700" : "bg-slate-100 text-slate-500"}`}>
          {a.enabled ? "ON" : "OFF"}
        </button>
      </div>

      <p className={`text-[11px] ${a.enabled ? "text-brand-700" : "text-slate-500"}`}>
        {!a.enabled ? "Off: the AI answers everyone (whenever AI auto-replies are on)."
          : `On: ${a.rules.length} rule${a.rules.length === 1 ? "" : "s"}. Everyone else: ${a.everyoneElse === "answer" ? "the AI answers" : "left to your team"}.`}
        {a.enabled && !ctx.aiOn && " AI auto-replies are OFF, so the AI is silent for everyone until you turn them on."}
      </p>

      {a.rules.length > 0 && (
        <ol className="space-y-2">
          {a.rules.map((r, i) => (
            <li key={r.id} className="border border-line rounded-control p-3 flex items-start gap-3">
              <span className="text-[11px] font-bold text-slate-400 mt-0.5">{i + 1}</span>
              <div className="flex-1 min-w-0 text-xs text-ink-900">
                <p><span className="text-slate-500">If </span>{describeRule(r, crmLabels)}</p>
                <p className="mt-0.5 text-slate-600">
                  {r.reply === "silent" ? "→ Left to your team (the AI stays silent)" : <>
                    → The AI answers{r.agentId ? <> as <b>{agentName(r.agentId)}</b></> : ""}{r.kbTag ? <> from <b>{r.kbTag}</b> knowledge</> : ""}
                    {r.handoffTo ? <>; hand-offs go to <b>{r.handoffTo}</b></> : ""}
                  </>}
                </p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button title="Move up" aria-label="Move up" disabled={busy || i === 0} onClick={() => move(i, -1)} className="p-1 text-slate-400 hover:text-ink-900 disabled:opacity-30"><ArrowUp className="w-3.5 h-3.5" /></button>
                <button title="Move down" aria-label="Move down" disabled={busy || i === a.rules.length - 1} onClick={() => move(i, 1)} className="p-1 text-slate-400 hover:text-ink-900 disabled:opacity-30"><ArrowDown className="w-3.5 h-3.5" /></button>
                <button title="Edit" aria-label="Edit rule" disabled={busy} onClick={() => setEditing({ index: i, rule: r })} className="p-1 text-slate-400 hover:text-ink-900"><Pencil className="w-3.5 h-3.5" /></button>
                <button title="Remove" aria-label="Remove rule" disabled={busy} onClick={() => remove(i)} className="p-1 text-slate-400 hover:text-red-600"><Trash2 className="w-3.5 h-3.5" /></button>
              </div>
            </li>
          ))}
        </ol>
      )}

      <div className="flex flex-wrap items-center gap-4 text-xs">
        <span className="font-bold text-slate-400 uppercase text-[11px]">Everyone else</span>
        {(["silent", "answer"] as AiReply[]).map(v => (
          <label key={v} className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="radio" name="ai-everyone-else" checked={a.everyoneElse === v} disabled={busy}
              onChange={() => setAudience({ ...a, everyoneElse: v })} />
            {v === "silent" ? "Left to your team" : "The AI answers"}
          </label>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        <button onClick={() => setEditing({ index: null, rule: blankRule() })} disabled={busy || a.rules.length >= 20}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-control border border-line text-xs font-bold text-ink-900 hover:bg-slate-50 disabled:opacity-50">
          <Plus className="w-3.5 h-3.5" /> Add a rule
        </button>
        <button onClick={() => setChecking(true)} disabled={busy}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-control border border-line text-xs font-bold text-ink-900 hover:bg-slate-50 disabled:opacity-50">
          <Search className="w-3.5 h-3.5" /> Check a number
        </button>
      </div>
      {crmNote && <p className="text-[11px] text-amber-700">{crmNote}</p>}

      <div className="border-t border-line pt-3 flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-bold text-ink-900">Tell the CRM when the AI hands a chat over</p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Creates a task in LeadSquared, due within the hour, for the rule&apos;s hand-off person or else the lead&apos;s owner.
            WhatsApp chats only, one task per hand-off.
          </p>
        </div>
        <button onClick={() => save({ handoff: { enabled: !ctx.handoff.enabled } })} disabled={busy || !ctx.crm.connected}
          title={ctx.crm.connected ? undefined : "Connect LeadSquared first"}
          className={`px-3 py-1.5 rounded-full text-xs font-bold shrink-0 disabled:opacity-60 ${ctx.handoff.enabled ? "bg-brand-100 text-brand-700" : "bg-slate-100 text-slate-500"}`}>
          {ctx.handoff.enabled ? "ON" : "OFF"}
        </button>
      </div>

      <div className="border-t border-line pt-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-bold text-ink-900">Say it&apos;s an AI in the first reply</p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Before the AI&apos;s first answer in a chat, people get one short line telling them they&apos;re talking to an AI and can ask for a person.
            Once per chat. Expected by AI and consumer laws in many countries, so it&apos;s on unless you turn it off.
          </p>
          <p className="text-[11px] text-ink-900 mt-1 break-words">&ldquo;{ctx.disclosure.text ?? ctx.disclosure.defaults.en}&rdquo;
            {!ctx.disclosure.text && <span className="text-slate-400"> (in Arabic or Hindi when the customer writes in it)</span>}
            {" "}<button onClick={() => setWording(ctx.disclosure.text ?? "")} disabled={busy} className="font-bold text-brand-700 hover:underline">Change wording</button>
          </p>
        </div>
        <button onClick={async () => {
          if (ctx.disclosure.enabled) {
            const ok = await ask({
              title: "Stop saying it's an AI?", tone: "caution", confirmLabel: "Turn off",
              message: "People will no longer be told up front that they're talking to an AI. They'll only find out if they ask. Many countries' AI and consumer rules expect this line, so keep it on unless you tell people another way.",
            });
            if (!ok) return;
          }
          await save({ disclosure: { enabled: !ctx.disclosure.enabled, text: ctx.disclosure.text } });
        }} disabled={busy}
          className={`px-3 py-1.5 rounded-full text-xs font-bold shrink-0 disabled:opacity-60 ${ctx.disclosure.enabled ? "bg-brand-100 text-brand-700" : "bg-slate-100 text-slate-500"}`}>
          {ctx.disclosure.enabled ? "ON" : "OFF"}
        </button>
      </div>

      {msg && <p className="text-xs text-red-600">{msg}</p>}

      <Modal open={wording !== null} onClose={() => setWording(null)} size="sm" title="The line that says it's an AI"
        subtitle="Sent once, before the AI's first answer in a chat. It has to say it's an AI. Leave it empty to use ours, in the customer's language.">
        {wording !== null && (
          <div className="space-y-3">
            <textarea className={`${inp} w-full`} rows={3} maxLength={200} value={wording} placeholder={ctx.disclosure.defaults.en}
              onChange={e => setWording(e.target.value)} />
            <p className="text-[11px] text-slate-500">{200 - wording.length} characters left. Your own wording is sent as written, whatever language the customer uses.</p>
            {msg && <p className="text-xs text-red-600">{msg}</p>}
            <div className="flex justify-end gap-2">
              <button onClick={() => setWording(null)} className="px-4 py-2 rounded-control border border-line text-sm font-bold text-ink-900">Cancel</button>
              <button disabled={busy} onClick={async () => { if (await save({ disclosure: { enabled: ctx.disclosure.enabled, text: wording.trim() || null } })) setWording(null); }}
                className="px-4 py-2 rounded-control bg-ink-900 text-white text-sm font-bold disabled:opacity-60">{busy ? "Saving…" : "Save"}</button>
            </div>
          </div>
        )}
      </Modal>

      <Drawer open={!!editing} onClose={() => setEditing(null)} title={editing?.index === null ? "Add a rule" : `Edit rule ${(editing?.index ?? 0) + 1}`}
        subtitle="Who this rule is for, and what the AI does for them.">
        {editing && (<RuleEditor key={editing.rule.id || "new"} initial={editing.rule} ctx={ctx} kbTags={kbTags} busy={busy}
          onCancel={() => setEditing(null)}
          onSave={async rule => {
            const rules = editing.index === null ? [...a.rules, rule] : a.rules.map((r, j) => (j === editing.index ? rule : r));
            if (await save({ audience: { ...a, rules } })) setEditing(null);
          }} />)}
      </Drawer>

      <Modal open={checking} onClose={() => setChecking(false)} title="Check a number" subtitle="What would the AI do for this person? Uses your rules as if they were switched on.">
        {checking && <NumberCheck ctx={ctx} crmLabels={crmLabels} agentName={agentName} />}
      </Modal>
    </section>
  );
}

function RuleEditor({ initial, ctx, kbTags, busy, onCancel, onSave }: {
  initial: AiAudienceRule; ctx: Ctx; kbTags: string[]; busy: boolean;
  onCancel: () => void; onSave: (r: AiAudienceRule) => void;
}) {
  const crmUsable = ctx.crm.connected && ctx.crm.ready;
  const [rows, setRows] = useState<Row[]>(() => {
    const r = toRows(initial.who);
    return r.length ? r : [{ kind: crmUsable ? "crm" : "tag", field: crmUsable ? "ProspectStage" : "", op: "is", values: [] }];
  });
  const [reply, setReply] = useState<AiReply>(initial.reply);
  const [agentId, setAgentId] = useState(initial.agentId ?? "");
  const [kbTag, setKbTag] = useState(initial.kbTag ?? "");
  const [handoffTo, setHandoffTo] = useState(initial.handoffTo ?? "");
  const [err, setErr] = useState<string | null>(null);

  const setRow = (i: number, patch: Partial<Row>) => setRows(rs => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const fieldInfo = (name: string) => ctx.crm.fields.find(f => f.name === name);

  function submit() {
    const who = fromRows(rows);
    if (!Object.keys(who).length) { setErr("Say who this rule is for: pick a field and at least one value."); return; }
    setErr(null);
    onSave({ ...initial, who, reply, agentId: reply === "answer" ? agentId || null : null, kbTag: reply === "answer" ? kbTag || null : null, handoffTo: reply === "answer" ? handoffTo.trim().toLowerCase() || null : null });
  }

  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <p className={label}>Who is this rule for?</p>
        {rows.map((r, i) => {
          const info = r.kind === "crm" ? fieldInfo(r.field) : undefined;
          return (
            <div key={i} className="border border-line rounded-control p-3 space-y-2">
              <div className="flex flex-wrap gap-2 items-center">
                <select className={inp} value={r.kind} onChange={e => setRow(i, { kind: e.target.value as Kind, field: e.target.value === "crm" ? "ProspectStage" : "", values: [] })}>
                  {crmUsable && <option value="crm">CRM field</option>}
                  <option value="detail">Contact detail</option>
                  <option value="tag">Tag</option>
                </select>
                {r.kind === "crm" && (ctx.crm.fields.length ? (
                  <select className={`${inp} max-w-[14rem]`} value={r.field} onChange={e => setRow(i, { field: e.target.value, values: [] })}>
                    {ctx.crm.fields.map(f => <option key={f.name} value={f.name}>{f.name === "ProspectStage" ? "CRM stage" : f.label}</option>)}
                  </select>
                ) : <input className={inp} placeholder="CRM field name" value={r.field} onChange={e => setRow(i, { field: e.target.value })} />)}
                {r.kind === "detail" && <input className={inp} placeholder="Detail name, e.g. city" value={r.field} onChange={e => setRow(i, { field: e.target.value })} />}
                <select className={inp} value={r.op} onChange={e => setRow(i, { op: e.target.value as Row["op"] })}>
                  <option value="is">{r.kind === "tag" ? "has" : "is"}</option>
                  <option value="isnot">{r.kind === "tag" ? "doesn't have" : "is not"}</option>
                </select>
                {rows.length > 1 && (
                  <button aria-label="Remove condition" title="Remove condition" onClick={() => setRows(rs => rs.filter((_, j) => j !== i))} className="p-1 text-slate-400 hover:text-red-600"><X className="w-4 h-4" /></button>
                )}
              </div>
              {info?.options.length ? (
                <div className="max-h-44 overflow-y-auto border border-line rounded-control p-2 grid grid-cols-2 gap-1">
                  {info.options.map(o => (
                    <label key={o} className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                      <input type="checkbox" checked={r.values.includes(o)}
                        onChange={e => setRow(i, { values: e.target.checked ? [...r.values, o] : r.values.filter(v => v !== o) })} />
                      {o}
                    </label>
                  ))}
                </div>
              ) : (
                <input className={`${inp} w-full`} placeholder={r.kind === "tag" ? "Tags, separated by commas" : "Values, separated by commas"}
                  value={r.values.join(", ")} onChange={e => setRow(i, { values: e.target.value.split(",").map(v => v.trimStart()) })} />
              )}
            </div>
          );
        })}
        <button onClick={() => setRows(rs => [...rs, { kind: "tag", field: "", op: "is", values: [] }])} className="text-xs font-bold text-brand-700 hover:underline">
          + Add another condition (all must fit)
        </button>
        {!crmUsable && <p className="text-[11px] text-amber-700">{!ctx.crm.connected ? "Connect LeadSquared to use CRM fields." : "CRM fields can be used after a database update (migration 0138)."}</p>}
        <p className="text-[11px] text-slate-500">CRM fields are read from LeadSquared for the person&apos;s verified WhatsApp number. Contact details and tags can be filled in by flows, so use CRM fields for anything that decides who gets the AI.</p>
      </div>

      <div className="space-y-2">
        <p className={label}>What should the AI do for them?</p>
        {(["answer", "silent"] as AiReply[]).map(v => (
          <label key={v} className="flex items-center gap-2 text-sm cursor-pointer">
            <input type="radio" name="ai-rule-reply" checked={reply === v} onChange={() => setReply(v)} />
            {v === "answer" ? "The AI answers them" : "Leave them to your team (the AI stays silent)"}
          </label>
        ))}
      </div>

      {reply === "answer" && (
        <div className="space-y-3">
          <label className="block">
            <span className={label}>Answer as</span>
            <select className={`${inp} w-full`} value={agentId} onChange={e => setAgentId(e.target.value)}>
              <option value="">The usual agent for the chat</option>
              {ctx.agents.map(ag => <option key={ag.id} value={ag.id}>{ag.name}{ag.active ? " (active)" : ""}</option>)}
            </select>
          </label>
          <label className="block">
            <span className={label}>Answer from</span>
            <select className={`${inp} w-full`} value={kbTag} onChange={e => setKbTag(e.target.value)}>
              <option value="">The usual knowledge</option>
              {kbTags.map(t => <option key={t} value={t}>Knowledge: {t}</option>)}
              {kbTag && !kbTags.includes(kbTag) && <option value={kbTag}>Knowledge: {kbTag}</option>}
            </select>
          </label>
          <label className="block">
            <span className={label}>Hand-offs go to (optional)</span>
            <input className={`${inp} w-full`} type="email" placeholder="Email of a LeadSquared user" value={handoffTo} onChange={e => setHandoffTo(e.target.value)} />
            <span className="text-[11px] text-slate-500">Used when &ldquo;Tell the CRM when the AI hands a chat over&rdquo; is on. Empty means the lead&apos;s owner.</span>
          </label>
        </div>
      )}

      {err && <p className="text-xs text-red-600">{err}</p>}
      <div className="flex justify-end gap-2 pt-2">
        <button onClick={onCancel} className="px-4 py-2 rounded-control border border-line text-sm font-bold text-ink-900">Cancel</button>
        <button onClick={submit} disabled={busy} className="px-4 py-2 rounded-control bg-ink-900 text-white text-sm font-bold disabled:opacity-60">
          {busy ? "Saving…" : "Save rule"}
        </button>
      </div>
    </div>
  );
}

function NumberCheck({ ctx, crmLabels, agentName }: { ctx: Ctx; crmLabels: Record<string, string>; agentName: (id: string | null) => string | null }) {
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Check | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function run() {
    setBusy(true); setErr(null); setRes(null);
    try {
      const d = await postJson<{ result: Check }>("/api/admin/ai-audience", { check: phone });
      setRes(d.result);
    } catch (e) { setErr(apiErrorText(e)); } finally { setBusy(false); }
  }

  const rule = res?.rule ? ctx.audience.rules[res.rule - 1] : null;
  const crmWhy: Record<string, string> = {
    no_crm: "LeadSquared isn't connected.", unreachable: "LeadSquared couldn't be reached just now.",
    no_phone: "That isn't a phone number LeadSquared can look up.", no_business: "No business was in context.",
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        <input className={`${inp} flex-1`} inputMode="tel" placeholder="Phone with country code, e.g. 9198…" value={phone}
          onChange={e => setPhone(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && phone.trim()) run(); }} />
        <button onClick={run} disabled={busy || !phone.trim()} className="px-4 py-2 rounded-control bg-ink-900 text-white text-sm font-bold disabled:opacity-60">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : "Check"}
        </button>
      </div>
      {err && <p className="text-xs text-red-600">{err}</p>}
      {res && (
        <div className="space-y-2 text-sm">
          <p className={`font-bold ${res.answer ? "text-brand-700" : "text-ink-900"}`}>
            {res.answer ? "The AI would answer" : "Left to your team: the AI would stay silent"}
          </p>
          <p className="text-xs text-slate-600">
            {rule ? <>Because of rule {res.rule}: {describeRule(rule, crmLabels)}.</> : "No rule fits, so “everyone else” decides."}
            {res.answer && res.agentId ? <> As <b>{agentName(res.agentId)}</b>.</> : ""}
            {res.answer && res.kbTag ? <> From <b>{res.kbTag}</b> knowledge.</> : ""}
          </p>
          {res.skippedForCrm > 0 && <p className="text-xs text-amber-700">{res.skippedForCrm} rule{res.skippedForCrm === 1 ? "" : "s"} skipped: {crmWhy[res.crm.why ?? ""] ?? "the CRM couldn't be read."} People are never guessed into a rule.</p>}
          {res.crm.needed && res.crm.source !== "none" && (
            <div className="text-xs text-slate-600">
              <p className="font-bold text-slate-400 uppercase text-[11px] mb-1">LeadSquared</p>
              {res.crm.records.length === 0 ? <p>No record for this number.</p> : res.crm.records.map((r, i) => (
                <p key={i}>{res.crm.records.length > 1 ? `Record ${i + 1}: ` : ""}{Object.entries(r).map(([k, v]) => `${crmLabels[k] ?? k}: ${v}`).join(" · ")}</p>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
