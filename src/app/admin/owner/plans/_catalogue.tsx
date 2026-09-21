"use client";

// The plan catalogue — what each tier costs and what it includes.
//
// This screen did not exist. 0084 seeded three tiers with NULL prices and there
// was no way to set one outside the SQL editor, which is why all three are
// still unpriced. An unpriced tier contributes nothing to MRR and cannot be
// invoiced, so the absence of this panel was the thing standing between the
// product and charging anybody for it.
//
// Blank price means UNPRICED, not free, and the screen keeps saying so —
// because ₹0 and "we have not decided" look identical in a total and mean
// entirely different things when the invoice goes out.

import { useCallback, useEffect, useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { rupees } from "@/lib/money";
import { Badge, EmptyState, ErrorNote, Panel, Spinner } from "../_ui";

interface Plan {
  tier: string; name: string;
  basePricePaise: number | null; pricePerSeatPaise: number | null;
  includedSeats: number; maxNumbers: number | null; maxMessagesMonth: number | null;
  features: string[];
}

const inp = "w-full border border-line rounded-control px-2.5 py-1.5 text-sm text-ink-900 placeholder:text-ink-400 tabular-nums";
// Paise → the rupee string a person edits. Empty for unpriced, so the field is
// blank rather than showing a 0 that would read as "free".
const toField = (paise: number | null): string => (paise === null ? "" : String(paise / 100));
const numField = (n: number | null): string => (n === null ? "" : String(n));

export default function Catalogue() {
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [available, setAvailable] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch("/api/owner/plans", { cache: "no-store" })
      .then(r => r.json())
      .then(d => {
        if (d.error) { setError(d.error); return; }
        setError(null);
        setPlans(d.plans ?? []);
        setAvailable(d.available !== false);
      })
      .catch(() => setError("Could not load the plan catalogue."));
  }, []);
  useEffect(load, [load]);

  const unpriced = (plans ?? []).filter(p => p.basePricePaise === null).length;

  return (
    <Panel
      title="Plan catalogue"
      sub="What each tier costs. Blank price means not priced yet — which is not the same as free."
      action={unpriced > 0 ? <Badge tone="warn">{unpriced} unpriced</Badge> : <Badge tone="ok">all priced</Badge>}
      pad={false}
    >
      {error && <div className="p-3"><ErrorNote>{error}</ErrorNote></div>}
      {!available && (
        <div className="m-3 rounded-control border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-700">
          Plans are not set up on this deployment — apply <code className="font-mono">0084_plans.sql</code>.
        </div>
      )}
      {!plans && !error && <div className="flex items-center justify-center gap-2 py-8 text-sm text-ink-600"><Spinner /> loading…</div>}
      {plans?.length === 0 && <EmptyState title="No tiers in the catalogue" body="0084 seeds three; if this is empty the migration has not run." />}
      {plans && plans.length > 0 && (
        <div className="divide-y divide-line">
          {plans.map(p => <PlanRow key={p.tier} plan={p} onSaved={load} />)}
        </div>
      )}
      {unpriced > 0 && (
        <p className="px-4 py-3 text-[11px] text-ink-600 border-t border-line">
          An unpriced tier contributes nothing to the MRR figure below and cannot be invoiced. That is
          reported as &ldquo;unpriced&rdquo; rather than ₹0 everywhere on purpose.
        </p>
      )}
    </Panel>
  );
}

function PlanRow({ plan, onSaved }: { plan: Plan; onSaved: () => void }) {
  const [name, setName] = useState(plan.name);
  const [base, setBase] = useState(toField(plan.basePricePaise));
  const [seat, setSeat] = useState(toField(plan.pricePerSeatPaise));
  const [seats, setSeats] = useState(String(plan.includedSeats));
  const [numbers, setNumbers] = useState(numField(plan.maxNumbers));
  const [msgs, setMsgs] = useState(numField(plan.maxMessagesMonth));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const dirty =
    name !== plan.name || base !== toField(plan.basePricePaise) || seat !== toField(plan.pricePerSeatPaise) ||
    seats !== String(plan.includedSeats) || numbers !== numField(plan.maxNumbers) || msgs !== numField(plan.maxMessagesMonth);

  // "" means unlimited for a limit, and unpriced for a price. Both are sent as
  // null rather than omitted, because omitting a key means "leave it alone" and
  // clearing a field has to be able to actually clear it.
  const orNull = (s: string) => (s.trim() === "" ? null : Number(s));

  async function save() {
    setBusy(true); setMsg(null); setSaved(false);
    try {
      const res = await fetch("/api/owner/plans", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: plan.tier, name,
          baseRupees: base.trim() === "" ? null : base,
          seatRupees: seat.trim() === "" ? null : seat,
          includedSeats: Number(seats) || 1,
          maxNumbers: orNull(numbers),
          maxMessagesMonth: orNull(msgs),
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg(d.error || "Could not save"); return; }
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      onSaved();
    } finally { setBusy(false); }
  }

  const priced = base.trim() !== "";

  return (
    <div className="px-4 py-3.5">
      <div className="flex items-center gap-2 mb-2.5">
        <code className="text-[11px] font-mono font-bold text-ink-400 uppercase">{plan.tier}</code>
        {!priced && <Badge tone="warn">unpriced</Badge>}
        {priced && <span className="text-[11px] text-ink-600 tabular-nums">{rupees(Math.round(Number(base) * 100))}/mo + GST</span>}
      </div>

      <div className="grid gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        <Field label="Name"><input className={inp} value={name} onChange={e => setName(e.target.value)} /></Field>
        <Field label="Base ₹/month" hint="blank = unpriced">
          <input className={inp} value={base} onChange={e => setBase(e.target.value)} placeholder="not set" inputMode="decimal" />
        </Field>
        <Field label="Extra seat ₹" hint="blank = unpriced">
          <input className={inp} value={seat} onChange={e => setSeat(e.target.value)} placeholder="not set" inputMode="decimal" />
        </Field>
        <Field label="Seats included">
          <input className={inp} value={seats} onChange={e => setSeats(e.target.value)} inputMode="numeric" />
        </Field>
        <Field label="Numbers" hint="blank = unlimited">
          <input className={inp} value={numbers} onChange={e => setNumbers(e.target.value)} placeholder="unlimited" inputMode="numeric" />
        </Field>
        <Field label="Messages/month" hint="blank = unlimited">
          <input className={inp} value={msgs} onChange={e => setMsgs(e.target.value)} placeholder="unlimited" inputMode="numeric" />
        </Field>
      </div>

      <div className="flex items-center gap-3 mt-2.5">
        <button
          onClick={save}
          disabled={!dirty || busy}
          className="px-3 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-40 flex items-center gap-1.5">
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : saved ? <Check className="w-3.5 h-3.5" /> : null}
          {saved ? "Saved" : "Save"}
        </button>
        {msg && <span className="text-xs text-red-700">{msg}</span>}
        {dirty && !msg && <span className="text-[11px] text-ink-400">unsaved changes</span>}
      </div>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="min-w-0">
      <span className="block text-[10px] font-bold text-ink-400 mb-1">
        {label}{hint && <span className="font-medium normal-case"> · {hint}</span>}
      </span>
      {children}
    </label>
  );
}
