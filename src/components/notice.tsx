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
import { explainError } from "@/lib/plainerror";

type Tone = "error" | "ok";
interface Item { id: number; text: string; tone: Tone; detail?: string }

const listeners = new Set<(i: Item) => void>();
let seq = 0;

/** Show a message. An error is put in plain words; its technical text goes behind "Details". */
export function notify(text: string, tone: Tone = "error", detail?: string): void {
  let shown = text;
  let more = detail;
  if (tone === "error") {
    const e = explainError(text);
    shown = e.fix ? `${e.message} ${e.fix}` : e.message;
    more = detail ?? e.detail;
  }
  const item = { id: ++seq, text: shown, tone, detail: more };
  listeners.forEach(l => l(item));
}

/**
 * A reason a person can act on, in plain words, from whatever the server sent
 * back, with the technical text (masked) for "Details".
 */
export async function failureInfo(res: Response | null): Promise<{ text: string; detail?: string }> {
  if (!res) return { text: "Couldn't reach the server. Check your connection and try again." };
  const body = await res.clone().json().catch(() => null) as { error?: unknown; message?: unknown; errorDetail?: unknown } | null;
  const said = typeof body?.error === "string" ? body.error : typeof body?.message === "string" ? body.message : "";
  if (said) {
    const e = explainError(said);
    const detail = typeof body?.errorDetail === "string" ? body.errorDetail : e.detail;
    return detail ? { text: e.fix ? `${e.message} ${e.fix}` : e.message, detail } : { text: e.fix ? `${e.message} ${e.fix}` : e.message };
  }
  if (res.status === 401) return { text: "Your session has ended. Sign in again." };
  if (res.status === 403) return { text: "You don't have permission to do that." };
  return { text: "That didn't work. Please try again." };
}

export async function failureText(res: Response | null): Promise<string> {
  return (await failureInfo(res)).text;
}

/** Run an action. True when it worked; otherwise says why and returns false. */
export async function mutate(url: string, init?: RequestInit): Promise<boolean> {
  const res = await fetch(url, init).catch(() => null);
  if (res?.ok) return true;
  const { text, detail } = await failureInfo(res);
  notify(text, "error", detail);
  return false;
}

function NoticeDetail({ detail }: { detail: string }) {
  const [open, setOpen] = useState(false);
  return open
    ? <span className="block mt-1.5 text-[11px] font-normal text-ink-500 break-words select-text">{detail}</span>
    : <button type="button" onClick={() => setOpen(true)} className="block mt-1 text-[11px] font-semibold text-ink-500 underline underline-offset-2 hover:text-ink-900">Details</button>;
}

export function NoticeHost() {
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => {
    const on = (i: Item) => {
      setItems(cur => [...cur.slice(-2), i]);
      setTimeout(() => setItems(cur => cur.filter(x => x.id !== i.id)), i.tone !== "error" ? 3500 : i.detail ? 15000 : 7000);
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
          <span className="flex-1 min-w-0 break-words">{i.text}{i.detail && <NoticeDetail detail={i.detail} />}</span>
          <button onClick={() => setItems(cur => cur.filter(x => x.id !== i.id))} aria-label="Dismiss" className="shrink-0 text-ink-400 hover:text-ink-900"><X className="w-4 h-4" /></button>
        </div>
      ))}
    </div>
  );
}
