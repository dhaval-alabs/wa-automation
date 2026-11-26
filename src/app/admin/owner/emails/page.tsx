"use client";

// Emails — every message the platform sent, and what became of it.
//
// The banner at the top is the important part. Without the provider webhook
// nothing can ever move past "Sent", and a column of zeroes under Delivered
// reads exactly like a delivery outage. The page says which of the two it is
// looking at rather than leaving the operator to guess.

import { useEffect, useState } from "react";
import { RefreshCw, Send, TriangleAlert } from "lucide-react";
import { Badge, EmptyState, ErrorNote, Loading, MetricTile, PageHead, Panel, Spinner, ago } from "../_ui";

type Status = "failed" | "bounced" | "complained" | "opened" | "delivered" | "sent";
interface Row {
  id: string; to: string; subject: string; kind: string; transport: string;
  sentAt: string; error: string | null; status: Status;
}
interface Data {
  rows: Row[]; total: number;
  tiles: { shown: number; delivered: number; opened: number; failed: number };
  trackingOff: string | null;
}

const KINDS = [
  ["", "All types"], ["login_code", "Login code"], ["verify", "Verification"], ["password_reset", "Password reset"],
  ["onboarding", "Onboarding"], ["alert", "Alert"], ["campaign", "Campaign"], ["other", "Other"],
] as const;

const STATUSES = [
  ["", "Any status"], ["sent", "Sent"], ["delivered", "Delivered"], ["opened", "Opened"],
  ["bounced", "Bounced"], ["complained", "Complained"], ["failed", "Failed"],
] as const;

const TONE: Record<Status, "ok" | "warn" | "bad" | "muted" | "info"> = {
  opened: "ok", delivered: "ok", sent: "muted",
  bounced: "bad", complained: "bad", failed: "bad",
};

const LABEL: Record<string, string> = {
  login_code: "Login code", verify: "Verification", password_reset: "Password reset", onboarding: "Onboarding",
  alert: "Alert", campaign: "Campaign", other: "Other",
};

export default function Emails() {
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setLoading(true);
    const q = new URLSearchParams({ limit: "50" });
    if (kind) q.set("kind", kind);
    if (status) q.set("status", status);
    if (search.trim()) q.set("search", search.trim());
    fetch(`/api/owner/emails?${q}`)
      .then(r => r.json())
      .then(j => { if (!live) return; if (j.error) setErr(j.error); else { setD(j); setErr(""); } })
      .catch(() => live && setErr("The mail log could not be read."))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [kind, status, search, tick]);

  return (
    <div className="space-y-4">
      <PageHead
        title="Emails"
        subtitle="Login codes, verifications, alerts — everything the platform sent, and what happened to it."
        action={
          <button onClick={() => setTick(t => t + 1)} disabled={loading}
            className="shrink-0 px-3 py-1.5 rounded-control border border-line bg-white text-xs font-semibold text-ink-900 hover:border-brand-500 disabled:opacity-60 flex items-center gap-1.5">
            {loading ? <Spinner /> : <RefreshCw className="w-3.5 h-3.5" />} Refresh
          </button>
        }
      />

      {err && <ErrorNote>{err}</ErrorNote>}

      {d?.trackingOff && (
        <div className="rounded-card border border-amber-200 bg-amber-50 px-4 py-3 flex gap-2.5">
          <TriangleAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          <p className="text-xs text-amber-900 leading-relaxed">
            <b>Delivery tracking is off — every message will stay on “Sent”.</b><br />
            {d.trackingOff}
          </p>
        </div>
      )}

      {loading && !d ? <Loading what="the mail log" /> : d && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <MetricTile label="Shown" value={d.tiles.shown} sub={`of ${d.total} matching`} />
            <MetricTile label="Delivered" value={d.trackingOff ? "—" : d.tiles.delivered} unknown={!!d.trackingOff} sub={d.trackingOff ? "tracking off" : undefined} />
            <MetricTile label="Opened" value={d.trackingOff ? "—" : d.tiles.opened} unknown={!!d.trackingOff} sub={d.trackingOff ? "tracking off" : undefined} />
            <MetricTile label="Bounced / failed" value={d.tiles.failed} tone={d.tiles.failed > 0 ? "warn" : undefined} />
          </div>
          <p className="text-[11px] text-ink-400 -mt-1">
            Tiles count only the rows loaded below, not the full {d.total}-row match.
          </p>

          <Panel title="Sent" pad={false} action={
            <div className="flex flex-wrap gap-2">
              <input
                value={search} onChange={e => setSearch(e.target.value)}
                placeholder="Search recipient or subject…" aria-label="Search recipient or subject"
                className="px-2.5 py-1.5 rounded-control border border-line bg-white text-xs text-ink-900 placeholder:text-ink-400 w-52"
              />
              <select value={kind} onChange={e => setKind(e.target.value)} aria-label="Filter by type"
                className="px-2.5 py-1.5 rounded-control border border-line bg-white text-xs font-semibold text-ink-900">
                {KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
              <select value={status} onChange={e => setStatus(e.target.value)} aria-label="Filter by status"
                className="px-2.5 py-1.5 rounded-control border border-line bg-white text-xs font-semibold text-ink-900">
                {STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          }>
            {d.rows.length === 0 ? (
              <div className="p-4">
                <EmptyState
                  icon={<Send className="w-5 h-5" />}
                  title={search || kind || status ? "Nothing matches those filters" : "No email has been sent yet"}
                  body={search || kind || status
                    ? "Clear the filters to see everything."
                    : "Messages appear here the moment the platform sends one."}
                />
              </div>
            ) : (
              <ul className="divide-y divide-line">
                {d.rows.map(r => (
                  <li key={r.id} className="px-4 py-3 flex items-start gap-3">
                    <Send className="w-4 h-4 text-ink-400 shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-ink-900 truncate">{r.subject || "(no subject)"}</span>
                        <Badge tone="muted">{LABEL[r.kind] ?? r.kind}</Badge>
                        <Badge tone={TONE[r.status]}>{r.status}</Badge>
                        {r.transport === "log" && <Badge tone="muted" title="Printed to the server console, not actually sent">dev</Badge>}
                      </div>
                      <p className="text-xs text-ink-600 mt-0.5 truncate">
                        {r.to} · sent {ago(r.sentAt)}
                      </p>
                      {r.error && <p className="text-xs text-red-700 mt-1">{r.error}</p>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}
