"use client";

// Today — the one screen to open first.
//
// It answers two questions and deliberately no others: is anything broken right
// now, and what is the platform worth. Everything else has its own page, so
// this one can stay short enough to take in at a glance. A dashboard that
// requires scrolling to find the alarm is not a dashboard.
//
// The rule the whole console rests on: green means CHECKED AND FINE. It never
// means "could not check". Those render differently, because an alerts board
// that reports an unreachable Meta as healthy is worse than no board at all.

import Link from "next/link";
import { RefreshCw, Users, ArrowRight } from "lucide-react";
import { rupees } from "@/lib/money";
import { useOwnerData, platformChecks } from "./_data";
import { Badge, CheckRow, ErrorNote, MetricTile, PageHead, Panel, Spinner, STATUS_TONE, ago } from "./_ui";

export default function Today() {
  const d = useOwnerData();
  const platform = platformChecks(d.checks);
  const failing = (d.checks ?? []).filter(c => !c.ok);
  const degraded = (d.checks ?? []).filter(c => c.ok && c.warn);

  const headline = d.healthLoading ? "Checking every number on the platform…"
    : d.healthError ? "Number checks could not run."
    : failing.length ? `${failing.length} check${failing.length === 1 ? "" : "s"} failing right now.`
    : "Nothing failing. Every number checked and healthy.";

  return (
    <div className="space-y-4">
      <PageHead
        title="Today"
        subtitle={`${headline}${d.checkedAt ? ` · as of ${new Date(d.checkedAt).toLocaleTimeString()}` : ""}`}
        action={
          <button onClick={d.reload} disabled={d.healthLoading}
            className="shrink-0 px-3 py-1.5 rounded-control border border-line bg-white text-xs font-semibold text-ink-900 hover:border-brand-500 disabled:opacity-60 flex items-center gap-1.5">
            {d.healthLoading ? <Spinner /> : <RefreshCw className="w-3.5 h-3.5" />} Re-check
          </button>
        }
      />

      {d.statsError && (
        <ErrorNote>{d.statsError} — the register could not be read, so this is not &ldquo;no customers&rdquo;.</ErrorNote>
      )}
      {!d.plansAvailable && (
        <div className="rounded-control border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-700">
          Plans are not set up on this deployment — apply <code className="font-mono">0084_plans.sql</code>.
        </div>
      )}

      {/* ── Anything wrong, first and largest ── */}
      {(failing.length > 0 || degraded.length > 0) && (
        <Panel title="Needs attention" pad={false}>
          <div className="divide-y divide-line">
            {[...failing, ...degraded].slice(0, 6).map(c => <CheckRow key={`${c.tenantId}:${c.key}`} c={c} />)}
          </div>
          <Link href="/admin/owner/health"
            className="flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-brand-700 hover:bg-canvas border-t border-line">
            All checks <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </Panel>
      )}

      {/* ── Commercial ── */}
      {d.totals && d.plansAvailable && (
        <Panel title="Commercial" sub="Estimated from current seat counts, not from anything invoiced.">
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            <div className="rounded-control border border-line px-3 py-2.5">
              <p className="text-[11px] font-medium text-ink-600">MRR estimate, ex-GST</p>
              {/* "Estimate" is load-bearing. Nothing has been invoiced, seat
                  counts move daily, and a figure presented as revenue that
                  nobody has paid is worse than no figure at all. */}
              <p className="text-xl font-bold text-ink-900 tabular-nums">{rupees(d.totals.mrrPaise)}</p>
            </div>
            <MetricTile label="Tenants" value={d.totals.tenants} />
            <MetricTile label="Unpriced" value={d.totals.unpriced} tone={d.totals.unpriced ? "warn" : undefined} />
            <MetricTile label="Trials ending 7d" value={d.totals.trialsEndingSoon} tone={d.totals.trialsEndingSoon ? "warn" : undefined} />
            <MetricTile label="In grace" value={d.totals.inGrace} tone={d.totals.inGrace ? "warn" : undefined} />
          </div>
          {d.totals.unpriced > 0 && (
            <p className="text-[11px] text-ink-600 mt-3">
              {d.totals.unpriced} tenant{d.totals.unpriced === 1 ? "" : "s"} on a tier with no price set — they
              count for nothing in MRR until a price exists. <Link href="/admin/owner/plans" className="text-brand-700 font-semibold">Set prices</Link>.
            </p>
          )}
        </Panel>
      )}

      {/* ── Platform: not any one business's, so it sits above them ── */}
      <Panel title="Platform" sub="Shared machinery — not any one business's." pad={false}>
        {d.healthError ? (
          <div className="p-4"><ErrorNote>{d.healthError}</ErrorNote></div>
        ) : d.healthLoading && !platform.length ? (
          <div className="flex items-center gap-2 px-4 py-4 text-xs text-ink-600"><Spinner /> running checks…</div>
        ) : (
          <div className="divide-y divide-line">
            {platform.map(c => <CheckRow key={c.key} c={c} />)}
          </div>
        )}
      </Panel>

      {/* ── Who is on the platform ── */}
      <Panel
        title="Businesses"
        action={
          <Link href="/admin/owner/tenants" className="text-xs font-semibold text-brand-700 hover:text-brand-600">
            Manage →
          </Link>
        }
        pad={false}
      >
        {!d.tenants ? (
          <div className="flex items-center gap-2 px-4 py-4 text-xs text-ink-600"><Spinner /> loading the register…</div>
        ) : (
          <div className="divide-y divide-line">
            {d.tenants.map(t => (
              <Link key={t.id} href={`/admin/owner/tenants?open=${t.id}`}
                className="flex items-center gap-3 px-4 py-2.5 hover:bg-canvas">
                <Users className="w-4 h-4 text-ink-400 shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-ink-900 truncate">{t.name}</p>
                  <p className="text-[11px] text-ink-600 truncate">
                    {t.stats.partial ? "counts unavailable" : `${t.stats.channels} numbers · ${t.stats.conversations} chats · last inbound ${ago(t.stats.lastInboundAt)}`}
                  </p>
                </div>
                <Badge tone={STATUS_TONE[t.status] ?? "muted"}>{t.status}</Badge>
              </Link>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}
