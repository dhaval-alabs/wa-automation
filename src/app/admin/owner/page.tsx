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
import { Loader2, RefreshCw, AlertTriangle, CircleCheck, CircleDashed, HelpCircle } from "lucide-react";

type Tenant = {
  id: string; name: string; slug: string; status: string; createdAt: string;
  stats: {
    channels: number; members: number; conversations: number; escalated: number;
    needsReply: number; messages30d: number; lastInboundAt: string | null; partial: boolean;
  };
};
type Check = { key: string; label: string; ok: boolean; warn?: boolean; detail: string; tenantId: string };

const PLATFORM_KEYS = new Set(["cron", "inbound", "lsq", "crmsync"]);

const STATUS_STYLE: Record<string, string> = {
  active: "bg-brand-50 text-brand-700",
  trialing: "bg-amber-50 text-amber-700",
  suspended: "bg-red-50 text-red-700",
  cancelled: "bg-slate-100 text-slate-500",
};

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
  const [tenantsError, setTenantsError] = useState<string | null>(null);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);

  const load = useCallback(() => {
    setTenantsError(null);
    fetch("/api/owner/stats").then(r => r.json()).then(d => {
      if (d.error) setTenantsError(d.error); else setTenants(d.tenants ?? []);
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

        {/* ── Platform: not any one business's, so it sits above them ── */}
        <section className="bg-white rounded-card border border-line p-5">
          <p className="text-xs font-bold text-slate-400 uppercase mb-1">Platform</p>
          {healthLoading && <p className="text-xs text-ink-400 flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin" /> checking…</p>}
          {healthError && <p className="text-xs text-amber-700 bg-amber-50 rounded-control px-3 py-2">{healthError} — this is &quot;could not check&quot;, not &quot;all clear&quot;.</p>}
          {!healthLoading && !healthError && platform.length === 0 && <p className="text-xs text-ink-400">No platform checks reported.</p>}
          <div className="divide-y divide-line">{platform.map(c => <CheckRow key={c.key} c={c} />)}</div>
        </section>

        {/* ── Tenants ── */}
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
