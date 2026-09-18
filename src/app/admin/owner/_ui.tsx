"use client";

// Shared pieces for the owner console.
//
// These exist for one reason beyond consistency: the theme defines a NARROW
// palette, and using anything outside it produces no CSS at all. `ink` is
// declared with 400, 600, 900 and 950 — so `text-ink-500` and `bg-ink-100` are
// not muted greys, they are nothing, and the text silently inherits whatever
// colour its parent had. That is invisible in review and looks, on screen,
// exactly like a half-finished design.
//
// Everything below is built from tokens that exist. Using these components
// rather than raw classes is what keeps the next screen from drifting off the
// palette again.

import type { ReactNode } from "react";
import { Loader2, AlertTriangle, CircleCheck, CircleDashed } from "lucide-react";
import type { Check } from "./_data";

// ── Formatting ───────────────────────────────────────────────────────────────

export const compact = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M`
  : n >= 1_000 ? `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`
  : String(n);

export function shortDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "—"
    : d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export function when(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "—"
    : d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** "3 days ago". Returns "—" for a missing date rather than "55 years ago". */
export function ago(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (isNaN(t)) return "—";
  const s = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60); if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60); if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24); if (d < 30) return `${d}d ago`;
  return shortDate(iso);
}

/** "in 5 days", or "overdue" once it has passed. */
export function until(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (isNaN(t)) return "—";
  const d = Math.ceil((t - Date.now()) / 86_400_000);
  if (d < 0) return `${Math.abs(d)}d overdue`;
  if (d === 0) return "today";
  return `in ${d}d`;
}

// ── Tone ─────────────────────────────────────────────────────────────────────

export type Tone = "ok" | "warn" | "bad" | "info" | "muted";

// Only colours the theme actually defines. brand-* is emerald; red/amber/blue
// come from Tailwind's own palette, which is always present.
const TONES: Record<Tone, string> = {
  ok:     "bg-brand-50 text-brand-700 border-brand-100",
  warn:   "bg-amber-50 text-amber-700 border-amber-200",
  bad:    "bg-red-50 text-red-700 border-red-200",
  info:   "bg-blue-50 text-blue-700 border-blue-200",
  muted:  "bg-canvas text-ink-600 border-line",
};

export const STATUS_TONE: Record<string, Tone> = {
  active: "ok", trialing: "info", grace: "warn", suspended: "bad", cancelled: "muted",
};

export function Badge({ tone = "muted", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span title={title}
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-semibold whitespace-nowrap ${TONES[tone]}`}>
      {children}
    </span>
  );
}

// ── Layout ───────────────────────────────────────────────────────────────────

export function PageHead({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 mb-5">
      <div className="min-w-0">
        <h1 className="text-xl font-bold text-ink-900">{title}</h1>
        {subtitle && <p className="text-sm text-ink-600 mt-0.5">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

export function Panel({ title, sub, action, children, pad = true }: {
  title?: string; sub?: string; action?: ReactNode; children: ReactNode; pad?: boolean;
}) {
  return (
    <section className="bg-white rounded-card border border-line overflow-hidden">
      {(title || action) && (
        <header className="flex items-center justify-between gap-3 px-4 py-3 border-b border-line">
          <div className="min-w-0">
            {title && <h2 className="text-sm font-semibold text-ink-900">{title}</h2>}
            {sub && <p className="text-xs text-ink-600 mt-0.5">{sub}</p>}
          </div>
          {action}
        </header>
      )}
      <div className={pad ? "p-4" : ""}>{children}</div>
    </section>
  );
}

export function MetricTile({ label, value, sub, tone, unknown }: {
  label: string; value: ReactNode; sub?: string; tone?: Tone; unknown?: boolean;
}) {
  return (
    <div className="rounded-control border border-line bg-white px-3 py-2.5">
      <p className="text-[11px] font-medium text-ink-600 truncate">{label}</p>
      {/* A dash, never a zero, when the figure could not be read — "0 escalated"
          and "could not count" are opposite answers. */}
      <p className={`text-xl font-bold tabular-nums ${
        unknown ? "text-ink-400" : tone === "warn" ? "text-amber-700" : tone === "bad" ? "text-red-700" : "text-ink-900"
      }`}>
        {unknown ? "—" : value}
      </p>
      {sub && <p className="text-[11px] text-ink-600 truncate">{sub}</p>}
    </div>
  );
}

export function EmptyState({ icon, title, body }: { icon?: ReactNode; title: string; body?: string }) {
  return (
    <div className="py-10 text-center">
      {icon && <div className="flex justify-center text-ink-400 mb-2">{icon}</div>}
      <p className="text-sm font-semibold text-ink-900">{title}</p>
      {body && <p className="text-xs text-ink-600 mt-1 max-w-sm mx-auto">{body}</p>}
    </div>
  );
}

export const Spinner = () => <Loader2 className="w-4 h-4 animate-spin text-ink-400" />;

export function Loading({ what }: { what: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-12 text-sm text-ink-600">
      <Spinner /> {what}
    </div>
  );
}

/**
 * An error that says what could not be read.
 *
 * Deliberately not styled as an empty state: "no tenants" and "the register
 * could not be read" must never look the same, because one of them is a fact
 * about the business and the other is a fact about the database.
 */
export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-control border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700">
      {children}
    </div>
  );
}

// ── Table ────────────────────────────────────────────────────────────────────

export function Table({ head, children }: { head: ReactNode; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-canvas border-b border-line">{head}</thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function Th({ children, align = "left" }: { children?: ReactNode; align?: "left" | "right" }) {
  return (
    <th className={`px-4 py-2 text-[11px] font-semibold text-ink-600 uppercase tracking-wide text-${align}`}>
      {children}
    </th>
  );
}

export function Td({ children, align = "left", nums, className = "" }: {
  children?: ReactNode; align?: "left" | "right"; nums?: boolean; className?: string;
}) {
  return (
    <td className={`px-4 py-2.5 text-${align} ${nums ? "tabular-nums" : ""} ${className}`}>{children}</td>
  );
}

export function CheckRow({ c }: { c: Check }) {
  // Three states, not two. "Could not check" is its own answer and must never
  // be shown as healthy.
  const unknown = /could not|unreachable|unknown|no token|not configured/i.test(c.detail) && c.ok;
  const Icon = !c.ok ? AlertTriangle : unknown ? CircleDashed : c.warn ? AlertTriangle : CircleCheck;
  const colour = !c.ok ? "text-red-700" : unknown ? "text-ink-400" : c.warn ? "text-amber-700" : "text-brand-600";
  return (
    <div className="flex items-start gap-2.5 px-4 py-2.5">
      <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${colour}`} />
      <div className="min-w-0">
        <p className="text-sm font-medium text-ink-900">{c.label}</p>
        <p className="text-xs text-ink-600">{c.detail}</p>
      </div>
    </div>
  );
}
