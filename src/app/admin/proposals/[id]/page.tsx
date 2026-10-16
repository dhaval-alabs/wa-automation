"use client";

// Where a person decides something an agent prepared.
//
// The whole value of the gate is in what this screen shows: not "an agent
// wants to send a broadcast, OK?" but the template, the number it goes from,
// the audience it reaches and who asked. A confirmation that does not say
// what it is confirming trains people to click it.
import { useEffect, useState, use } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, AlertTriangle, CheckCircle2, Clock } from "lucide-react";

type Proposal = {
  id: string; tool: string; args: Record<string, unknown>; preview: Record<string, unknown>;
  proposedBy: string; createdAt: string; expiresAt: string;
  decidedAt: string | null; outcome: string | null; expired: boolean; decided: boolean;
};

const TITLES: Record<string, string> = {
  broadcasts_create: "Send a broadcast",
  sequences_enroll_segment: "Enrol a group into a journey",
};

export default function ProposalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [p, setP] = useState<Proposal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/admin/proposals/${id}`).then(r => r.json())
      .then(d => (d.error ? setError(d.error) : setP(d.proposal)))
      .catch(() => setError("Could not load this proposal."));
  }, [id]);

  async function decide(outcome: "dispatched" | "declined") {
    setBusy(true); setError(null);
    try {
      const d = await fetch(`/api/admin/proposals/${id}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ outcome }),
      }).then(r => r.json());
      if (d.error) setError(d.error);
      else setDone(outcome === "dispatched" ? "Sent." : "Declined. Nothing was sent.");
    } catch { setError("Connection error."); }
    finally { setBusy(false); }
  }

  const audience = Number(p?.preview?.audience ?? 0);
  const blocked = !!p && (p.expired || p.decided);

  return (
    <div className="min-h-screen bg-canvas">
      <header className="px-6 h-14 bg-white border-b border-line flex items-center gap-3">
        <button onClick={() => router.push("/admin")} className="p-1.5 rounded-lg text-slate-400 hover:bg-canvas hover:text-ink-900" aria-label="Back">
          <ArrowLeft className="w-4 h-4" />
        </button>
        <h1 className="font-bold text-sm text-ink-900">Review what an agent prepared</h1>
      </header>

      <div className="max-w-2xl mx-auto p-6 space-y-4">
        {error && (
          <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-xs text-red-800 flex gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-px" /><span>{error}</span>
          </div>
        )}

        {done && (
          <div className="bg-brand-50 border border-brand-200 rounded-xl p-3 text-xs text-brand-800 flex gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-px" /><span>{done}</span>
          </div>
        )}

        {p && (
          <section className="bg-white border border-line rounded-xl p-4 space-y-3">
            <div>
              <p className="font-bold text-sm text-ink-900">{TITLES[p.tool] ?? p.tool}</p>
              <p className="text-[11px] text-slate-500">
                Prepared by <b>{p.proposedBy}</b> on {new Date(p.createdAt).toLocaleString()}.
                Nothing has been sent.
              </p>
            </div>

            {/* The numbers, large, because they are the decision. */}
            <div className="border border-line rounded-lg divide-y divide-line">
              {Object.entries(p.preview).map(([k, v]) => (
                <div key={k} className="px-3 py-2 flex items-baseline justify-between gap-4">
                  <span className="text-[11px] text-slate-500 capitalize">{k.replace(/_/g, " ")}</span>
                  <span className={`text-ink-900 ${k === "audience" ? "text-lg font-bold" : "text-xs font-medium"}`}>
                    {k === "audience" ? Number(v).toLocaleString() : String(v)}
                  </span>
                </div>
              ))}
            </div>

            {audience > 0 && !blocked && (
              <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 leading-snug">
                This reaches <b>{audience.toLocaleString()} people</b> and cannot be recalled once sent.
                The audience is counted again at the moment you confirm, so the real number may differ slightly.
              </p>
            )}

            {p.decided && (
              <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5" /> Already {p.outcome} on {new Date(p.decidedAt!).toLocaleString()}.
              </p>
            )}
            {p.expired && !p.decided && (
              <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" /> This expired on {new Date(p.expiresAt).toLocaleString()}. The audience it describes may have changed — ask the agent to prepare it again.
              </p>
            )}

            {!blocked && !done && (
              <div className="flex items-center gap-2 pt-1">
                <button onClick={() => void decide("dispatched")} disabled={busy}
                  className="px-4 py-2 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">
                  {busy ? "Sending…" : `Send to ${audience.toLocaleString()}`}
                </button>
                <button onClick={() => void decide("declined")} disabled={busy}
                  className="px-3 py-2 rounded-control border border-line text-xs font-semibold text-ink-900 hover:bg-canvas disabled:opacity-60">
                  Decline
                </button>
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
