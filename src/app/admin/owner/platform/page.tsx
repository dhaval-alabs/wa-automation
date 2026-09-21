"use client";

// Platform — the switches that decide how this deployment behaves, and every
// owner action taken on it.
//
// Both halves existed and neither was visible. tenant_audit (0089) was written
// on every owner action and only ever read back filtered to one tenant, inside
// that tenant's drawer — so "what has been done to this platform lately" had no
// answer. And the switches were knowable only by opening Vercel: on 18 Sep one
// was flipped, the portal emptied, and nothing in the product said why.
//
// The switches are environment variables and this screen cannot change them.
// It says so, rather than leaving the absence of a button to be interpreted.

import { useCallback, useEffect, useState } from "react";
import { RefreshCw, ScrollText, ToggleLeft } from "lucide-react";
import { Badge, EmptyState, ErrorNote, PageHead, Panel, Spinner, Table, Td, Th, ago, when } from "../_ui";

interface Switch { key: string; label: string; on: boolean; detail: string; ok: boolean; warn: boolean }
interface AuditEntry {
  id: string; tenantId: string | null; actorEmail: string; action: string;
  detail: Record<string, unknown>; at: string;
}

export default function Platform() {
  const [switches, setSwitches] = useState<Switch[] | null>(null);
  const [audit, setAudit] = useState<AuditEntry[] | null>(null);
  const [cronTick, setCronTick] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");

  const load = useCallback(() => {
    setLoading(true);
    fetch("/api/owner/platform", { cache: "no-store" })
      .then(r => r.json())
      .then(d => {
        if (d.error) { setError(d.error); return; }
        setError(null);
        setSwitches(d.switches ?? []);
        setAudit(d.audit ?? []);
        setCronTick(d.cronLastTick ?? null);
      })
      .catch(() => setError("Could not load the platform view."))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const needle = q.trim().toLowerCase();
  const rows = (audit ?? []).filter(r =>
    !needle || r.action.toLowerCase().includes(needle) || r.actorEmail.toLowerCase().includes(needle));

  return (
    <div className="space-y-4">
      <PageHead
        title="Platform"
        subtitle="How this deployment is configured, and every owner action on it."
        action={
          <button onClick={load} disabled={loading}
            className="shrink-0 px-3 py-1.5 rounded-control border border-line bg-white text-xs font-semibold text-ink-900 hover:border-brand-500 disabled:opacity-60 flex items-center gap-1.5">
            {loading ? <Spinner /> : <RefreshCw className="w-3.5 h-3.5" />} Refresh
          </button>
        }
      />

      {error && <ErrorNote>{error}</ErrorNote>}

      <Panel
        title="Switches"
        sub="Set in the deployment environment, not here — this screen reports them."
        action={<ToggleLeft className="w-3.5 h-3.5 text-ink-400" />}
        pad={false}
      >
        {!switches ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-ink-600"><Spinner /> loading…</div>
        ) : (
          <div className="divide-y divide-line">
            {switches.map(s => (
              <div key={s.key} className="px-4 py-3 flex items-start gap-3">
                <div className="mt-0.5">
                  <Badge tone={s.on ? (s.ok && !s.warn ? "ok" : "warn") : "muted"}>{s.on ? "ON" : "OFF"}</Badge>
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-ink-900">
                    {s.label} <code className="ml-1 text-[10px] font-mono font-normal text-ink-400">{s.key}</code>
                  </p>
                  <p className={`text-xs mt-0.5 ${!s.ok ? "text-red-700" : s.warn ? "text-amber-700" : "text-ink-600"}`}>{s.detail}</p>
                </div>
              </div>
            ))}
            <div className="px-4 py-3">
              <p className="text-sm font-semibold text-ink-900">Cron heartbeat</p>
              <p className="text-xs text-ink-600 mt-0.5">
                {cronTick ? `Last tick ${ago(cronTick)} — ${when(cronTick)}` : "Never recorded. Queued broadcasts and follow-ups do not go out without it."}
              </p>
            </div>
          </div>
        )}
      </Panel>

      <Panel
        title="Owner audit log"
        sub="Every action taken from this console, newest first. Written even when the change itself fails to be reported."
        action={
          <div className="flex items-center gap-2">
            <ScrollText className="w-3.5 h-3.5 text-ink-400" />
            <input
              value={q} onChange={e => setQ(e.target.value)} placeholder="filter by action or person"
              className="w-56 border border-line rounded-control px-2.5 py-1 text-xs text-ink-900 placeholder:text-ink-400" />
          </div>
        }
        pad={false}
      >
        {!audit ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-ink-600"><Spinner /> loading…</div>
        ) : rows.length === 0 ? (
          <EmptyState
            title={needle ? "Nothing matches that filter" : "No owner actions recorded yet"}
            body={needle ? undefined : "Creating a tenant, changing a plan or suspending a business will appear here."} />
        ) : (
          <Table head={<><Th>When</Th><Th>Who</Th><Th>Action</Th><Th>What changed</Th></>}>
            {rows.map(r => (
              <tr key={r.id} className="border-t border-line align-top">
                <Td><span title={when(r.at)}>{ago(r.at)}</span></Td>
                <Td>{r.actorEmail}</Td>
                <Td><code className="text-[11px] font-mono text-ink-900">{r.action}</code></Td>
                <Td><Detail detail={r.detail} /></Td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
    </div>
  );
}

// 0089 stores the change as {field: {from, to}} rather than a sentence, so that
// "when did this last change?" is answerable. Rendered back into something
// readable without losing that structure.
function Detail({ detail }: { detail: Record<string, unknown> }) {
  const entries = Object.entries(detail ?? {});
  if (!entries.length) return <span className="text-ink-400">—</span>;
  return (
    <div className="space-y-0.5">
      {entries.map(([k, v]) => {
        const change = v as { from?: unknown; to?: unknown } | null;
        const isChange = change && typeof change === "object" && ("from" in change || "to" in change);
        return (
          <p key={k} className="text-[11px] text-ink-600">
            <span className="font-semibold text-ink-900">{k}</span>{" "}
            {isChange
              ? <>{fmt(change!.from)} <span className="text-ink-400">→</span> {fmt(change!.to)}</>
              : fmt(v)}
          </p>
        );
      })}
    </div>
  );
}

const fmt = (v: unknown): string => {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
};
