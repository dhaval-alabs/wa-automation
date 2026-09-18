"use client";

// The operations board. "Is anything broken right now?"
//
// Two fetches on purpose. /api/owner/stats is the register and the database
// counts — fast, and renders immediately. /api/owner/health makes live Graph
// calls for every number on the platform; it is slow and rate-limitable, so it
// arrives second and fills in. Meta having a bad day must never stop the rest
// of the board appearing.
//
// The rule the whole screen rests on: green means CHECKED AND FINE. It never
// means "could not check". Those render differently, because an alerts board
// that reports an unreachable Meta as healthy is worse than no board.

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { Loader2, RefreshCw, AlertTriangle, CircleCheck, CircleDashed, HelpCircle, CreditCard } from "lucide-react";
import { rupees } from "@/lib/money";

type Limit = { used: number; limit: number | null; exceeded: boolean; pctUsed: number | null };
type Tenant = {
  id: string; name: string; slug: string; status: string; createdAt: string;
  plan: { tier: string; name: string; includedSeats: number; features: string[] } | null;
  planMissing: boolean;
  trialEndsAt: string | null; renewsAt: string | null; graceUntil: string | null; gstin: string | null;
  limits: { seats: Limit; numbers: Limit; messages: Limit } | null;
  charge: {
    basePaise: number | null; excessSeats: number; seatsPaise: number | null;
    subtotalPaise: number | null; gstPaise: number | null; totalPaise: number | null; unpriced: boolean;
  };
  stats: {
    channels: number; members: number; conversations: number; escalated: number;
    needsReply: number; messages30d: number; lastInboundAt: string | null; partial: boolean;
  };
};
type Totals = {
  tenants: number; priced: number; unpriced: number; mrrPaise: number;
  byTier: Record<string, number>; trialsEndingSoon: number; inGrace: number;
};
type Check = { key: string; label: string; ok: boolean; warn?: boolean; detail: string; tenantId: string };

const PLATFORM_KEYS = new Set(["cron", "inbound", "lsq", "crmsync"]);

const STATUS_STYLE: Record<string, string> = {
  active: "bg-brand-50 text-brand-700",
  trialing: "bg-amber-50 text-amber-700",
  grace: "bg-amber-100 text-amber-800",
  suspended: "bg-red-50 text-red-700",
  cancelled: "bg-slate-100 text-slate-500",
};

// Usage against a limit. An unlimited limit shows the count and the word,
// never a percentage — there is no percentage of infinity, and a bar that
// looked 0% full would read as "barely used" rather than "uncapped".
function LimitBar({ label, l }: { label: string; l: Limit | undefined }) {
  if (!l) return <Metric label={label} value={0} partial />;
  const pct = l.pctUsed === null ? 0 : Math.min(100, l.pctUsed);
  const tone = l.exceeded ? "bg-red-500" : pct >= 80 ? "bg-amber-500" : "bg-brand-600";
  return (
    <div className="min-w-0">
      <p className={`text-sm font-bold tabular-nums leading-tight ${l.exceeded ? "text-red-600" : "text-ink-900"}`}>
        {l.used.toLocaleString()}
        <span className="text-ink-400 font-semibold"> / {l.limit === null ? "\u221e" : l.limit.toLocaleString()}</span>
      </p>
      <p className="text-[10px] font-bold text-slate-400 uppercase truncate">{label}</p>
      <div className="mt-1 h-1 rounded-full bg-line overflow-hidden">
        {l.limit !== null && <div className={`h-full ${tone}`} style={{ width: `${pct}%` }} />}
      </div>
    </div>
  );
}

function ago(iso: string | null): string {
  if (!iso) return "never";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 60) return `${m}m ago`;
  if (m < 60 * 48) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
}

// A count that could not be read shows a dash. "No conversations" and "we
// could not ask" are different facts and only one of them is reassuring.
function Metric({ label, value, partial, tone }: { label: string; value: number; partial: boolean; tone?: "warn" }) {
  return (
    <div className="min-w-0">
      <p className={`text-lg font-bold tabular-nums leading-tight ${tone === "warn" && value > 0 ? "text-amber-700" : "text-ink-900"}`}>
        {partial ? "—" : value.toLocaleString()}
      </p>
      <p className="text-[10px] font-bold text-slate-400 uppercase truncate">{label}</p>
    </div>
  );
}

