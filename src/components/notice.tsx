"use client";

// One place an action says it did not work.
//
// About forty buttons in the portal fired a request and ignored the answer.
// When the server refused — no permission, a read-only support session, a bad
// value — the button simply did nothing, and the person pressed it again.
//
// `mutate()` is fetch() for an action: same arguments, but it resolves to
// true/false and shows the server's own reason when it fails. `notify()` shows
// any other message. Both are plain functions, not hooks, so a handler can call
// them without its component subscribing to anything.

import { useEffect, useState } from "react";
import { AlertTriangle, Check, X } from "lucide-react";

type Tone = "error" | "ok";
interface Item { id: number; text: string; tone: Tone }

const listeners = new Set<(i: Item) => void>();
let seq = 0;

export function notify(text: string, tone: Tone = "error"): void {
  const item = { id: ++seq, text, tone };
  listeners.forEach(l => l(item));
}

/** A reason a person can act on, from whatever the server sent back. */
export async function failureText(res: Response | null): Promise<string> {
  if (!res) return "Couldn't reach the server. Check your connection and try again.";
  const body = await res.clone().json().catch(() => null) as { error?: unknown; message?: unknown } | null;
  const said = typeof body?.error === "string" ? body.error : typeof body?.message === "string" ? body.message : "";
  if (said && said.length < 300) return said;
  if (res.status === 401) return "Your session has ended. Sign in again.";
  if (res.status === 403) return "You don't have permission to do that.";
  return "That didn't work. Please try again.";
}

/** Run an action. True when it worked; otherwise says why and returns false. */
export async function mutate(url: string, init?: RequestInit): Promise<boolean> {
  const res = await fetch(url, init).catch(() => null);
  if (res?.ok) return true;
  notify(await failureText(res));
  return false;
}

export function NoticeHost() {
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => {
    const on = (i: Item) => {
      setItems(cur => [...cur.slice(-2), i]);
      setTimeout(() => setItems(cur => cur.filter(x => x.id !== i.id)), i.tone === "error" ? 7000 : 3500);
    };
    listeners.add(on);
    return () => { listeners.delete(on); };
  }, []);
  if (!items.length) return null;
  return (
    <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[120] flex flex-col gap-2 w-[min(92vw,460px)]" role="status" aria-live="polite">
      {items.map(i => (
        <div key={i.id} className={`flex items-start gap-2.5 rounded-control border px-3.5 py-2.5 text-[13px] font-semibold shadow-float bg-white ${i.tone === "error" ? "border-red-200 text-red-700" : "border-line text-ink-900"}`}>
          {i.tone === "error" ? <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> : <Check className="w-4 h-4 mt-0.5 shrink-0 text-brand-700" />}
          <span className="flex-1 min-w-0 break-words">{i.text}</span>
          <button onClick={() => setItems(cur => cur.filter(x => x.id !== i.id))} aria-label="Dismiss" className="shrink-0 text-ink-400 hover:text-ink-900"><X className="w-4 h-4" /></button>
        </div>
      ))}
    </div>
  );
}
