"use client";

// Feedback — how Mindbird's customers rate it (lib/feedback.ts): the Net
// Promoter Score, who is unhappy and why (so a person can follow up), and
// the quotes customers agreed to let Mindbird use.

import { useCallback, useEffect, useState } from "react";
import { Heart, RefreshCw } from "lucide-react";
import { Badge, EmptyState, ErrorNote, Loading, MetricTile, PageHead, Panel, Spinner, Table, Td, Th, ago, shortDate, type Tone } from "../_ui";

type Bucket = "promoter" | "passive" | "detractor";
type Row = {
  id: string; business: string; email: string; score: number; comment: string;
  quote: string; quote_ok: boolean; review_clicked_at: string | null; created_at: string; bucket: Bucket;
};
type Report = {
  available: boolean; problem: string | null; nps: number | null; answered: number;
  promoters: number; passives: number; detractors: number; reviewClicks: number; rows: Row[]; checkedAt: string;
};

const TONE: Record<Bucket, Tone> = { promoter: "ok", passive: "info", detractor: "bad" };
const LABEL: Record<Bucket, string> = { promoter: "Promoter", passive: "Passive", detractor: "Detractor" };

export default function Feedback() {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Bucket | "all">("all");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch("/api/owner/feedback");
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      setReport(d); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  const rows = report?.rows ?? [];
  const shown = filter === "all" ? rows : rows.filter(r => r.bucket === filter);
  const quotes = rows.filter(r => r.quote && r.quote_ok);

  return (
    <div className="space-y-4">
      <PageHead
        title="Feedback"
        subtitle={
          loading && !report ? "Reading what customers said…"
          : error ? "Couldn't read feedback."
          : report && !report.available ? "Not available yet."
          : report?.answered ? `Net Promoter Score ${report.nps! > 0 ? "+" : ""}${report.nps} from ${report.answered} answer${report.answered === 1 ? "" : "s"}.`
          : "No answers yet. Admins are asked once their workspace is a week old and has sent 40 replies."
        }
        action={
          <button onClick={load} disabled={loading}
            className="shrink-0 px-3 py-1.5 rounded-control border border-line bg-white text-xs font-semibold text-ink-900 hover:border-brand-500 disabled:opacity-60 flex items-center gap-1.5">
            {loading ? <Spinner /> : <RefreshCw className="w-3.5 h-3.5" />} Refresh
          </button>
        }
      />

      {error && <ErrorNote>{error}</ErrorNote>}
      {report && !report.available && <ErrorNote>{report.problem}</ErrorNote>}

      {report?.available && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <MetricTile label="Net Promoter Score" value={report.nps === null ? "—" : `${report.nps > 0 ? "+" : ""}${report.nps}`} tone={report.nps === null ? "muted" : report.nps >= 30 ? "ok" : report.nps >= 0 ? "warn" : "bad"} sub="% promoters minus % detractors" />
            {(["promoter", "passive", "detractor"] as Bucket[]).map(b => (
              <button key={b} onClick={() => setFilter(f => (f === b ? "all" : b))} className={`text-left rounded-control ${filter === b ? "ring-2 ring-brand-500" : ""}`}>
                <MetricTile label={`${LABEL[b]}s`} value={b === "promoter" ? report.promoters : b === "passive" ? report.passives : report.detractors} tone={TONE[b]}
                  sub={b === "promoter" ? `${report.reviewClicks} went to leave a review` : filter === b ? "Showing only these" : "Show only these"} />
              </button>
            ))}
          </div>

          <Panel title={filter === "all" ? "Every answer" : `${LABEL[filter]}s`} sub="Newest first. Follow up with detractors yourself: they are never sent to a review site." pad={false}
            action={filter !== "all" ? <button onClick={() => setFilter("all")} className="text-xs font-semibold text-brand-700 hover:underline">Show all</button> : undefined}>
            {shown.length === 0
              ? <EmptyState icon={<Heart className="w-6 h-6" />} title="Nothing here yet" body="Answers appear as soon as an admin rates Mindbird." />
              : (
                <Table head={<tr><Th>Business</Th><Th align="right">Score</Th><Th>What they said</Th><Th>When</Th></tr>}>
                  {shown.map(r => (
                    <tr key={r.id} className="border-b border-line last:border-0 align-top">
                      <Td>
                        <p className="font-semibold text-ink-900">{r.business}</p>
                        <p className="text-[11px] text-ink-400">{r.email}</p>
                      </Td>
                      <Td align="right" nums><Badge tone={TONE[r.bucket]}>{r.score}</Badge></Td>
                      <Td><p className="text-xs text-ink-600 max-w-md whitespace-pre-wrap">{r.comment || <span className="text-ink-400">No comment</span>}</p></Td>
                      <Td><span className="text-xs text-ink-600">{shortDate(r.created_at)}</span></Td>
                    </tr>
                  ))}
                </Table>
              )}
          </Panel>

          <Panel title="Quotes you may use" sub="Only quotes the customer agreed to have published with their business's name.">
            {quotes.length === 0
              ? <p className="text-xs text-ink-400">None yet. Promoters are asked for one after they score 9 or 10.</p>
              : (
                <ul className="space-y-3">
                  {quotes.map(q => (
                    <li key={q.id} className="border-l-2 border-brand-500 pl-3">
                      <p className="text-sm text-ink-900">&ldquo;{q.quote}&rdquo;</p>
                      <p className="text-[11px] text-ink-400 mt-0.5">{q.business} · {shortDate(q.created_at)}</p>
                    </li>
                  ))}
                </ul>
              )}
            <p className="text-[11px] text-ink-400 mt-3">Checked {ago(report.checkedAt)}.</p>
          </Panel>
        </>
      )}

      {loading && !report && !error && <Loading what="reading feedback…" />}
    </div>
  );
}
