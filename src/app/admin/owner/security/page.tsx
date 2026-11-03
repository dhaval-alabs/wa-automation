"use client";

// Security — how well each business is protected at sign-in, one row per
// account (lib/securitylevels.ts). People are counted, never listed: the owner
// needs to know which accounts to chase, not every business's staff list.

import { useCallback, useEffect, useState } from "react";
import { RefreshCw, ShieldCheck } from "lucide-react";
import { LEVEL_LABEL, LEVEL_ORDER, type AccountSecurity, type SecurityLevel } from "@/lib/securitylevels";
import { Badge, EmptyState, ErrorNote, Loading, MetricTile, PageHead, Panel, Spinner, Table, Td, Th, ago, type Tone } from "../_ui";

type Row = AccountSecurity & { tenantId: string; name: string; slug: string; status: string };
type Report = { available: boolean; problem: string | null; accounts: Row[]; checkedAt: string };

const LEVEL_TONE: Record<SecurityLevel, Tone> = {
  high: "bad", partial: "warn", good: "info", secure: "ok", empty: "muted",
};

const of = (n: number, total: number) => (total ? `${n} of ${total}` : "—");

export default function Security() {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<SecurityLevel | "all">("all");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch("/api/owner/security");
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      setReport(d); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  const accounts = report?.accounts ?? [];
  const count = (l: SecurityLevel) => accounts.filter(a => a.level === l).length;
  const shown = filter === "all" ? accounts : accounts.filter(a => a.level === filter);
  const high = count("high");

  return (
    <div className="space-y-4">
      <PageHead
        title="Security"
        subtitle={
          loading && !report ? "Reading every account's sign-in protection…"
          : error ? "Couldn't read sign-in security."
          : report && !report.available ? "Not available yet."
          : high ? `${high} account${high === 1 ? "" : "s"} at high risk.`
          : "No account has an admin on a password alone."
        }
        action={
          <button onClick={load} disabled={loading}
            className="shrink-0 px-3 py-1.5 rounded-control border border-line bg-white text-xs font-semibold text-ink-900 hover:border-brand-500 disabled:opacity-60 flex items-center gap-1.5">
            {loading ? <Spinner /> : <RefreshCw className="w-3.5 h-3.5" />} Refresh
          </button>
        }
      />

      {error && <ErrorNote>{error}. Nothing is shown rather than a guess.</ErrorNote>}
      {report && !report.available && <ErrorNote>{report.problem}</ErrorNote>}

      {report?.available && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {(["high", "partial", "good", "secure"] as SecurityLevel[]).map(l => (
              <button key={l} onClick={() => setFilter(f => (f === l ? "all" : l))} className={`text-left rounded-control ${filter === l ? "ring-2 ring-brand-500" : ""}`}>
                <MetricTile label={LEVEL_LABEL[l]} value={count(l)} tone={LEVEL_TONE[l]} sub={filter === l ? "Showing only these" : "Show only these"} />
              </button>
            ))}
          </div>

          <Panel title={filter === "all" ? "Every account" : LEVEL_LABEL[filter]}
            sub="One row per business. Riskiest first. People are counted, not listed." pad={false}
            action={filter !== "all" ? <button onClick={() => setFilter("all")} className="text-xs font-semibold text-brand-700 hover:underline">Show all</button> : undefined}>
            {shown.length === 0
              ? <EmptyState icon={<ShieldCheck className="w-6 h-6" />} title="No accounts here" body={filter === "all" ? "No businesses are registered yet." : "No business is at this level right now."} />
              : (
                <Table head={<tr>
                  <Th>Account</Th><Th>Level</Th><Th align="right">Second factor</Th><Th align="right">Admins covered</Th>
                  <Th align="right">Passkeys</Th><Th align="right">Recovery number</Th>
                </tr>}>
                  {[...shown].sort((a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level)).map(a => (
                    <tr key={a.tenantId} className="border-b border-line last:border-0 align-top">
                      <Td>
                        <p className="font-semibold text-ink-900">{a.name}</p>
                        <p className="text-[11px] text-ink-400">/{a.slug} · {a.status}</p>
                      </Td>
                      <Td>
                        <Badge tone={LEVEL_TONE[a.level]}>{LEVEL_LABEL[a.level]}</Badge>
                        <p className="text-[11px] text-ink-600 mt-1 max-w-xs">{a.reason}</p>
                      </Td>
                      <Td align="right" nums>{of(a.protectedPeople, a.people)}</Td>
                      <Td align="right" nums><span className={a.protectedAdmins < a.admins ? "text-red-700 font-semibold" : ""}>{of(a.protectedAdmins, a.admins)}</span></Td>
                      <Td align="right" nums>{of(a.withPasskey, a.people)}</Td>
                      <Td align="right" nums>{of(a.withRecovery, a.people)}</Td>
                    </tr>
                  ))}
                </Table>
              )}
          </Panel>

          <Panel title="What the levels mean">
            <ul className="text-xs text-ink-600 space-y-1.5">
              <li><Badge tone="bad">{LEVEL_LABEL.high}</Badge> At least one admin signs in with only a password. Admins control the WhatsApp numbers, keys, team and billing: chase these first.</li>
              <li><Badge tone="warn">{LEVEL_LABEL.partial}</Badge> Every admin has a second factor, but some members don&apos;t.</li>
              <li><Badge tone="info">{LEVEL_LABEL.good}</Badge> Everyone has a second factor (an authenticator app or a passkey); not everyone has a passkey yet.</li>
              <li><Badge tone="ok">{LEVEL_LABEL.secure}</Badge> Everyone has a second factor and a passkey, which can&apos;t be typed into a fake sign-in page.</li>
            </ul>
            <p className="text-[11px] text-ink-400 mt-3">Recovery numbers are shown for information: they decide whether a forgotten password can be reset, not the level. Checked {ago(report.checkedAt)}.</p>
          </Panel>
        </>
      )}

      {loading && !report && !error && <Loading what="reading sign-in security…" />}
    </div>
  );
}
