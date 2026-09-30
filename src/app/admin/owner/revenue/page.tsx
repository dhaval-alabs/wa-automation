"use client";

// Revenue — where the money is, and where it's leaking.
//
// The hardest thing about this screen is honesty. Nothing has been invoiced:
// there is no payment provider wired, so every figure is what these accounts
// WOULD pay at today's list prices. An MRR tile that looks like cash in the
// bank is the most misleading thing an owner console can show, so the caveat
// sits under the number rather than in a footnote, and it comes from the API
// so it cannot drift away from the maths it describes.

import { useEffect, useState } from "react";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { ErrorNote, Loading, MetricTile, PageHead, Panel, Spinner, Table, Td, Th } from "../_ui";

interface PlanRow { tier: string; name: string; paying: number; mrrPaise: number; sharePct: number }
interface Data {
  mrrPaise: number; payingCount: number; arpuPaise: number;
  trialToPaidPct: number; trialToPaidOf: number; atRisk: number;
  byPlan: PlanRow[];
  lifecycle: { signedUp: number; onTrial: number; paying: number; lapsed: number };
  orphanedPlans: number; unpricedPaying: number;
  signups: { day: string; count: number }[];
  days: number; estimated: boolean; basis: string; plansAvailable: boolean;
}

/** Paise to rupees, at the very edge. The maths upstream is integer. */
const rupees = (paise: number) => `₹${Math.round(paise / 100).toLocaleString("en-IN")}`;

const RANGES = [30, 90, 180] as const;

