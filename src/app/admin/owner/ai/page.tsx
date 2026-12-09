"use client";

// AI spend — what AI costs Mindbird, per business and overall, and what we
// collect for it.
//
// Three costs are kept apart on purpose (aispend.ts): Mindbird AI sold to
// businesses, the company's own AI, and businesses on their own key (their
// bill, shown for comparison, never counted as ours). Cost comes from the
// tokens Google reported on each call; revenue is at list price.

import { useEffect, useMemo, useState } from "react";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { Badge, ErrorNote, Loading, MetricTile, PageHead, Panel, Spinner, Table, Td, Th, type Tone } from "../_ui";

interface TenantAi {
  id: string; name: string; plan: string | null; status: string;
  mode: "managed" | "own" | "company";
  allowanceCredits: number | null; usedCredits: number; calls: number;
  managedCostPaise: number; ownKeyCostPaise: number; companyCostPaise: number;
  aiPackRevenuePaise: number; subscriptionPaise: number; aiMarginPaise: number; costSharePct: number | null;
}
interface Data {
  period: string; ready: boolean; estimated: boolean; basis: string;
  totals: {
    ourCostPaise: number; managedCostPaise: number; companyCostPaise: number; ownKeyCostPaise: number;
    aiPackRevenuePaise: number; subscriptionPaise: number; aiMarginPaise: number;
    calls: number; inputTokens: number; outputTokens: number;
  };
  tenants: TenantAi[];
  byModel: { model: string; provider: string; calls: number; costPaise: number; inputTokens: number; outputTokens: number }[];
  byPurpose: { purpose: string; calls: number; costPaise: number }[];
  byDay: { day: string; managedPaise: number; companyPaise: number; ownPaise: number }[];
  settings: { creditPaise: number; usdInr: number; burstPer10Min: number; platformBudgetInr: number | null; separateManagedKey: boolean };
}

