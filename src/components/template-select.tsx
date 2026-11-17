"use client";

// The one template picker for the portal: a dropdown of the selected number's
// APPROVED templates — never a typed name. Templates live on the WhatsApp
// Business Account, so the list follows the number the work sends from
// (channelId; null = the default number) and reloads when it changes.
import { useEffect, useMemo, useState } from "react";
import { templateChoices, choiceKeyFor, type TemplateLite } from "@/lib/template-choices";

const cache = new Map<string, Promise<{ templates: TemplateLite[]; notice?: string }>>();

function load(channelId: string | null, fresh = false) {
  const k = channelId ?? "";
  if (fresh) cache.delete(k);
  if (!cache.has(k)) {
    cache.set(k, fetch(`/api/admin/templates${channelId ? `?channelId=${encodeURIComponent(channelId)}` : ""}`)
      .then(r => r.json())
      .then(d => ({ templates: (d.templates ?? []) as TemplateLite[], notice: (d.notice ?? d.error) as string | undefined }))
      .catch(() => { cache.delete(k); return { templates: [], notice: "Could not load templates." }; }));
  }
  return cache.get(k)!;
}

export function TemplateSelect({ channelId, name, language, onChange, className, placeholder = "Choose an approved template…" }: {
  channelId: string | null;
  name: string;
  language?: string | null;
  onChange: (t: { name: string; language: string; template?: TemplateLite }) => void;
  className?: string;
  placeholder?: string;
}) {
  const [state, setState] = useState<{ for: string; templates: TemplateLite[]; notice?: string } | null>(null);
  const [nonce, setNonce] = useState(0);
  const forKey = `${channelId ?? ""}#${nonce}`;
  useEffect(() => {
    let live = true;
    void load(channelId, nonce > 0).then(r => { if (live) setState({ for: forKey, ...r }); });
    return () => { live = false; };
  }, [channelId, nonce, forKey]);

  const loading = !state || state.for !== forKey;
  const current = name ? { name, language: language ?? "" } : null;
  const choices = useMemo(() => templateChoices(loading ? [] : state!.templates, current), [loading, state, current?.name, current?.language]); // eslint-disable-line react-hooks/exhaustive-deps
  const value = choiceKeyFor(choices, current);
  const empty = !loading && !choices.some(c => !c.missing);

  return (
    <div className="space-y-1 min-w-0">
      <select
        className={className}
        value={value}
        disabled={loading}
        onChange={e => {
          const c = choices.find(o => o.key === e.target.value);
          onChange(c ? { name: c.name, language: c.language, template: c.template } : { name: "", language: "" });
        }}
      >
        <option value="">{loading ? "Loading templates…" : empty ? "No approved templates on this number — create one in Templates" : placeholder}</option>
        {choices.map(c => <option key={c.key} value={c.key}>{c.missing ? "⚠ " : ""}{c.label}</option>)}
      </select>
      {!loading && state?.notice && (
        <p className="text-[11px] text-amber-700">
          {state.notice} <button type="button" className="font-bold underline" onClick={() => setNonce(n => n + 1)}>Retry</button>
        </p>
      )}
    </div>
  );
}
