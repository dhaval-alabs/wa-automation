"use client";

// Incidents — who must be told about a security incident, and by when
// (lib/incidents.ts). The clocks start when the incident was noticed; the
// shortest (CERT-In) is 6 hours.

import { useCallback, useEffect, useState } from "react";
import { ConfirmProvider, useConfirm } from "@/components/confirm-dialog";
import { Modal } from "@/components/overlay";
import { dutyClock, businessNotice, type DutyDef, type Incident, type Region } from "@/lib/incidentrules";
import { Badge, EmptyState, ErrorNote, Loading, PageHead, Panel, when } from "../_ui";

const inp = "w-full border border-line rounded-control px-3 py-2 text-sm bg-white text-ink-900 placeholder:text-ink-400";
const REGION_LABEL: Record<Region, string> = { india: "India", saudi: "Saudi Arabia", uae: "UAE", oman: "Oman", bahrain: "Bahrain", qatar: "Qatar" };

function left(ms: number): string {
  const m = Math.round(Math.abs(ms) / 60_000);
  const h = Math.floor(m / 60), mm = m % 60;
  return h ? `${h}h ${mm}m` : `${mm}m`;
}

function Board() {
  const ask = useConfirm();
  const [incidents, setIncidents] = useState<Incident[] | null>(null);
  const [duties, setDuties] = useState<DutyDef[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [form, setForm] = useState({ title: "", what: "", noticedAt: "", personalData: true, regions: ["india"] as Region[], businesses: "" });
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [, tick] = useState(0);

  const apply = (d: { incidents?: Incident[]; duties?: DutyDef[]; error?: string }) => {
    if (d.error) { setError(d.error); return false; }
    setIncidents(d.incidents ?? []); setDuties(d.duties ?? []); setError(null); return true;
  };
  const load = useCallback(() => {
    fetch("/api/owner/incidents").then(r => r.json()).then(apply).catch(() => setError("Could not reach the server."));
  }, []);
  useEffect(() => { load(); const t = setInterval(() => tick(n => n + 1), 30_000); return () => clearInterval(t); }, [load]);

  async function post(body: Record<string, unknown>) {
    const d = await fetch("/api/owner/incidents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(r => r.json()).catch(() => ({ error: "Could not reach the server." }));
    return apply(d);
  }

  async function start() {
    const ok = await post({ start: { ...form, noticedAt: form.noticedAt ? new Date(form.noticedAt).toISOString() : undefined } });
    if (ok) { setStarting(false); setForm({ title: "", what: "", noticedAt: "", personalData: true, regions: ["india"], businesses: "" }); }
  }

  const open = (incidents ?? []).filter(i => !i.closedAt);
  const closed = (incidents ?? []).filter(i => i.closedAt);

  return (
    <div className="space-y-4 max-w-4xl">
      <PageHead title="Incidents" subtitle="Who must be told about a security incident, and by when. Clocks start when it was noticed."
        action={<button onClick={() => setStarting(true)} className="px-4 py-2 rounded-control bg-red-600 text-white text-sm font-bold">Start an incident</button>} />
      {error && <ErrorNote>{error}</ErrorNote>}
      {!incidents ? <Loading what="incidents" /> : open.length === 0 && closed.length === 0 ? (
        <EmptyState title="No incidents" body="Start one the moment something is noticed: the CERT-In clock is 6 hours." />
      ) : null}

      {[...open, ...closed].map(inc => (
        <Panel key={inc.id} title={inc.title}
          sub={`Noticed ${when(inc.noticedAt)} · ${inc.personalData ? "personal data involved" : "no personal data"}${inc.regions.length ? ` · ${inc.regions.map(r => REGION_LABEL[r]).join(", ")}` : ""}${inc.closedAt ? ` · closed ${when(inc.closedAt)}` : ""}`}
          action={!inc.closedAt ? (
            <button onClick={async () => { if (await ask({ title: "Close this incident?", tone: "neutral", confirmLabel: "Close", message: "Its record and log are kept." })) await post({ id: inc.id, close: true }); }}
              className="text-xs font-bold text-ink-600 hover:text-ink-900">Close</button>
          ) : <Badge tone="muted">Closed</Badge>}>
          {inc.what && <p className="text-sm text-ink-600 mb-3 break-words">{inc.what}</p>}
          <ul className="divide-y divide-line border border-line rounded-control">
            {inc.duties.map(d => {
              const def = duties.find(x => x.key === d.key);
              const c = dutyClock(inc, d);
              return (
                <li key={d.key} className="px-3 py-2 flex items-center gap-3 flex-wrap">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-ink-900">{def?.who ?? d.key}</p>
                    <p className="text-[11px] text-ink-600">{def?.when}{c.dueAt ? ` · due ${when(c.dueAt)}` : ""}{d.at ? ` · marked ${when(d.at)}` : ""}</p>
                  </div>
                  {c.status === "done" && <Badge tone="ok">Reported</Badge>}
                  {c.status === "not_needed" && <Badge tone="muted">Not needed</Badge>}
                  {c.status === "overdue" && <Badge tone="bad">Overdue by {left(c.msLeft ?? 0)}</Badge>}
                  {c.status === "due" && <Badge tone={(c.msLeft ?? 0) < 2 * 3_600_000 ? "warn" : "info"}>{left(c.msLeft ?? 0)} left</Badge>}
                  {c.status === "open" && <Badge tone="info">Promptly</Badge>}
                  {!inc.closedAt && (d.state === "pending" ? (
                    <span className="flex gap-1">
                      <button onClick={() => post({ id: inc.id, duty: d.key, state: "reported" })} className="px-2 py-1 rounded-control bg-ink-900 text-white text-[11px] font-bold">Reported</button>
                      <button onClick={() => post({ id: inc.id, duty: d.key, state: "not_needed" })} className="px-2 py-1 rounded-control border border-line text-[11px] font-bold text-ink-600">Not needed</button>
                    </span>
                  ) : (
                    <button onClick={() => post({ id: inc.id, duty: d.key, state: "pending" })} className="text-[11px] font-bold text-ink-600 hover:underline">Undo</button>
                  ))}
                </li>
              );
            })}
          </ul>
          {inc.businesses && <p className="text-[11px] text-ink-600 mt-2">Businesses affected: {inc.businesses}</p>}
          <div className="mt-3 space-y-1">
            {inc.log.map((l, i) => <p key={i} className="text-[11px] text-ink-600"><span className="text-ink-400">{when(l.at)} · {l.by}:</span> {l.text}</p>)}
          </div>
          {!inc.closedAt && (
            <div className="mt-3 flex gap-2 flex-wrap">
              <input className={`${inp} flex-1 min-w-[12rem]`} placeholder="Add a note (what was done, who was told)" value={notes[inc.id] ?? ""} onChange={e => setNotes(n => ({ ...n, [inc.id]: e.target.value }))} />
              <button onClick={async () => { if (await post({ id: inc.id, note: notes[inc.id] ?? "" })) setNotes(n => ({ ...n, [inc.id]: "" })); }} className="px-3 py-2 rounded-control border border-line text-xs font-bold">Add note</button>
              <button onClick={() => setNotice(businessNotice(inc))} className="px-3 py-2 rounded-control border border-line text-xs font-bold">Notice for businesses</button>
            </div>
          )}
        </Panel>
      ))}

      <Modal open={starting} onClose={() => setStarting(false)} title="Start an incident" subtitle="The clocks start from when it was noticed, not from now.">
        <div className="space-y-3">
          <input className={inp} placeholder="Short title" maxLength={120} value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} />
          <textarea className={inp} rows={3} placeholder="What happened, as far as you know" value={form.what} onChange={e => setForm(f => ({ ...f, what: e.target.value }))} />
          <label className="block text-xs font-semibold text-ink-600">When was it noticed? (empty = now)
            <input type="datetime-local" className={`${inp} mt-1`} value={form.noticedAt} onChange={e => setForm(f => ({ ...f, noticedAt: e.target.value }))} />
          </label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.personalData} onChange={e => setForm(f => ({ ...f, personalData: e.target.checked }))} /> Personal data may be involved</label>
          {form.personalData && (
            <div className="flex flex-wrap gap-3 text-sm">
              <span className="text-xs font-semibold text-ink-600 w-full">Whose residents&apos; data?</span>
              {(Object.keys(REGION_LABEL) as Region[]).map(r => (
                <label key={r} className="inline-flex items-center gap-1.5">
                  <input type="checkbox" checked={form.regions.includes(r)} onChange={e => setForm(f => ({ ...f, regions: e.target.checked ? [...f.regions, r] : f.regions.filter(x => x !== r) }))} /> {REGION_LABEL[r]}
                </label>
              ))}
            </div>
          )}
          <input className={inp} placeholder="Businesses affected (names), if known" value={form.businesses} onChange={e => setForm(f => ({ ...f, businesses: e.target.value }))} />
          <div className="flex justify-end gap-2">
            <button onClick={() => setStarting(false)} className="px-4 py-2 rounded-control border border-line text-sm font-bold">Cancel</button>
            <button onClick={start} disabled={!form.title.trim()} className="px-4 py-2 rounded-control bg-red-600 text-white text-sm font-bold disabled:opacity-40">Start</button>
          </div>
        </div>
      </Modal>

      <Modal open={notice !== null} onClose={() => setNotice(null)} title="Notice for the businesses affected" subtitle="Fill in the brackets, then send it from your email.">
        <textarea readOnly className={`${inp} font-mono text-xs`} rows={12} value={notice ?? ""} />
      </Modal>
    </div>
  );
}

export default function IncidentsPage() {
  return <ConfirmProvider><Board /></ConfirmProvider>;
}
