"use client";
// Settings → Team → "Time zone and country" (businesslocale.ts). Decides when
// "10 AM" is for this business — send windows, drips, digests, away hours,
// scheduled broadcasts — and which country code a number typed without one
// gets (050 123 4567 in the UAE → +971 50 123 4567).
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { getJson, postJson, apiErrorText } from "@/lib/apicall";
import { useConfirm } from "@/components/confirm-dialog";
import { tzLabel, type BusinessLocale } from "@/lib/businesslocale";
import { announceBusinessLocale } from "@/lib/usebusinesslocale";

const inp = "border border-line rounded-control px-3 py-2 text-sm bg-white text-ink-900";
type Zone = { tz: string; label: string; countryCode: string };

export function BusinessLocaleCard({ isAdmin }: { isAdmin: boolean }) {
  const ask = useConfirm();
  const [saved, setSaved] = useState<BusinessLocale | null>(null);
  const [draft, setDraft] = useState<BusinessLocale | null>(null);
  const [zones, setZones] = useState<Zone[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    getJson<{ locale: BusinessLocale; zones: Zone[] }>("/api/admin/locale")
      .then(d => { setSaved(d.locale); setDraft(d.locale); setZones(d.zones); })
      .catch(e => setMsg({ ok: false, text: apiErrorText(e) }));
  }, []);

  if (!draft || !saved) {
    return <section className="bg-white rounded-card border border-line p-5">{msg ? <p className="text-xs text-red-600">{msg.text}</p> : <Loader2 className="w-4 h-4 animate-spin text-slate-300" />}</section>;
  }
  const changed = draft.timeZone !== saved.timeZone || draft.countryCode !== saved.countryCode;
  const known = zones.some(z => z.tz === draft.timeZone);

  async function save() {
    if (!draft || !saved) return;
    if (draft.timeZone !== saved.timeZone) {
      const ok = await ask({
        title: "Change the business's time zone?", tone: "caution", confirmLabel: "Change it",
        message: "Send windows, drip times, daily digests, away hours and scheduled broadcasts all move to the new time zone. A broadcast already scheduled keeps its exact moment.",
        facts: [{ label: "From", value: tzLabel(saved.timeZone) }, { label: "To", value: tzLabel(draft.timeZone) }],
      });
      if (!ok) return;
    }
    setBusy(true); setMsg(null);
    try {
      const d = await postJson<{ locale: BusinessLocale }>("/api/admin/locale", draft);
      setSaved(d.locale); setDraft(d.locale); announceBusinessLocale(d.locale);
      setMsg({ ok: true, text: "Saved." });
    } catch (e) { setMsg({ ok: false, text: apiErrorText(e) }); }
    finally { setBusy(false); }
  }

  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <div>
        <p className="text-xs font-bold text-slate-400 uppercase">Time zone and country</p>
        <p className="text-xs text-slate-500 mt-0.5">
          When &ldquo;10 AM&rdquo; is for this business: send windows, drips, daily digests, away hours and scheduled broadcasts.
          The country code is added to numbers typed or imported without one.
        </p>
      </div>
      <div className="flex flex-wrap gap-3 items-end">
        <label className="text-xs font-semibold text-ink-900">Time zone
          <select className={`${inp} block mt-1 w-72 max-w-full`} disabled={!isAdmin || busy} value={draft.timeZone}
            onChange={e => {
              const z = zones.find(x => x.tz === e.target.value);
              // Picking a country's zone also suggests its calling code; it can still be changed.
              setDraft({ timeZone: e.target.value, countryCode: z && draft.countryCode === (zones.find(x => x.tz === draft.timeZone)?.countryCode ?? draft.countryCode) ? z.countryCode : draft.countryCode });
            }}>
            {zones.map(z => <option key={z.tz} value={z.tz}>{z.label}</option>)}
            {!known && <option value={draft.timeZone}>{draft.timeZone}</option>}
          </select>
        </label>
        <label className="text-xs font-semibold text-ink-900">Country code
          <span className="flex items-center gap-1 mt-1">
            <span className="text-sm text-slate-500">+</span>
            <input className={`${inp} w-20`} inputMode="numeric" maxLength={4} disabled={!isAdmin || busy} value={draft.countryCode}
              onChange={e => setDraft({ ...draft, countryCode: e.target.value.replace(/\D/g, "").slice(0, 4) })} />
          </span>
        </label>
        {isAdmin && (
          <button onClick={save} disabled={busy || !changed} className="px-4 py-2 rounded-control bg-brand-700 text-white text-sm font-bold disabled:opacity-50">
            {busy ? "Saving…" : changed ? "Save" : "Saved"}
          </button>
        )}
      </div>
      {msg && <p className={`text-xs ${msg.ok ? "text-brand-700" : "text-red-600"}`}>{msg.text}</p>}
    </section>
  );
}
