"use client";

// Health — every check, grouped by who it belongs to.
//
// Today shows only what is wrong. This shows everything, including the checks
// that passed, because "is X being monitored at all?" is a different question
// from "is X broken?" and the second is only trustworthy if you can answer the
// first.

import { RefreshCw } from "lucide-react";
import { useOwnerData, platformChecks, tenantChecks } from "../_data";
import { Badge, CheckRow, EmptyState, ErrorNote, PageHead, Panel, Spinner, STATUS_TONE } from "../_ui";

export default function Health() {
  const d = useOwnerData();
  const platform = platformChecks(d.checks);
  const failing = (d.checks ?? []).filter(c => !c.ok).length;

  return (
    <div className="space-y-4">
      <PageHead
        title="Health"
        subtitle={
          d.healthLoading ? "Checking every number on the platform…"
          : d.healthError ? "Checks could not run."
          : failing ? `${failing} failing.`
          : "Everything checked and healthy."
        }
        action={
          <button onClick={d.reload} disabled={d.healthLoading}
            className="shrink-0 px-3 py-1.5 rounded-control border border-line bg-white text-xs font-semibold text-ink-900 hover:border-brand-500 disabled:opacity-60 flex items-center gap-1.5">
            {d.healthLoading ? <Spinner /> : <RefreshCw className="w-3.5 h-3.5" />} Re-check
          </button>
        }
      />

      {d.healthError && <ErrorNote>{d.healthError} — these checks did not run, which is not the same as passing.</ErrorNote>}

      <Panel title="Platform" sub="Cron, inbound delivery, CRM sync — shared, not any one business's." pad={false}>
        {platform.length === 0 && !d.healthLoading
          ? <EmptyState title="No platform checks reported" body="The health endpoint returned nothing for the platform itself." />
          : <div className="divide-y divide-line">{platform.map(c => <CheckRow key={c.key} c={c} />)}</div>}
      </Panel>

      {(d.tenants ?? []).map(t => {
        const checks = tenantChecks(d.checks, t.id);
        return (
          <Panel key={t.id} title={t.name} sub={`/${t.slug}`} pad={false}
            action={<Badge tone={STATUS_TONE[t.status] ?? "muted"}>{t.status}</Badge>}>
            {checks.length === 0
              ? <EmptyState title="Nothing to check"
                  body="This business has no WhatsApp numbers connected yet, so there is nothing to test." />
              : <div className="divide-y divide-line">{checks.map(c => <CheckRow key={`${t.id}:${c.key}`} c={c} />)}</div>}
          </Panel>
        );
      })}

      {d.healthLoading && !d.checks && (
        <div className="flex items-center justify-center gap-2 py-8 text-sm text-ink-600"><Spinner /> running checks…</div>
      )}
    </div>
  );
}