export default function Revenue() {
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const [days, setDays] = useState<number>(90);

  useEffect(() => {
    let live = true;
    setLoading(true);
    fetch(`/api/owner/revenue?days=${days}`)
      .then(r => r.json())
      .then(j => { if (!live) return; if (j.error) setErr(j.error); else { setD(j); setErr(""); } })
      .catch(() => live && setErr("Revenue could not be read."))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [days]);

  const peak = Math.max(1, ...(d?.signups ?? []).map(s => s.count));
  const totalSignups = (d?.signups ?? []).reduce((n, s) => n + s.count, 0);

  return (
    <div className="space-y-4">
      <PageHead
        title="Revenue"
        subtitle={loading ? "Adding it up…" : d ? `${d.payingCount} paying of ${d.lifecycle.signedUp} accounts.` : "Where the money is, and where it's leaking."}
        action={
          <div className="flex items-center gap-2">
            <select
              value={days} onChange={e => setDays(Number(e.target.value))}
              aria-label="Date range"
              className="px-2.5 py-1.5 rounded-control border border-line bg-white text-xs font-semibold text-ink-900"
            >
              {RANGES.map(r => <option key={r} value={r}>Last {r} days</option>)}
            </select>
            <button onClick={() => setDays(days)} disabled={loading}
              className="shrink-0 px-3 py-1.5 rounded-control border border-line bg-white text-xs font-semibold text-ink-900 hover:border-brand-500 disabled:opacity-60 flex items-center gap-1.5">
              {loading ? <Spinner /> : <RefreshCw className="w-3.5 h-3.5" />} Refresh
            </button>
          </div>
        }
      />

      {err && <ErrorNote>{err}</ErrorNote>}

      {/* The caveat, before the numbers rather than after them. */}
      {d?.estimated && (
        <div className="rounded-card border border-amber-200 bg-amber-50 px-4 py-3 flex gap-2.5">
          <TriangleAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          <p className="text-xs text-amber-900 leading-relaxed">
            <b>These are estimates, not invoices.</b> {d.basis}
          </p>
        </div>
      )}

      {loading && !d ? <Loading what="revenue" /> : d && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <MetricTile label="MRR" value={rupees(d.mrrPaise)} sub={`${d.payingCount} paying`} />
            <MetricTile label="ARPU" value={rupees(d.arpuPaise)} sub="per paying account" />
            <MetricTile label="Signed up → paying" value={`${d.trialToPaidPct}%`} sub={`${d.lifecycle.paying} of ${d.trialToPaidOf}`} />
            <MetricTile label="At risk" value={d.atRisk} sub="suspended, grace, lapsed trials" tone={d.atRisk > 0 ? "warn" : undefined} />
          </div>

          {/* Bookkeeping faults that make MRR quietly too low. Only shown when
              they exist, because a permanent zero teaches people to skip it. */}
          {(d.unpricedPaying > 0 || d.orphanedPlans > 0) && (
            <Panel title="Why MRR may be understated" sub="Both of these are fixable on the Plans screen.">
              <ul className="text-xs text-ink-600 space-y-1.5">
                {d.unpricedPaying > 0 && (
                  <li><b>{d.unpricedPaying}</b> paying {d.unpricedPaying === 1 ? "account is" : "accounts are"} on a tier with no price set, so they add ₹0.</li>
                )}
                {d.orphanedPlans > 0 && (
                  <li><b>{d.orphanedPlans}</b> {d.orphanedPlans === 1 ? "account points" : "accounts point"} at a tier that is not in the catalogue at all.</li>
                )}
              </ul>
            </Panel>
          )}

          <Panel title={`Signups · last ${d.days} days`} sub={`${totalSignups} total · peak ${peak}/day`}>
            {totalSignups === 0 ? (
              <p className="text-xs text-ink-600">No signups in this window.</p>
            ) : (
              <div className="flex items-end gap-px h-28" role="img"
                aria-label={`Signups per day over the last ${d.days} days, ${totalSignups} in total`}>
                {d.signups.map(s => (
                  <div key={s.day} title={`${s.day}: ${s.count}`}
                    className="flex-1 min-w-px bg-brand-500/80 hover:bg-brand-600 rounded-t-sm"
                    style={{ height: `${Math.max(2, (s.count / peak) * 100)}%` }} />
                ))}
              </div>
            )}
            <div className="flex justify-between text-[11px] text-ink-400 mt-2 font-mono">
              <span>{d.signups[0]?.day}</span><span>{d.signups[d.signups.length - 1]?.day}</span>
            </div>
          </Panel>

          <div className="grid lg:grid-cols-2 gap-4">
            <Panel title="Revenue by plan" pad={false}>
              {d.byPlan.length === 0 ? (
                <p className="text-xs text-ink-600 p-4">Nobody is on a paid plan yet.</p>
              ) : (
                <Table head={<><Th>Plan</Th><Th align="right">Paying</Th><Th align="right">MRR</Th><Th align="right">Share</Th></>}>
                  {d.byPlan.map(r => (
                    <tr key={r.tier} className="border-b border-line last:border-0">
                      <Td>{r.name}</Td>
                      <Td align="right" nums>{r.paying}</Td>
                      <Td align="right" nums>{rupees(r.mrrPaise)}</Td>
                      <Td align="right" nums>{r.sharePct}%</Td>
                    </tr>
                  ))}
                </Table>
              )}
            </Panel>

            <Panel title="Lifecycle" sub="Where accounts stand today — a snapshot, not a cohort.">
              <div className="space-y-2.5">
                {([
                  ["Signed up", d.lifecycle.signedUp, "bg-ink-900"],
                  ["On trial", d.lifecycle.onTrial, "bg-brand-500"],
                  ["Paying", d.lifecycle.paying, "bg-emerald-500"],
                  ["Lapsed", d.lifecycle.lapsed, "bg-slate-400"],
                ] as const).map(([label, n, colour]) => {
                  const pct = d.lifecycle.signedUp ? Math.round((n / d.lifecycle.signedUp) * 100) : 0;
                  return (
                    <div key={label}>
                      <div className="flex justify-between text-xs mb-1">
                        <span className="text-ink-600">{label}</span>
                        <span className="font-semibold text-ink-900 tabular-nums">{n} <span className="text-ink-400 font-normal">{pct}%</span></span>
                      </div>
                      <div className="h-1.5 rounded-full bg-canvas overflow-hidden">
                        <div className={`h-full ${colour} rounded-full`} style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}
