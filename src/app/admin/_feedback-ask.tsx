"use client";

// "How likely are you to recommend Mindbird?" on the home screen, for a
// workspace admin once their workspace has had real use (lib/feedback.ts says
// when). The server decides whether to show it; this only asks.
//
// A card in the page, not a pop-up: it must never get between someone and the
// work they opened the portal to do. "Not now" is always one click.

import { useEffect, useState } from "react";
import { ExternalLink, Heart, Loader2, X } from "lucide-react";

type Step = "score" | "comment" | "promoter" | "done";

const PROMPT: Record<"promoter" | "passive" | "detractor", string> = {
  promoter: "Great to hear. What do you like most?",
  passive: "Thanks. What would make it a 10?",
  detractor: "Sorry it isn't there yet. What went wrong, or what's missing?",
};

const bucket = (s: number) => (s >= 9 ? "promoter" : s >= 7 ? "passive" : "detractor") as keyof typeof PROMPT;

async function post(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await fetch("/api/admin/feedback", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof d.error === "string" ? d.error : `HTTP ${r.status}`);
  return d;
}

export default function FeedbackAsk() {
  const [show, setShow] = useState(false);
  const [step, setStep] = useState<Step>("score");
  const [score, setScore] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const [quote, setQuote] = useState("");
  const [quoteOk, setQuoteOk] = useState(true);
  const [review, setReview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/admin/feedback").then(r => (r.ok ? r.json() : null))
      .then(d => { if (d?.ask === true) setShow(true); })
      .catch(() => {});
  }, []);

  if (!show) return null;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };

  const dismiss = () => run(async () => { await post({ action: "dismiss" }); setShow(false); });

  const send = () => run(async () => {
    const d = await post({ action: "answer", score, comment });
    if (d.bucket === "promoter") { setReview(typeof d.reviewUrl === "string" ? d.reviewUrl : null); setStep("promoter"); }
    else setStep("done");
  });

  const saveQuote = () => run(async () => { await post({ action: "quote", quote, quoteOk }); setStep("done"); });

  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3" aria-label="Rate Mindbird">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <Heart className="w-4 h-4 text-brand-700 shrink-0" />
          <p className="text-sm font-bold text-ink-900">
            {step === "done" ? "Thank you, that really helps." : step === "promoter" ? "Thank you!" : "How likely are you to recommend Mindbird to another business?"}
          </p>
        </div>
        {step !== "done"
          ? <button onClick={dismiss} disabled={busy} className="text-xs font-semibold text-ink-400 hover:text-ink-900 shrink-0">Not now</button>
          : <button onClick={() => setShow(false)} aria-label="Close" className="p-1 text-ink-400 hover:text-ink-900 shrink-0"><X className="w-4 h-4" /></button>}
      </div>

      {(step === "score" || step === "comment") && (
        <>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Score from 0 to 10">
            {Array.from({ length: 11 }, (_, n) => (
              <button key={n} role="radio" aria-checked={score === n} onClick={() => { setScore(n); setStep("comment"); }}
                className={`w-9 h-9 rounded-control border text-sm font-semibold tabular-nums transition-colors ${score === n ? "bg-brand-700 border-brand-700 text-white" : "bg-white border-line text-ink-900 hover:border-brand-500"}`}>
                {n}
              </button>
            ))}
          </div>
          <div className="flex justify-between text-[11px] text-ink-400 max-w-[30rem]"><span>Not likely</span><span>Very likely</span></div>
        </>
      )}

      {step === "comment" && score !== null && (
        <div className="space-y-2">
          <label className="block text-xs font-semibold text-ink-600" htmlFor="fb-comment">{PROMPT[bucket(score)]} <span className="font-normal text-ink-400">(optional)</span></label>
          <textarea id="fb-comment" rows={3} maxLength={1000} value={comment} onChange={e => setComment(e.target.value)}
            className="w-full rounded-control border border-line px-3 py-2 text-sm text-ink-900 focus:outline-none focus:border-brand-500 resize-none" />
          <button onClick={send} disabled={busy} className="px-4 py-2 rounded-control bg-brand-700 text-white text-sm font-semibold hover:bg-brand-900 disabled:opacity-60 flex items-center gap-1.5">
            {busy && <Loader2 className="w-4 h-4 animate-spin" />} Send
          </button>
        </div>
      )}

      {step === "promoter" && (
        <div className="space-y-3">
          {review && (
            <div className="rounded-control border border-line bg-canvas p-3 space-y-2">
              <p className="text-sm text-ink-900">Would you share that in a public review? It takes two minutes and helps other businesses find us.</p>
              <a href={review} target="_blank" rel="noopener noreferrer" onClick={() => { post({ action: "reviewed" }).catch(() => {}); }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-control bg-brand-700 text-white text-sm font-semibold hover:bg-brand-900">
                Leave a review <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          )}
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-ink-600" htmlFor="fb-quote">In a sentence or two, what has Mindbird done for your business? <span className="font-normal text-ink-400">(optional)</span></label>
            <textarea id="fb-quote" rows={2} maxLength={1000} value={quote} onChange={e => setQuote(e.target.value)}
              className="w-full rounded-control border border-line px-3 py-2 text-sm text-ink-900 focus:outline-none focus:border-brand-500 resize-none" />
            <label className="flex items-center gap-2 text-xs text-ink-600 cursor-pointer">
              <input type="checkbox" className="accent-brand-700" checked={quoteOk} onChange={e => setQuoteOk(e.target.checked)} />
              Mindbird may quote this with my business&apos;s name
            </label>
            <div className="flex gap-2">
              <button onClick={saveQuote} disabled={busy || !quote.trim()} className="px-4 py-2 rounded-control bg-brand-700 text-white text-sm font-semibold hover:bg-brand-900 disabled:opacity-60 flex items-center gap-1.5">
                {busy && <Loader2 className="w-4 h-4 animate-spin" />} Send
              </button>
              <button onClick={() => setStep("done")} className="px-3 py-2 text-xs font-semibold text-ink-400 hover:text-ink-900">Skip</button>
            </div>
          </div>
        </div>
      )}

      {err && <p className="text-xs text-red-700">{err}</p>}
    </section>
  );
}
