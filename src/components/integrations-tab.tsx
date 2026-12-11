"use client";

// Integrations: a business connects the tools it already runs on — its store,
// payment gateway, booking page, lead sources — and decides what each event
// should say on WhatsApp.
//
// Two halves per tool. "Connect" is the tool's side: credentials, the webhook
// URL to paste, and where in the tool it goes. "Messages" is the business's
// side: for each event (order placed, payment failed, booking made) which
// approved template goes out, filled with the event's details. Messages are
// ordinary API rules (src/lib/apirules.ts), so they run, cap, delay and report
// exactly as the rules in Broadcast → API do.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Plug, Search, Check, Copy, Loader2, Plus, Trash2, ExternalLink, Pause, Play, AlertTriangle, CircleCheck, Clock, Send,
} from "lucide-react";
import { useConfirm } from "@/components/confirm-dialog";
import { Drawer } from "@/components/overlay";
import { templatePlaceholders, paramCount, isNamedFormat } from "@/lib/template-params";
import {
  CATALOG, CATEGORY_LABELS, OUTBOUND_EVENTS, type CatalogEntry, type CatalogEvent, type IntegrationCategory,
} from "@/lib/integrations/catalog";

const inp = "border border-line rounded-control px-3 py-2 text-sm bg-white text-ink-900 placeholder:text-ink-400";

type Connection = {
  id: string; kind: string; status: "connected" | "paused"; config: Record<string, string>;
  lastEventAt: string | null; lastEventKey: string | null; lastError: string | null; lastErrorAt: string | null;
  createdAt: string; webhookUrl: string; generated: { key: string; value: string } | null; storedSecrets: string[];
  events: { id: string; eventKey: string; outcome: string; detail: string | null; phoneLast4: string | null; createdAt: string }[];
};
type Rule = {
  id: string; name: string; active: boolean; eventKey: string; templateName: string; languageCode: string;
  variables: string[]; delayValue: number; delayUnit: string;
};
type Template = { name: string; status: string; language: string; components?: { type: string; text?: string }[] };