function CheckRow({ c }: { c: Check }) {
  const unknown = /unreachable|could not|HTTP \d/i.test(c.detail);
  const Icon = !c.ok ? AlertTriangle : unknown ? HelpCircle : c.warn ? CircleDashed : CircleCheck;
  const colour = !c.ok ? "text-red-600" : unknown ? "text-amber-600" : c.warn ? "text-amber-600" : "text-brand-600";
  return (
    <div className="flex items-start gap-2.5 py-1.5">
      <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${colour}`} />
      <div className="min-w-0">
        <p className="text-[13px] font-semibold text-ink-900 leading-tight">{c.label}</p>
        <p className="text-[11px] text-ink-500 leading-snug">{c.detail}</p>
      </div>
    </div>
  );
}

export default function OwnerBoard() {
  const [tenants, setTenants] = useState<Tenant[] | null>(null);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [plansAvailable, setPlansAvailable] = useState(true);
  const [tenantsError, setTenantsError] = useState<string | null>(null);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);

  const load = useCallback(() => {
    setTenantsError(null);
    fetch("/api/owner/stats").then(r => r.json()).then(d => {
      if (d.error) setTenantsError(d.error);
      else { setTenants(d.tenants ?? []); setTotals(d.totals ?? null); setPlansAvailable(d.plansAvailable !== false); }
    }).catch(() => setTenantsError("Could not reach the server"));

    setHealthLoading(true); setHealthError(null);
    fetch("/api/owner/health").then(r => r.json()).then(d => {
      if (d.error) setHealthError(d.error);
      else { setChecks(d.checks ?? []); setCheckedAt(d.checkedAt ?? null); }
    }).catch(() => setHealthError("Could not reach the server"))
      .finally(() => setHealthLoading(false));
  }, []);
  useEffect(() => { load(); }, [load]);

  const platform = (checks ?? []).filter(c => PLATFORM_KEYS.has(c.key));
  const forTenant = (id: string) => (checks ?? []).filter(c => c.tenantId === id && !PLATFORM_KEYS.has(c.key));
  const failing = (cs: Check[]) => cs.filter(c => !c.ok);
  const degraded = (cs: Check[]) => cs.filter(c => c.ok && c.warn);

  const totalFailing = failing(checks ?? []).length;

  return (
    <main className="min-h-screen bg-canvas p-6">
      <div className="max-w-5xl mx-auto space-y-4">
        <header className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-bold text-slate-400 uppercase">Mindbird</p>
            <h1 className="text-xl font-bold text-ink-900">Owner</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              {healthLoading
                ? "Checking every number on the platform…"
                : healthError
                ? "Number checks could not run — see below."
                : totalFailing > 0
                ? `${totalFailing} check${totalFailing === 1 ? "" : "s"} failing right now.`
                : "Nothing failing. All numbers checked and healthy."}
              {checkedAt && <span className="text-ink-400"> · as of {new Date(checkedAt).toLocaleTimeString()}</span>}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button onClick={load} disabled={healthLoading}
              className="px-3 py-1.5 rounded-control border border-line text-xs font-bold text-ink-900 hover:bg-white disabled:opacity-60 flex items-center gap-1.5">
              {healthLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Re-check
            </button>
            <Link href="/admin" className="px-3 py-1.5 rounded-control border border-line text-xs font-bold text-ink-900 hover:bg-white">
              Back to the portal
            </Link>
          </div>
        </header>

        {/* ── Commercial ── */}
        {!plansAvailable && (
          <p className="text-xs text-amber-700 bg-amber-50 rounded-control px-3 py-2">
            Plans are not set up on this deployment — apply migration <code className="font-mono">0084_plans.sql</code>.
          </p>
        )}
        {totals && plansAvailable && (
          <section className="bg-white rounded-card border border-line p-5">
            <div className="flex items-center gap-2 mb-3">
              <CreditCard className="w-4 h-4 text-slate-400" />
              <p className="text-xs font-bold text-slate-400 uppercase">Commercial</p>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
              <div className="min-w-0">
                <p className="text-lg font-bold text-ink-900 tabular-nums leading-tight">{rupees(totals.mrrPaise)}</p>
                {/* "Estimate" is load-bearing. Nothing has been invoiced, seat
                    counts move daily, and a figure presented as revenue that
                    nobody has paid is worse than no figure at all. */}
                <p className="text-[10px] font-bold text-slate-400 uppercase">MRR estimate, ex-GST</p>
              </div>
              <Metric label="Tenants" value={totals.tenants} partial={false} />
              <Metric label="Unpriced" value={totals.unpriced} partial={false} tone="warn" />
              <Metric label="Trials ending 7d" value={totals.trialsEndingSoon} partial={false} tone="warn" />
              <Metric label="In grace" value={totals.inGrace} partial={false} tone="warn" />
            </div>
            <p className="text-[11px] text-ink-400 mt-3">
              {totals.unpriced > 0
                ? `${totals.unpriced} tenant${totals.unpriced === 1 ? "" : "s"} on a tier with no price set — set prices in wa_plans and they will count towards MRR.`
                : "Every tenant is on a priced tier."}
              {" "}Estimated from current seat counts, not from anything invoiced.
            </p>
          </section>
        )}

        {/* ── Platform: not any one business's, so it sits above them ── */}
        <section className="bg-white rounded-card border border-line p-5">
          <p className="text-xs font-bold text-slate-400 uppercase mb-1">Platform</p>
          {healthLoading && <p className="text-xs text-ink-400 flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin" /> checking…</p>}
          {healthError && <p className="text-xs text-amber-700 bg-amber-50 rounded-control px-3 py-2">{healthError} — this is &quot;could not check&quot;, not &quot;all clear&quot;.</p>}
          {!healthLoading && !healthError && platform.length === 0 && <p className="text-xs text-ink-400">No platform checks reported.</p>}
          <div className="divide-y divide-line">{platform.map(c => <CheckRow key={c.key} c={c} />)}</div>
        </section>

        {/* ── Tenants ── */}
        {/* The board reads; the register writes. Kept as a separate screen so
            that nothing which suspends a customer's sending sits one stray
            click away from a page whose job is to be refreshed and scanned. */}
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-ink-900">Tenants</h2>
          <Link href="/admin/owner/tenants" className="text-xs font-medium text-brand-700 hover:text-brand-600">
            Manage tenants →
          </Link>
        </div>
        {tenantsError && (
          <p className="text-xs text-red-700 bg-red-50 rounded-control px-3 py-2">
            {tenantsError} — the register could not be read, so this is not &quot;no customers&quot;.
          </p>
        )}
        {!tenants && !tenantsError && (
          <p className="text-xs text-ink-400 flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin" /> loading the register…</p>
        )}

        {(tenants ?? []).map(t => {
          const cs = forTenant(t.id);
          const bad = failing(cs), meh = degraded(cs);
          return (
            <section key={t.id} className="bg-white rounded-card border border-line p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-ink-900 truncate">
                    {t.name}
                    <span className={`ml-2 text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${STATUS_STYLE[t.status] ?? STATUS_STYLE.cancelled}`}>{t.status}</span>
                  </p>
                  <p className="text-[11px] text-ink-400 font-mono">{t.slug} · since {new Date(t.createdAt).toLocaleDateString()}</p>
                </div>
                <span className={`shrink-0 text-xs font-bold ${bad.length ? "text-red-600" : healthLoading ? "text-ink-400" : "text-brand-700"}`}>
                  {healthLoading ? "checking…" : bad.length ? `${bad.length} failing` : meh.length ? `${meh.length} degraded` : "healthy"}
                </span>
              </div>

              {/* Plan and what it costs. "No plan" is shown as itself rather
                  than as the cheapest tier — the company's own tenant has never
                  been sold anything, and saying otherwise would invent a
                  commercial relationship and inflate MRR. */}
              <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-t border-line pt-3">
                <span className="text-xs font-bold text-ink-900">
                  {t.planMissing
                    ? <span className="text-red-600">plan &quot;{t.plan?.tier}&quot; no longer exists</span>
                    : t.plan ? t.plan.name : <span className="text-ink-400">No plan</span>}
                </span>
                {t.charge.unpriced ? (
                  <span className="text-[11px] text-amber-700">
                    {t.plan ? "price not set" : "not sold a plan"}
                  </span>
                ) : (
                  <span className="text-[11px] text-ink-500 tabular-nums">
                    {rupees(t.charge.subtotalPaise)}/mo
                    {t.charge.excessSeats > 0 && ` (${rupees(t.charge.basePaise)} + ${t.charge.excessSeats} seat${t.charge.excessSeats === 1 ? "" : "s"} \u00d7 ${rupees((t.charge.seatsPaise ?? 0) / Math.max(1, t.charge.excessSeats))})`}
                    {" · +"}{rupees(t.charge.gstPaise)} GST = <strong className="text-ink-900">{rupees(t.charge.totalPaise)}</strong>
                  </span>
                )}
                {t.trialEndsAt && <span className="text-[11px] text-amber-700">trial ends {new Date(t.trialEndsAt).toLocaleDateString()}</span>}
                {t.graceUntil && <span className="text-[11px] text-amber-800">grace until {new Date(t.graceUntil).toLocaleDateString()}</span>}
                {t.renewsAt && <span className="text-[11px] text-ink-400">renews {new Date(t.renewsAt).toLocaleDateString()}</span>}
                {t.gstin && <span className="text-[11px] text-ink-400 font-mono">{t.gstin}</span>}
              </div>

              {t.limits && (
                <div className="grid grid-cols-3 gap-4">
                  <LimitBar label="Seats" l={t.limits.seats} />
                  <LimitBar label="Numbers" l={t.limits.numbers} />
                  <LimitBar label="Msgs / mo" l={t.limits.messages} />
                </div>
              )}

              <div className="grid grid-cols-3 sm:grid-cols-6 gap-4 border-t border-line pt-3">
                <Metric label="Numbers" value={t.stats.channels} partial={t.stats.partial} />
                <Metric label="Team" value={t.stats.members} partial={t.stats.partial} />
                <Metric label="Chats" value={t.stats.conversations} partial={t.stats.partial} />
                <Metric label="Escalated" value={t.stats.escalated} partial={t.stats.partial} tone="warn" />
                <Metric label="Needs reply" value={t.stats.needsReply} partial={t.stats.partial} tone="warn" />
                <Metric label="Msgs 30d" value={t.stats.messages30d} partial={t.stats.partial} />
              </div>
              <p className="text-[11px] text-ink-400 -mt-2">
                Last inbound message {ago(t.stats.lastInboundAt)}
                {t.stats.partial && " · some counts could not be read"}
              </p>

              {/* Failing first, then degraded. Healthy checks collapse — a wall
                  of green is how a real failure gets missed. */}
              {!healthLoading && (bad.length > 0 || meh.length > 0) && (
                <div className="border-t border-line pt-2 divide-y divide-line">
                  {[...bad, ...meh].map(c => <CheckRow key={c.key} c={c} />)}
                </div>
              )}
              {!healthLoading && !healthError && cs.length > 0 && bad.length === 0 && meh.length === 0 && (
                <p className="text-[11px] text-brand-700 border-t border-line pt-2">
                  {cs.length} checks run against this tenant&apos;s numbers, all healthy.
                </p>
              )}
              {!healthLoading && !healthError && cs.length === 0 && (
                <p className="text-[11px] text-ink-400 border-t border-line pt-2">
                  No numbers to check on this tenant.
                </p>
              )}
            </section>
          );
        })}

        <p className="text-[11px] text-ink-400 px-1">
          Send failures, dead CRM syncs per tenant, stuck escalations and silent channels land here next.
        </p>
      </div>
    </main>
  );
}