/** Paise to rupees. AI costs are small, so paise show until ₹100. */
const rupees = (paise: number) => {
  const r = paise / 100;
  const sign = r < 0 ? "−" : "";
  const a = Math.abs(r);
  return a < 100
    ? `${sign}₹${a.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : `${sign}₹${Math.round(a).toLocaleString("en-IN")}`;
};
const num = (n: number) => n.toLocaleString("en-IN");
const tokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));

const PURPOSE: Record<string, string> = {
  reply: "AI replies", rewrite: "Question rewrite", tone: "Tone pass", classify: "Flow checks",
  followup: "Follow-ups", brief: "Briefs and digest", transform: "Text tools", embed: "Knowledge-base search",
  voice: "Voice notes", askdata: "Ask your data", audit: "Answer checks",
};
const MODE: Record<TenantAi["mode"], { label: string; tone: Tone }> = {
  managed: { label: "Mindbird AI", tone: "info" },
  own: { label: "Own key", tone: "muted" },
  company: { label: "Company", tone: "ok" },
};

function lastMonths(n: number): string[] {
  const out: string[] = [];
  const d = new Date();
  for (let i = 0; i < n; i++) {
    const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1));
    out.push(`${m.getUTCFullYear()}-${String(m.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}
const monthLabel = (p: string) => new Date(`${p}-01T00:00:00Z`).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

export default function AiSpend() {
  const months = useMemo(() => lastMonths(6), []);
  const [period, setPeriod] = useState(months[0]);
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setLoading(true);
    fetch(`/api/owner/ai-spend?period=${period}`)
      .then(r => r.json())
      .then(j => { if (!live) return; if (j.error) setErr(j.error); else { setD(j); setErr(""); } })
      .catch(() => live && setErr("AI spend could not be read."))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [period, tick]);

  const peak = Math.max(1, ...(d?.byDay ?? []).map(x => x.managedPaise + x.companyPaise));
  const t = d?.totals;

  return (
    <div className="space-y-4">
      <PageHead
        title="AI spend"
        subtitle={loading ? "Adding it up…" : t ? `${rupees(t.ourCostPaise)} of AI cost in ${monthLabel(period)}.` : "What AI costs us, and what we collect for it."}
        action={
          <div className="flex items-center gap-2">
            <select value={period} onChange={e => setPeriod(e.target.value)} aria-label="Month"
              className="px-2.5 py-1.5 rounded-control border border-line bg-white text-xs font-semibold text-ink-900">
              {months.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </select>
            <button onClick={() => setTick(x => x + 1)} disabled={loading}
              className="shrink-0 px-3 py-1.5 rounded-control border border-line bg-white text-xs font-semibold text-ink-900 hover:border-brand-500 disabled:opacity-60 flex items-center gap-1.5">
              {loading ? <Spinner /> : <RefreshCw className="w-3.5 h-3.5" />} Refresh
            </button>
          </div>
        }
      />

      {err && <ErrorNote>{err}</ErrorNote>}

      {d && !d.ready && (
        <ErrorNote>AI spend is not being recorded yet. Run migration 0129 in Supabase; until then Mindbird AI stays off for businesses without their own key.</ErrorNote>
      )}

      {d?.estimated && (
        <div className="rounded-card border border-amber-200 bg-amber-50 px-4 py-3 flex gap-2.5">
          <TriangleAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          <p className="text-xs text-amber-900 leading-relaxed">
            <b>Estimates, not invoices.</b> {d.basis} Rupees at ₹{d.settings.usdInr} per US dollar.
          </p>
        </div>
      )}

      {loading && !d ? <Loading what="AI spend" /> : d && t && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <MetricTile label="Our AI cost" value={rupees(t.ourCostPaise)} sub={`${rupees(t.managedCostPaise)} businesses · ${rupees(t.companyCostPaise)} company`} />
            <MetricTile label="AI credits sold" value={rupees(t.aiPackRevenuePaise)} sub="AI packs this month, list price" />
            <MetricTile label="AI margin" value={rupees(t.aiMarginPaise)} sub="AI packs minus businesses' AI cost"
              tone={t.aiMarginPaise < 0 ? "warn" : undefined} />
            <MetricTile label="On their own keys" value={rupees(t.ownKeyCostPaise)} sub="their bill, not ours" />
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <MetricTile label="Subscription revenue" value={rupees(t.subscriptionPaise)} sub="plans and add-ons, paying accounts" />
            <MetricTile label="AI cost of that"
              value={t.subscriptionPaise > 0 ? `${Math.round((t.managedCostPaise / t.subscriptionPaise) * 1000) / 10}%` : "—"}
              sub="businesses' AI cost ÷ subscription" />
            <MetricTile label="AI calls" value={num(t.calls)} sub={`${tokens(t.inputTokens)} in · ${tokens(t.outputTokens)} out`} />
            <MetricTile label="One AI credit" value={rupees(d.settings.creditPaise)} sub="of real AI cost, about one reply" />
          </div>

          <Panel title={`AI cost per day · ${monthLabel(d.period)}`} sub="Our cost only: businesses on Mindbird AI and the company.">
            {t.ourCostPaise === 0 ? (
              <p className="text-xs text-ink-600">No AI cost recorded this month.</p>
            ) : (
              <>
                <div className="flex items-end gap-px h-28" role="img" aria-label={`AI cost per day in ${monthLabel(d.period)}, ${rupees(t.ourCostPaise)} in total`}>
                  {d.byDay.map(x => {
                    const total = x.managedPaise + x.companyPaise;
                    return (
                      <div key={x.day} title={`${x.day}: ${rupees(x.managedPaise)} businesses, ${rupees(x.companyPaise)} company`}
                        className="flex-1 min-w-px flex flex-col justify-end h-full">
                        <div className="bg-brand-500/80 rounded-t-sm" style={{ height: `${(x.managedPaise / peak) * 100}%` }} />
                        <div className="bg-ink-400/60" style={{ height: `${total ? (x.companyPaise / peak) * 100 : 0}%` }} />
                      </div>
                    );
                  })}
                </div>
                <div className="flex justify-between text-[11px] text-ink-400 mt-2 font-mono">
                  <span>{d.byDay[0]?.day}</span>
                  <span className="flex gap-3 font-sans">
                    <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-brand-500/80" /> Businesses</span>
                    <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-ink-400/60" /> Company</span>
                  </span>
                  <span>{d.byDay[d.byDay.length - 1]?.day}</span>
                </div>
              </>
            )}
          </Panel>

          <Panel title="By business" sub="Credits are used only on Mindbird AI. A business on its own key is billed by its provider." pad={false}>
            {d.tenants.length === 0 ? (
              <p className="text-xs text-ink-600 p-4">No businesses yet.</p>
            ) : (
              <Table head={<>
                <Th>Business</Th><Th>AI</Th><Th align="right">Credits used</Th><Th align="right">Our cost</Th>
                <Th align="right">AI packs</Th><Th align="right">AI margin</Th><Th align="right">Subscription</Th><Th align="right">AI share</Th>
              </>}>
                {d.tenants.map(r => {
                  const pct = r.allowanceCredits ? Math.min(100, Math.round((r.usedCredits / r.allowanceCredits) * 100)) : null;
                  const cost = r.mode === "company" ? r.companyCostPaise : r.managedCostPaise;
                  return (
                    <tr key={r.id} className="border-b border-line last:border-0 align-top">
                      <Td>
                        <div className="font-medium text-ink-900">{r.name}</div>
                        <div className="text-[11px] text-ink-400">{r.plan ?? "no plan"} · {r.status}</div>
                      </Td>
                      <Td><Badge tone={MODE[r.mode].tone}>{MODE[r.mode].label}</Badge></Td>
                      <Td align="right" nums>
                        {r.mode === "managed" ? (
                          <div className="min-w-[110px]">
                            <div>{num(r.usedCredits)}{r.allowanceCredits === null ? "" : ` / ${num(r.allowanceCredits)}`}</div>
                            {pct !== null && (
                              <div className="h-1 mt-1 rounded-full bg-canvas overflow-hidden">
                                <div className={`h-full rounded-full ${pct >= 100 ? "bg-red-500" : pct >= 80 ? "bg-amber-500" : "bg-brand-500"}`} style={{ width: `${pct}%` }} />
                              </div>
                            )}
                          </div>
                        ) : r.mode === "own" ? (
                          <span className="text-ink-400" title="What it would have cost on our key">{rupees(r.ownKeyCostPaise)} theirs</span>
                        ) : "no ceiling"}
                      </Td>
                      <Td align="right" nums>{rupees(cost)}</Td>
                      <Td align="right" nums>{r.aiPackRevenuePaise ? rupees(r.aiPackRevenuePaise) : "—"}</Td>
                      <Td align="right" nums className={r.mode === "managed" && r.aiMarginPaise < 0 ? "text-amber-700" : ""}>
                        {r.mode === "managed" ? rupees(r.aiMarginPaise) : "—"}
                      </Td>
                      <Td align="right" nums>{r.subscriptionPaise ? rupees(r.subscriptionPaise) : "—"}</Td>
                      <Td align="right" nums>{r.costSharePct === null ? "—" : `${r.costSharePct}%`}</Td>
                    </tr>
                  );
                })}
              </Table>
            )}
          </Panel>

          <div className="grid lg:grid-cols-2 gap-4">
            <Panel title="By model" pad={false}>
              {d.byModel.length === 0 ? <p className="text-xs text-ink-600 p-4">Nothing recorded this month.</p> : (
                <Table head={<><Th>Model</Th><Th align="right">Calls</Th><Th align="right">Tokens</Th><Th align="right">Cost</Th></>}>
                  {d.byModel.map(m => (
                    <tr key={`${m.provider}:${m.model}`} className="border-b border-line last:border-0">
                      <Td><span className="font-mono text-xs">{m.model}</span></Td>
                      <Td align="right" nums>{num(m.calls)}</Td>
                      <Td align="right" nums>{tokens(m.inputTokens)} / {tokens(m.outputTokens)}</Td>
                      <Td align="right" nums>{rupees(m.costPaise)}</Td>
                    </tr>
                  ))}
                </Table>
              )}
            </Panel>
            <Panel title="By feature" sub="Every key, ours and theirs." pad={false}>
              {d.byPurpose.length === 0 ? <p className="text-xs text-ink-600 p-4">Nothing recorded this month.</p> : (
                <Table head={<><Th>Feature</Th><Th align="right">Calls</Th><Th align="right">Cost</Th></>}>
                  {d.byPurpose.map(p => (
                    <tr key={p.purpose} className="border-b border-line last:border-0">
                      <Td>{PURPOSE[p.purpose] ?? p.purpose}</Td>
                      <Td align="right" nums>{num(p.calls)}</Td>
                      <Td align="right" nums>{rupees(p.costPaise)}</Td>
                    </tr>
                  ))}
                </Table>
              )}
            </Panel>
          </div>

          <Panel title="Caps in force" sub="Set in Vercel environment variables.">
            <ul className="text-xs text-ink-600 space-y-1.5">
              <li>One AI credit = <b>{rupees(d.settings.creditPaise)}</b> of real AI cost (AI_CREDIT_PAISE).</li>
              <li>Each business stops at its plan&apos;s credits plus its AI packs; the chat then waits for a person.</li>
              <li>Burst limit: <b>{d.settings.burstPer10Min === 0 ? "off" : `${num(d.settings.burstPer10Min)} AI calls per business in 10 minutes`}</b> (AI_BURST_PER_10_MIN).</li>
              <li>Platform budget: <b>{d.settings.platformBudgetInr === null ? "not set" : `₹${num(d.settings.platformBudgetInr)} a month across all businesses`}</b> (AI_PLATFORM_MONTHLY_BUDGET_INR).</li>
              <li>{d.settings.separateManagedKey
                ? <>Businesses run on <b>Mindbird&apos;s own Google project</b> (MANAGED_GEMINI_API_KEY).</>
                : <>MANAGED_GEMINI_API_KEY is <b>not set</b>, so businesses without their own key get <b>no AI</b>. The company&apos;s key is never used for them.</>}</li>
            </ul>
          </Panel>
        </>
      )}
    </div>
  );
}