function ago(iso: string | null): string {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

// The company's own logo on a white tile; its initials on its brand colour
// when it has none, or the file fails to load.
function Monogram({ e, size = 40 }: { e: CatalogEntry; size?: number }) {
  const [failed, setFailed] = useState(false);
  const letters = e.name.replace(/[^A-Za-z ]/g, "").split(" ").filter(Boolean).slice(0, 2).map(w => w[0]).join("").toUpperCase();
  if (e.logo && !failed) {
    return (
      <div className="rounded-xl bg-white border border-line flex items-center justify-center shrink-0 overflow-hidden"
        style={{ width: size, height: size, padding: size * 0.16 }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={e.logo} alt={`${e.name} logo`} width={size} height={size} className="w-full h-full object-contain" onError={() => setFailed(true)} />
      </div>
    );
  }
  return (
    <div className="rounded-xl flex items-center justify-center text-white font-extrabold shrink-0"
      style={{ width: size, height: size, background: e.color, fontSize: size * 0.36 }} aria-hidden>
      {letters || "•"}
    </div>
  );
}

function CopyField({ label, value, mono = true }: { label: string; value: string; mono?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1">
      <p className="text-[11px] font-bold text-slate-500 uppercase">{label}</p>
      <div className="flex items-center gap-2">
        <input readOnly value={value} className={`${inp} flex-1 min-w-0 text-xs ${mono ? "font-mono" : ""}`} onFocus={e => e.currentTarget.select()} />
        <button onClick={() => { navigator.clipboard?.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
          className="shrink-0 px-3 py-2 rounded-lg border border-line text-xs font-bold text-ink-600 hover:bg-canvas flex items-center gap-1">
          {copied ? <><Check className="w-3.5 h-3.5" /> Copied</> : <><Copy className="w-3.5 h-3.5" /> Copy</>}
        </button>
      </div>
    </div>
  );
}

export default function IntegrationsTab() {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [builtin, setBuiltin] = useState<{ leadsquared: boolean }>({ leadsquared: false });
  const [googleEmail, setGoogleEmail] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<IntegrationCategory | "all">("all");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/admin/integrations");
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      setConnections(d.integrations ?? []); setBuiltin(d.builtin ?? { leadsquared: false }); setGoogleEmail(d.googleShareEmail ?? null); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    setLoaded(true);
  }, []);
  useEffect(() => { load(); }, [load]);

  const byKind = useMemo(() => new Map(connections.map(c => [c.kind, c])), [connections]);
  const isOn = (e: CatalogEntry) => (e.id === "leadsquared" ? builtin.leadsquared : byKind.has(e.id));
  const visible = CATALOG
    .filter(e => category === "all" || e.category === category)
    .filter(e => { const q = query.trim().toLowerCase(); return !q || `${e.name} ${e.blurb} ${CATEGORY_LABELS[e.category]}`.toLowerCase().includes(q); })
    // Connected first, then what can be connected today, then what is coming.
    .sort((a, b) => Number(isOn(b)) - Number(isOn(a)) || Number(b.availability !== "next") - Number(a.availability !== "next"));
  const openEntry = open ? CATALOG.find(e => e.id === open) ?? null : null;

  return (
    <div className="max-w-5xl min-[2000px]:mx-auto space-y-5">
      <div>
        <h2 className="text-xl font-extrabold text-brand-dark flex items-center gap-2"><Plug className="w-5 h-5" /> Integrations</h2>
        <p className="text-sm text-slate-500">Connect the tools you already use. Their events become WhatsApp messages — order confirmations, payment receipts, booking confirmations, an instant reply to every new lead.</p>
      </div>

      {error && <p className="text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded-control px-3 py-2">{error}</p>}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input className={`${inp} pl-9 w-60`} placeholder="Search integrations" value={query} onChange={e => setQuery(e.target.value)} />
        </div>
        {(["all", ...Object.keys(CATEGORY_LABELS)] as (IntegrationCategory | "all")[]).map(c => (
          <button key={c} onClick={() => setCategory(c)}
            className={`px-3 py-1.5 rounded-full text-xs font-bold border ${category === c ? "bg-ink-900 text-white border-ink-900" : "bg-white text-slate-500 border-line hover:text-ink-900"}`}>
            {c === "all" ? "All" : CATEGORY_LABELS[c]}
          </button>
        ))}
      </div>

      {!loaded ? <div className="py-16 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-slate-300" /></div> : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {visible.map(e => {
            const conn = byKind.get(e.id);
            const on = isOn(e);
            return (
              <button key={e.id} onClick={() => setOpen(e.id)}
                className="text-left bg-white border border-line rounded-card p-4 hover:border-brand-500 transition-colors flex flex-col gap-2">
                <div className="flex items-start gap-3">
                  <Monogram e={e} />
                  <div className="min-w-0 flex-1">
                    <p className="font-bold text-sm text-ink-900 leading-tight">{e.name}</p>
                    <p className="text-[11px] text-slate-400">{CATEGORY_LABELS[e.category]}</p>
                  </div>
                  {on ? (
                    <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${conn?.status === "paused" ? "bg-slate-100 text-slate-500" : conn?.lastError ? "bg-amber-50 text-amber-700" : "bg-brand-50 text-brand-700"}`}>
                      {conn?.status === "paused" ? "Paused" : conn?.lastError ? "Check" : "Connected"}
                    </span>
                  ) : e.availability === "next" ? (
                    <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-slate-100 text-slate-500">Coming next</span>
                  ) : null}
                </div>
                <p className="text-xs text-slate-500 flex-1">{e.blurb}</p>
                {conn && <p className="text-[11px] text-slate-400 flex items-center gap-1"><Clock className="w-3 h-3" /> Last event {ago(conn.lastEventAt)}</p>}
              </button>
            );
          })}
        </div>
      )}

      {openEntry && (
        <IntegrationPanel entry={openEntry} connection={byKind.get(openEntry.id) ?? null}
          builtinOn={openEntry.id === "leadsquared" ? builtin.leadsquared : false} googleEmail={googleEmail}
          onClose={() => setOpen(null)} onChanged={load} />
      )}
    </div>
  );
}

// ── One tool: connect it, and say what each of its events should send ───────
function IntegrationPanel({ entry, connection, builtinOn, googleEmail, onClose, onChanged }: {
  entry: CatalogEntry; connection: Connection | null; builtinOn: boolean; googleEmail: string | null; onClose: () => void; onChanged: () => void;
}) {
  const ask = useConfirm();
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState(false);
  // Tools Mindbird sends to (Slack, CRMs): which events go out. All, until chosen.
  const [sendEvents, setSendEvents] = useState<string[]>([]);
  const outbound = !!entry.sends;
  // A tool Mindbird USES rather than one that sends us events or is told about
  // ours: Google Calendar, which flows book into. No events either way.
  const linked = entry.shareWithGoogle === "calendar";

  useEffect(() => {
    setValues(connection?.config ?? {}); setEditing(false); setMsg(null);
    const chosen = (connection?.config.events ?? "").split(",").filter(Boolean);
    setSendEvents(chosen.length ? chosen : [...(entry.sends ?? [])]);
  }, [entry.id, entry.sends, connection]);

  const showForm = entry.availability !== "next" && (!connection && !builtinOn || editing || entry.id === "leadsquared" && !builtinOn);

  async function connect() {
    setBusy(true); setMsg(null);
    try {
      if (entry.id === "leadsquared") {
        // LeadSquared runs on the business's own credentials (tenant secrets).
        for (const f of entry.fields ?? []) {
          const v = (values[f.key] ?? "").trim();
          if (!v) continue;
          const r = await fetch("/api/admin/settings/secrets", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: f.key, value: v }) });
          if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Could not save ${f.label}`);
        }
        setMsg({ ok: true, text: "Saved. WhatsApp conversations now sync to LeadSquared." });
      } else {
        const config: Record<string, string> = {}, secrets: Record<string, string> = {};
        for (const f of entry.fields ?? []) (f.secret ? secrets : config)[f.key] = values[f.key] ?? "";
        if (outbound) config.events = sendEvents.join(",");
        const r = await fetch("/api/admin/integrations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: entry.id, config, secrets }) });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
        setMsg({ ok: true, text: d.detail || "Connected." });
      }
      setEditing(false);
      onChanged();
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); }
    setBusy(false);
  }

  async function setPaused(paused: boolean) {
    setBusy(true);
    await fetch("/api/admin/integrations", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: entry.id, paused }) });
    setBusy(false); onChanged();
  }

  async function sendTest() {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch("/api/admin/integrations", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: entry.id, test: true }) });
      const d = await r.json().catch(() => ({}));
      setMsg(r.ok ? { ok: true, text: d.detail || "Test sent." } : { ok: false, text: d.error || `HTTP ${r.status}` });
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); }
    setBusy(false);
  }

  async function disconnect() {
    const ok = await ask({
      title: `Disconnect ${entry.name}?`, tone: "danger", confirmLabel: "Disconnect",
      message: linked
        ? `Flows can no longer book into this calendar: a "Book a slot" step will send its no-times message and hand the chat to your team. Bookings already made stay on the calendar.`
        : outbound
        ? `Mindbird stops sending events to ${entry.name}. Anything already sent stays there.${entry.shareWithGoogle ? " Rows added to the sheet are no longer messaged." : " To reconnect later you will paste the credentials again."}`
        : `Mindbird stops receiving ${entry.name} events, so the messages set up below stop going out. Contacts already brought in stay. To reconnect later you will set it up in ${entry.name} again.`,
      facts: [{ label: "Integration", value: entry.name }, ...(connection ? [{ label: "Last event", value: ago(connection.lastEventAt) }] : [])],
    });
    if (!ok) return;
    setBusy(true);
    await fetch(`/api/admin/integrations?kind=${encodeURIComponent(entry.id)}`, { method: "DELETE" });
    setBusy(false); onChanged();
  }

  return (
    <Drawer open onClose={onClose} width="lg"
      title={<span className="flex items-center gap-3"><Monogram e={entry} size={36} />{entry.name}</span>}
      subtitle={entry.blurb}>
        <div className="space-y-5">

          <div className="space-y-1.5">
            <p className="text-[11px] font-bold text-slate-400 uppercase tracking-[0.06em]">What you get</p>
            {entry.gives.map(g => <p key={g} className="text-xs text-ink-700 flex items-start gap-2"><CircleCheck className="w-3.5 h-3.5 text-brand-600 shrink-0 mt-0.5" />{g}</p>)}
          </div>

          {entry.availability === "next" && (
            <p className="text-xs text-slate-600 bg-slate-50 border border-line rounded-control px-3 py-2.5"><b>Coming next.</b> {entry.pending}</p>
          )}

          {/* Status of a live connection */}
          {connection && (
            <div className={`rounded-control border px-3 py-2.5 text-xs space-y-1 ${connection.lastError ? "bg-amber-50 border-amber-200" : "bg-brand-50 border-brand-100"}`}>
              <p className="font-bold text-ink-900 flex items-center gap-1.5">
                {connection.status === "paused" ? <><Pause className="w-3.5 h-3.5" /> {linked ? "Paused: flows can't book until you resume" : outbound ? `Paused — nothing is sent to ${entry.name}` : "Paused — events are received but nothing is sent"}</>
                  : connection.lastError ? <><AlertTriangle className="w-3.5 h-3.5 text-amber-600" /> Connected, with a problem</>
                  : <><CircleCheck className="w-3.5 h-3.5 text-brand-600" /> Connected</>}
              </p>
              {!linked && <p className="text-slate-600">{outbound ? "Last sent" : "Last event"}: {ago(connection.lastEventAt)}{connection.lastEventKey ? ` (${OUTBOUND_EVENTS.find(x => x.key === connection.lastEventKey)?.label ?? entry.events?.find(x => x.key === connection.lastEventKey)?.label ?? connection.lastEventKey})` : ""}</p>}
              {linked && connection.config.calendarName && <p className="text-slate-600">Calendar: {connection.config.calendarName}</p>}
              {entry.shareWithGoogle === "sheet" && connection.config.sheetTitle && <p className="text-slate-600">Sheet: {connection.config.sheetTitle}{connection.config.sendTab ? ` · messaging new rows in “${connection.config.sendTab}”` : ""}</p>}
              {outbound && <p className="text-slate-600">Sends: {OUTBOUND_EVENTS.filter(x => sendEvents.includes(x.key)).map(x => x.label.toLowerCase()).join(", ") || "nothing"}</p>}
              {connection.lastError && <p className="text-amber-800">{connection.lastError} <span className="text-amber-600">· {ago(connection.lastErrorAt)}</span></p>}
            </div>
          )}
          {entry.id === "leadsquared" && builtinOn && !editing && (
            <p className="text-xs font-semibold text-brand-700 bg-brand-50 border border-brand-100 rounded-control px-3 py-2.5 flex items-center gap-1.5"><CircleCheck className="w-3.5 h-3.5" /> Connected with your LeadSquared keys.</p>
          )}

          {/* Setup: the URL and secret to paste into the tool */}
          {connection && (entry.showsWebhookUrl !== false || connection.generated) && (
            <div className="space-y-3 border border-line rounded-card p-4">
              <p className="text-sm font-extrabold text-ink-900">Set it up in {entry.name}</p>
              {entry.showsWebhookUrl !== false && <CopyField label="Webhook URL" value={connection.webhookUrl} />}
              {connection.generated?.value && <CopyField label={entry.generated?.label ?? "Secret"} value={connection.generated.value} />}
              {entry.steps && (
                <ol className="list-decimal pl-4 space-y-1 text-xs text-ink-700">{entry.steps.map(s => <li key={s}>{s}</li>)}</ol>
              )}
              {entry.docsUrl && <a href={entry.docsUrl} target="_blank" rel="noreferrer" className="text-[11px] font-bold text-brand-700 inline-flex items-center gap-1 hover:underline">{entry.name}&apos;s guide <ExternalLink className="w-3 h-3" /></a>}
            </div>
          )}

          {/* Google: share the sheet or calendar with Mindbird's address */}
          {entry.shareWithGoogle && entry.availability !== "next" && (
            <GoogleShareBox what={entry.shareWithGoogle} email={googleEmail} connected={!!connection} />
          )}

          {/* Connect / edit form */}
          {showForm && (
            <div className="space-y-3 border border-line rounded-card p-4">
              <p className="text-sm font-extrabold text-ink-900">{connection || builtinOn ? "Settings" : `Connect ${entry.name}`}</p>
              {!connection && entry.steps && entry.id !== "leadsquared" && (
                <p className="text-[11px] text-slate-500">After you connect, Mindbird shows the webhook URL{entry.generated ? " and secret" : ""} to paste into {entry.name}, with the steps.</p>
              )}
              {(entry.fields ?? []).map(f => (
                <label key={f.key} className="block space-y-1">
                  <span className="text-[11px] font-bold text-slate-600">{f.label}{f.required ? " *" : ""}</span>
                  <input className={`${inp} w-full`} type={f.secret ? "password" : "text"} autoComplete="off"
                    placeholder={f.secret && (connection?.storedSecrets.includes(f.key) || builtinOn) ? "Saved — leave blank to keep" : f.placeholder}
                    value={values[f.key] ?? ""} onChange={e => setValues(v => ({ ...v, [f.key]: e.target.value }))} />
                  {f.hint && <span className="block text-[11px] text-slate-400">{f.hint}</span>}
                </label>
              ))}
              {outbound && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-bold text-slate-600">{entry.sendsOptional ? "Log these events to the sheet" : "Send these events *"}</p>
                  {OUTBOUND_EVENTS.filter(x => entry.sends?.includes(x.key)).map(x => (
                    <label key={x.key} className="flex items-start gap-2 text-xs text-ink-700 cursor-pointer">
                      <input type="checkbox" className="mt-0.5 accent-brand-700" checked={sendEvents.includes(x.key)}
                        onChange={() => setSendEvents(v => (v.includes(x.key) ? v.filter(k => k !== x.key) : [...v, x.key]))} />
                      <span><b className="font-semibold">{x.label}</b> <span className="text-slate-400">— {x.hint}</span></span>
                    </label>
                  ))}
                </div>
              )}
              {outbound && entry.docsUrl && <a href={entry.docsUrl} target="_blank" rel="noreferrer" className="text-[11px] font-bold text-brand-700 inline-flex items-center gap-1 hover:underline">{entry.name}&apos;s guide <ExternalLink className="w-3 h-3" /></a>}
              <div className="flex items-center gap-2">
                <button onClick={connect} disabled={busy || (outbound && !sendEvents.length && !entry.sendsOptional)} className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-60">
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plug className="w-4 h-4" />} {connection || builtinOn ? "Save" : "Connect"}
                </button>
                {editing && <button onClick={() => setEditing(false)} className="px-3 py-2 rounded-lg text-xs font-semibold text-slate-500 hover:bg-slate-100">Cancel</button>}
              </div>
            </div>
          )}
          {msg && <p className={`text-xs font-semibold rounded-control px-3 py-2 border ${msg.ok ? "text-brand-700 bg-brand-50 border-brand-200" : "text-amber-800 bg-amber-50 border-amber-200"}`}>{msg.text}</p>}

          {(connection || (entry.id === "leadsquared" && builtinOn)) && !editing && (
            <div className="flex flex-wrap gap-2">
              <button onClick={() => setEditing(true)} className="px-3 py-1.5 rounded-lg border border-line text-xs font-bold text-ink-600 hover:bg-canvas">Edit settings</button>
              {connection && (outbound || linked) && connection.status !== "paused" && (
                <button onClick={sendTest} disabled={busy} className="px-3 py-1.5 rounded-lg border border-line text-xs font-bold text-ink-600 hover:bg-canvas flex items-center gap-1"><Send className="w-3.5 h-3.5" /> {entry.id === "slack" ? "Send a test message" : "Check the connection"}</button>
              )}
              {connection && (connection.status === "paused"
                ? <button onClick={() => setPaused(false)} disabled={busy} className="px-3 py-1.5 rounded-lg border border-line text-xs font-bold text-ink-600 hover:bg-canvas flex items-center gap-1"><Play className="w-3.5 h-3.5" /> Resume</button>
                : <button onClick={() => setPaused(true)} disabled={busy} className="px-3 py-1.5 rounded-lg border border-line text-xs font-bold text-ink-600 hover:bg-canvas flex items-center gap-1"><Pause className="w-3.5 h-3.5" /> Pause</button>)}
              {connection && <button onClick={disconnect} disabled={busy} className="px-3 py-1.5 rounded-lg border border-red-200 text-xs font-bold text-red-600 hover:bg-red-50 flex items-center gap-1"><Trash2 className="w-3.5 h-3.5" /> Disconnect</button>}
            </div>
          )}

          {connection && entry.events?.length ? <EventMessages entry={entry} connection={connection} /> : null}

          {connection && !linked && (
            <div className="space-y-1.5">
              <p className="text-[11px] font-bold text-slate-400 uppercase tracking-[0.06em]">{outbound ? "Recently sent" : "Recent events"}</p>
              {connection.events.length === 0
                ? <p className="text-xs text-slate-400">{outbound
                  ? `Nothing sent yet. Each event Mindbird sends to ${entry.name} shows here, with what ${entry.name} said.`
                  : `Nothing received yet. Once ${entry.name} sends its first event it shows here, with what Mindbird did.`}</p>
                : connection.events.map(ev => (
                  <div key={ev.id} className="text-xs border-b border-line last:border-0 py-1.5">
                    <div className="flex items-center gap-2">
                      <span className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${ev.outcome === "processed" ? "bg-brand-50 text-brand-700" : ev.outcome === "failed" ? "bg-red-50 text-red-600" : "bg-slate-100 text-slate-500"}`}>{ev.outcome}</span>
                      <span className="font-mono text-ink-700">{entry.events?.find(x => x.key === ev.eventKey)?.label ?? OUTBOUND_EVENTS.find(x => x.key === ev.eventKey)?.label ?? ev.eventKey}</span>
                      {ev.phoneLast4 && <span className="text-slate-400">· …{ev.phoneLast4}</span>}
                      <span className="ml-auto text-slate-400">{ago(ev.createdAt)}</span>
                    </div>
                    {ev.detail && <p className="text-slate-500 mt-0.5">{ev.detail}</p>}
                  </div>
                ))}
            </div>
          )}
        </div>
    </Drawer>
  );
}

// A sheet row's details are its own columns: offer those, by name, instead of
// the catalogue's generic example.
function withSheetColumns(ev: CatalogEvent, connection: Connection): CatalogEvent {
  if (ev.key !== "google_sheets.row_added") return ev;
  const cols = (connection.config.sendColumns ?? "").split(",").map(c => c.trim()).filter(Boolean);
  return {
    ...ev,
    fields: [
      ...ev.fields.filter(f => f.token === "contact.name"),
      ...cols.map(c => ({ token: `payload.${c}`, label: c.replace(/_/g, " "), sample: "" })),
      ...ev.fields.filter(f => f.token === "payload.row"),
    ],
  };
}

function GoogleShareBox({ what, email, connected }: { what: "sheet" | "calendar"; email: string | null; connected: boolean }) {
  if (!email) {
    return (
      <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-control px-3 py-2.5">
        Mindbird&apos;s Google access isn&apos;t set up yet, so a {what} can&apos;t be connected. Ask your Mindbird administrator to add the Google service account key (GOOGLE_SERVICE_ACCOUNT_JSON).
      </p>
    );
  }
  const steps = what === "sheet"
    ? ["Open the sheet and click Share.", "Paste the address above, choose Editor, untick Notify people, and click Share.", "Copy the sheet's link from your browser and paste it below."]
    : ["In Google Calendar, open Settings, then click your calendar on the left.", "Under Share with specific people, click Add people, paste the address above, and choose Make changes to events.", "Scroll to Integrate calendar, copy the Calendar ID, and paste it below."];
  return (
    <div className="space-y-2.5 border border-line rounded-card p-4">
      <p className="text-sm font-extrabold text-ink-900">{connected ? `Shared with Mindbird` : `First, share your ${what} with Mindbird`}</p>
      <CopyField label="Mindbird's Google address" value={email} />
      {!connected && <ol className="list-decimal pl-4 space-y-1 text-xs text-ink-700">{steps.map(s => <li key={s}>{s}</li>)}</ol>}
      <p className="text-[11px] text-slate-500">Mindbird can reach only this {what}, and only while it is shared. To stop it, remove this address in Google&apos;s Share settings.</p>
    </div>
  );
}

// ── What each event sends: API rules for this tool's event keys ────────────
function EventMessages({ entry, connection }: { entry: CatalogEntry; connection: Connection }) {
  const ask = useConfirm();
  const [rules, setRules] = useState<Rule[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [adding, setAdding] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch("/api/admin/api-rules").then(r => r.json()).then(d => setRules((d.rules ?? []).filter((r: Rule) => r.eventKey.startsWith(`${entry.id}.`)))).catch(() => {});
  }, [entry.id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    fetch("/api/admin/templates").then(r => r.json()).then(d => setTemplates((d.templates ?? []).filter((t: Template) => t.status === "APPROVED"))).catch(() => {});
  }, []);

  async function toggle(r: Rule) {
    await fetch("/api/admin/api-rules", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: r.id, active: !r.active }) });
    load();
  }
  async function remove(r: Rule) {
    if (!(await ask({ title: "Delete this message?", tone: "danger", confirmLabel: "Delete", facts: [{ label: "Message", value: r.name }, { label: "Template", value: r.templateName }] }))) return;
    await fetch("/api/admin/api-rules", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: r.id }) });
    load();
  }

  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm font-extrabold text-ink-900">Messages</p>
        <p className="text-[11px] text-slate-500">Choose what goes out on WhatsApp when each event happens. Use an approved template; for order, payment and booking updates a Utility template is the right category.</p>
      </div>
      {(entry.events ?? []).map(ev => {
        const mine = rules.filter(r => r.eventKey === ev.key);
        return (
          <div key={ev.key} className="border border-line rounded-card p-3 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs font-bold text-ink-900">{ev.label}</p>
                <p className="text-[11px] text-slate-400">Idea: {ev.suggestion}</p>
              </div>
              {adding !== ev.key && (
                <button onClick={() => setAdding(ev.key)} className="shrink-0 px-2.5 py-1 rounded-lg border border-brand-dark text-brand-dark text-[11px] font-bold flex items-center gap-1 hover:bg-brand-50"><Plus className="w-3 h-3" /> Add message</button>
              )}
            </div>
            {mine.map(r => (
              <div key={r.id} className="flex items-center gap-2 text-xs bg-canvas rounded-lg px-2.5 py-1.5">
                <span className={`w-2 h-2 rounded-full ${r.active ? "bg-brand-500" : "bg-slate-300"}`} />
                <span className="font-mono text-ink-700 truncate">{r.templateName}</span>
                <span className="text-slate-400 shrink-0">{r.delayValue ? `after ${r.delayValue} ${r.delayUnit}` : "right away"}</span>
                <span className="flex-1" />
                <button onClick={() => toggle(r)} className="text-[11px] font-bold text-slate-500 hover:text-ink-900">{r.active ? "Pause" : "Turn on"}</button>
                <button onClick={() => remove(r)} aria-label="Delete message" className="p-1 text-slate-300 hover:text-red-600"><Trash2 className="w-3.5 h-3.5" /></button>
              </div>
            ))}
            {adding === ev.key && <MessageForm event={withSheetColumns(ev, connection)} entry={entry} templates={templates} onDone={() => { setAdding(null); load(); }} />}
          </div>
        );
      })}
    </div>
  );
}

function MessageForm({ event, entry, templates, onDone }: { event: CatalogEvent; entry: CatalogEntry; templates: Template[]; onDone: () => void }) {
  const [tpl, setTpl] = useState("");
  const [vars, setVars] = useState<string[]>([]);
  const [focus, setFocus] = useState(0);
  const [delay, setDelay] = useState(0);
  const [unit, setUnit] = useState("minutes");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const chosen = templates.find(t => `${t.name}|${t.language}` === tpl);
  const body = chosen?.components?.find(c => c.type === "BODY")?.text ?? "";
  const tokens = templatePlaceholders(body);
  const count = paramCount(tokens);
  useEffect(() => { setVars(v => Array.from({ length: count }, (_, i) => v[i] ?? "")); setFocus(0); }, [tpl, count]);

  const insert = (token: string) => setVars(v => v.map((x, i) => (i === focus ? `${x}{{${token}}}` : x)));

  async function save() {
    if (!chosen) { setErr("Choose a template."); return; }
    if (vars.some(v => !v.trim())) { setErr("Fill every variable — click a detail below to insert it."); return; }
    setBusy(true); setErr(null);
    const r = await fetch("/api/admin/api-rules", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: `${entry.name}: ${event.label}`, eventKey: event.key, active: true,
        templateName: chosen.name, languageCode: chosen.language, variables: vars,
        delayValue: delay, delayUnit: unit, conditions: [],
      }),
    });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setErr(d.error || `HTTP ${r.status}`); return; }
    onDone();
  }

  return (
    <div className="space-y-2.5 border-t border-line pt-2.5">
      <select className={`${inp} w-full text-xs`} value={tpl} onChange={e => setTpl(e.target.value)}>
        <option value="">Choose an approved template…</option>
        {templates.map(t => <option key={`${t.name}|${t.language}`} value={`${t.name}|${t.language}`}>{t.name} · {t.language}</option>)}
      </select>
      {body && <p className="text-[11px] text-slate-500 bg-canvas rounded-lg px-2.5 py-2 whitespace-pre-wrap">{body}</p>}
      {vars.map((v, i) => (
        <label key={i} className="block space-y-0.5">
          <span className="text-[11px] font-bold text-slate-600 font-mono">{isNamedFormat(tokens) ? `{{${tokens[i]}}}` : `{{${i + 1}}}`}</span>
          <input className={`${inp} w-full text-xs ${focus === i ? "ring-2 ring-brand-200" : ""}`} value={v} onFocus={() => setFocus(i)}
            onChange={e => setVars(vs => vs.map((x, j) => (j === i ? e.target.value : x)))} placeholder="Type text, or click a detail below" />
        </label>
      ))}
      {count > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {event.fields.map(f => (
            <button key={f.token} onClick={() => insert(f.token)} title={`e.g. ${f.sample}`}
              className="px-2 py-0.5 rounded-full border border-line text-[11px] text-ink-600 hover:border-brand-500 hover:text-brand-700">+ {f.label}</button>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2 text-xs">
        <span className="text-slate-500">Send</span>
        <input type="number" min={0} className={`${inp} w-20 text-xs`} value={delay} onChange={e => setDelay(Math.max(0, Number(e.target.value) || 0))} />
        <select className={`${inp} text-xs`} value={unit} onChange={e => setUnit(e.target.value)}>
          <option value="minutes">minutes</option><option value="hours">hours</option><option value="days">days</option>
        </select>
        <span className="text-slate-500">after it happens{delay === 0 ? " (right away)" : ""}</span>
      </div>
      {err && <p className="text-[11px] font-semibold text-amber-700">{err}</p>}
      <div className="flex items-center gap-2">
        <button onClick={save} disabled={busy} className="px-3 py-1.5 rounded-lg bg-brand-700 text-white text-xs font-bold flex items-center gap-1 disabled:opacity-60">{busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />} Save message</button>
        <button onClick={onDone} className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-500 hover:bg-slate-100">Cancel</button>
      </div>
    </div>
  );
}
