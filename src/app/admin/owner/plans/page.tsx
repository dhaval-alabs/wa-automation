"use client";

// Plans — what each business is on, what it is using, and what that is worth.
//
// Usage against limits is the point of this screen rather than the prices: a
// tenant at 95% of its seat limit is a conversation to have this week, and that
// is invisible on any screen that shows only the tier name.
//
// Limits are DISPLAYED, not enforced. Nothing stops a tenant exceeding one
// today, so the bars are an early warning rather than a control, and the screen
// says so instead of implying otherwise.

import Link from "next/link";
import { CreditCard } from "lucide-react";
import { rupees } from "@/lib/money";
import { useOwnerData, type Limit } from "../_data";
import Catalogue from "./_catalogue";
import { Badge, EmptyState, ErrorNote, PageHead, Panel, Spinner, STATUS_TONE, shortDate } from "../_ui";

function LimitBar({ label, l }: { label: string; l: Limit | undefined }) {
  if (!l) return null;
  // A null limit is UNLIMITED, which is not the same as a limit of zero.
  const pct = l.pctUsed;
  const tone = l.exceeded ? "bg-red-600" : pct !== null && pct >= 80 ? "bg-amber-500" : "bg-brand-600";
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] font-medium text-ink-600">{label}</span>
        <span className={`text-[11px] tabular-nums font-semibold ${l.exceeded ? "text-red-700" : "text-ink-900"}`}>
          {l.used}{l.limit === null ? "" : ` / ${l.limit}`}
        </span>
      </div>
      {l.limit === null ? (
        <p className="text-[10px] text-ink-400 mt-0.5">unlimited</p>
      ) : (
        <div className="h-1.5 rounded-full bg-canvas mt-1 overflow-hidden">
          <div className={`h-full ${tone}`} style={{ width: `${Math.min(100, pct ?? 0)}%` }} />
        </div>
      )}
    </div>
  );
}

export default function Plans() {
  const d = useOwnerData();

  return (
    <div className="space-y-4">
      <PageHead title="Plans" subtitle="What each tier costs, what each business is on, and what it is using." />

      {/* The catalogue first: a price that is not set is the reason a tenant
          below reads "unpriced", so the fix belongs above the symptom. */}
      <Catalogue />

      {d.statsError && <ErrorNote>{d.statsError}</ErrorNote>}
      {!d.plansAvailable && (
        <div className="rounded-control border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-700">
          Plans are not set up on this deployment — apply <code className="font-mono">0084_plans.sql</code>.
        </div>
      )}

      {d.totals && (
        <Panel title="Across the platform">
          <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
            <div>
              <p className="text-xl font-bold text-ink-900 tabular-nums">{rupees(d.totals.mrrPaise)}</p>
              <p className="text-[11px] text-ink-600">MRR estimate, ex-GST</p>
            </div>
            {Object.entries(d.totals.byTier).map(([tier, n]) => (
              <div key={tier}>
                <p className="text-xl font-bold text-ink-900 tabular-nums">{n}</p>
                <p className="text-[11px] text-ink-600">on {tier}</p>
              </div>
            ))}
          </div>
          <p className="text-[11px] text-ink-600 mt-3">
            Limits below are shown, not enforced — nothing stops a business exceeding one today.
          </p>
        </Panel>
      )}

      {!d.tenants ? (
        <div className="flex items-center justify-center gap-2 py-8 text-sm text-ink-600"><Spinner /> loading…</div>
      ) : d.tenants.length === 0 ? (
        <Panel><EmptyState icon={<CreditCard className="w-6 h-6" />} title="No businesses yet" /></Panel>
      ) : d.tenants.map(t => (
        <Panel key={t.id}
          title={t.name}
          sub={t.plan ? t.plan.name : t.planMissing ? "on a tier that no longer exists" : "no plan sold"}
          action={
            <div className="flex items-center gap-2">
              <Badge tone={STATUS_TONE[t.status] ?? "muted"}>{t.status}</Badge>
              <Link href={`/admin/owner/tenants?open=${t.id}`} className="text-xs font-semibold text-brand-700 hover:text-brand-600">
                Edit →
              </Link>
            </div>
          }>
          {t.planMissing && (
            <div className="mb-3 rounded-control border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
              This business points at a tier that is not in the catalogue — somebody removed a plan row that is still in use.
            </div>
          )}

          <div className="grid sm:grid-cols-2 gap-x-8 gap-y-3">
            <div className="space-y-2.5">
              {t.limits ? (
                <>
                  <LimitBar label="Seats" l={t.limits.seats} />
                  <LimitBar label="Numbers" l={t.limits.numbers} />
                  <LimitBar label="Messages this month" l={t.limits.messages} />
                </>
              ) : (
                <p className="text-xs text-ink-600">No plan, so there is nothing to measure against.</p>
              )}
            </div>

            <dl className="space-y-1 text-sm self-start">
              {t.charge.unpriced ? (
                <p className="text-xs text-amber-700">
                  This tier has no price set, so it contributes nothing to MRR. That is &ldquo;unpriced&rdquo;,
                  not &ldquo;free&rdquo; — the difference matters when you invoice.
                </p>
              ) : (
                <>
                  <Row k="Base" v={rupees(t.charge.basePaise ?? 0)} />
                  {t.charge.excessSeats > 0 && (
                    <Row k={`Extra seats (${t.charge.excessSeats})`} v={rupees(t.charge.seatsPaise ?? 0)} />
                  )}
                  <Row k="GST 18%" v={rupees(t.charge.gstPaise ?? 0)} />
                  <Row k="Total / month" v={rupees(t.charge.totalPaise ?? 0)} bold />
                </>
              )}
              {t.trialEndsAt && <Row k="Trial ends" v={shortDate(t.trialEndsAt)} />}
              {t.renewsAt && <Row k="Renews" v={shortDate(t.renewsAt)} />}
              {t.graceUntil && <Row k="Grace until" v={shortDate(t.graceUntil)} />}
            </dl>
          </div>
        </Panel>
      ))}
    </div>
  );
}

function Row({ k, v, bold }: { k: string; v: string; bold?: boolean }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-xs text-ink-600">{k}</dt>
      <dd className={`text-xs tabular-nums ${bold ? "font-bold text-ink-900" : "text-ink-900"}`}>{v}</dd>
    </div>
  );
}
