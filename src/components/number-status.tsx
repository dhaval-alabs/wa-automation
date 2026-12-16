"use client";

// Is each WhatsApp number actually connected? (lib/numberstatus.ts, 15 Dec 2026.)
// The list used to say nothing, so a line that had dropped off Meta looked
// exactly like one that worked, and System health was the only place it showed.
//
// Two sizes (16 Dec 2026). The card on the Numbers list shows the badge and a
// few words (NumberStatusBrief), plus a fix button the list draws from
// numberFixLabel. The full explanation and the steps to fix it are shown only
// in Edit (NumberStatusLine). The full text on every card made the list a wall
// of red, and Edit already had the same steps.

export type NumberStatusView = {
  state: "connected" | "replies_only" | "cannot_send" | "not_connected" | "restricted" | "unknown";
  label: string; short: string; detail: string; lastInboundAt?: string | null;
};

const BADGE_TONE: Record<NumberStatusView["state"], string> = {
  connected: "bg-brand-50 text-brand-700",
  replies_only: "bg-amber-50 text-amber-700",
  cannot_send: "bg-amber-50 text-amber-700",
  not_connected: "bg-red-50 text-red-700",
  restricted: "bg-red-50 text-red-700",
  unknown: "bg-canvas text-ink-600",
};

export const numberDown = (s?: NumberStatusView) => s?.state === "not_connected" || s?.state === "restricted";

const textTone = (s: NumberStatusView) =>
  numberDown(s) ? "text-red-700" : s.state === "connected" ? "text-ink-600" : s.state === "unknown" ? "text-ink-400" : "text-amber-700";

const lastText = (s: NumberStatusView, ago: (iso: string) => string) =>
  s.lastInboundAt ? `last message ${ago(s.lastInboundAt)}` : s.lastInboundAt === null ? "no messages in the last day" : "";

/** The button on a number's card, or null when there is nothing to fix. */
export function numberFixLabel(s?: NumberStatusView): string | null {
  if (!s) return null;
  if (s.state === "not_connected") return "Reconnect";
  if (s.state === "restricted" || s.state === "replies_only" || s.state === "cannot_send") return "How to fix";
  return null;
}

function Badge({ status }: { status: NumberStatusView }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-bold shrink-0 ${BADGE_TONE[status.state]}`} title={status.detail}>
      <span className="w-1.5 h-1.5 rounded-full bg-current" aria-hidden />{status.label}
    </span>
  );
}

/** On the number's card: the badge, then why in a few words (or, when it works, its last message). */
export function NumberStatusBrief({ status, pending, ago }: { status?: NumberStatusView; pending: boolean; ago: (iso: string) => string }) {
  if (!status) return pending ? <p className="text-[11px] text-ink-400 mt-1">Checking with Meta…</p> : null;
  const note = status.state === "connected" ? lastText(status, ago) : (status.short || status.label);
  return (
    <p className="mt-1 text-[11px] flex items-center gap-2 min-w-0">
      <Badge status={status} />
      {note && <span className={`truncate ${status.state === "connected" ? "text-ink-400" : textTone(status)}`} title={status.detail}>{note}</span>}
    </p>
  );
}

/** In Edit: the badge, the last message, and the full explanation with how to fix it. */
export function NumberStatusLine({ status, pending, ago }: { status?: NumberStatusView; pending: boolean; ago: (iso: string) => string }) {
  if (!status) return pending ? <p className="text-[11px] text-ink-400 mt-1">Checking with Meta…</p> : null;
  const last = lastText(status, ago);
  return (
    <div className="mt-1 space-y-0.5">
      <p className="text-[11px] flex items-center gap-2 flex-wrap">
        <Badge status={status} />
        {last && <span className="text-ink-400">{last}</span>}
      </p>
      <p className={`text-[11px] ${textTone(status)}`}>{status.detail}</p>
    </div>
  );
}

export function NumbersStatusSummary({ statuses }: { statuses: (NumberStatusView | undefined)[] }) {
  const known = statuses.filter((s): s is NumberStatusView => !!s);
  if (!known.length) return null;
  const count = (...st: NumberStatusView["state"][]) => known.filter(s => st.includes(s.state)).length;
  const ok = count("connected"), down = count("not_connected", "restricted"), replies = count("replies_only"), cant = count("cannot_send"), unknown = count("unknown");
  return (
    <p className="text-xs flex items-center gap-x-3 gap-y-1 flex-wrap" aria-live="polite">
      <span className="font-bold text-brand-700">● {ok} connected</span>
      {down > 0 && <span className="font-bold text-red-700">● {down} not connected</span>}
      {replies > 0 && <span className="font-bold text-amber-700">● {replies} replies only</span>}
      {cant > 0 && <span className="font-bold text-amber-700">● {cant} can&apos;t send</span>}
      {unknown > 0 && <span className="text-ink-400">{unknown} not checked</span>}
    </p>
  );
}
