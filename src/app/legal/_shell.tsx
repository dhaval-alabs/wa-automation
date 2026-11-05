// The frame every legal page shares.
//
// These three pages are the only part of this deployment a stranger is meant to
// read, and two of them exist because Meta requires a reachable URL: App Review
// checks the privacy policy, and an app using Facebook Login needs Data
// Deletion Instructions. A page that 404s fails the submission on its own.
//
// Server-rendered with no client JavaScript at all — a policy page that needs
// a bundle to display its text is a policy page that can fail to display.

import Link from "next/link";
import { operatorIdentity } from "@/lib/legalidentity";

/** Whoever operates this deployment. Configured, never hardcoded: the same
 *  code runs for Mindbird and for the internal build, and a policy naming the
 *  wrong company is worse than no policy. */
export { LEGAL_IDENTITY_VARS, missingLegalIdentity } from "@/lib/legalidentity";

/** Whoever operates this deployment. Configured, never hardcoded: the same
 *  code runs for Mindbird and for the internal build, and a policy naming the
 *  wrong company is worse than no policy. Lives in @/lib/legalidentity so
 *  health.ts can read the same answer without importing a page component. */
export const operator = operatorIdentity;

/** Last substantive revision. Hand-set: a date that moved on every deploy
 *  would tell a reader nothing about whether the terms changed. */
export const UPDATED = "3 November 2026";

export function LegalPage({ title, children }: { title: string; children: React.ReactNode }) {
  const op = operator();
  return (
    <div className="min-h-screen bg-white text-ink-900">
      <div className="max-w-2xl mx-auto px-6 py-12">
        <header className="mb-8 pb-6 border-b border-line">
          <p className="text-xs font-bold uppercase tracking-wide text-brand-700">{op.product}</p>
          <h1 className="text-2xl font-bold mt-1">{title}</h1>
          <p className="text-xs text-slate-500 mt-2">Last updated {UPDATED}</p>
        </header>

        <main className="legal space-y-5 text-sm leading-relaxed text-ink-800">{children}</main>

        <footer aria-label="Legal pages" className="mt-12 pt-6 border-t border-line text-xs text-slate-500 flex flex-wrap gap-x-4 gap-y-1">
          <Link href="/legal/privacy" className="hover:text-ink-900">Privacy</Link>
          <Link href="/legal/terms" className="hover:text-ink-900">Terms</Link>
          <Link href="/legal/cookies" className="hover:text-ink-900">Cookies</Link>
          <Link href="/legal/refunds" className="hover:text-ink-900">Refunds</Link>
          <Link href="/legal/data-deletion" className="hover:text-ink-900">Delete my data</Link>
          <Link href="/legal/trust" className="hover:text-ink-900">Security</Link>
          {op.email && <span className="ml-auto">{op.email}</span>}
        </footer>
      </div>
    </div>
  );
}

export function H({ children }: { children: React.ReactNode }) {
  return <h2 className="text-base font-bold text-ink-900 pt-3">{children}</h2>;
}

export function Table({ rows }: { rows: [string, string][] }) {
  return (
    <table className="w-full text-xs border-collapse my-2">
      <tbody>
        {rows.map(([a, b]) => (
          <tr key={a} className="border-b border-line align-top">
            <td className="py-2 pr-4 font-semibold text-ink-900 w-1/3">{a}</td>
            <td className="py-2 text-ink-700">{b}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
