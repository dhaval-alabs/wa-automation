// Step one of the operations board: the gate, and the register behind it.
//
// The alert cards land in the next slice. This renders the tenant register so
// the boundary is something you can actually open and see working, rather than
// an empty page that proves nothing.

import Link from "next/link";
import { listTenants } from "@/lib/tenant";

export const dynamic = "force-dynamic";

const STATUS_STYLE: Record<string, string> = {
  active: "bg-brand-50 text-brand-700",
  trialing: "bg-amber-50 text-amber-700",
  suspended: "bg-red-50 text-red-700",
  cancelled: "bg-slate-100 text-slate-500",
};

export default async function OwnerPage() {
  let tenants: Awaited<ReturnType<typeof listTenants>> = [];
  let error: string | null = null;
  // A register that cannot be read must say so. Rendering "no tenants" on a
  // failed query would tell the owner they have no customers.
  try { tenants = await listTenants(); } catch (e) { error = e instanceof Error ? e.message : "Could not read the tenant register"; }

  return (
    <main className="min-h-screen bg-canvas p-6">
      <div className="max-w-4xl mx-auto space-y-4">
        <header className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold text-slate-400 uppercase">Mindbird</p>
            <h1 className="text-xl font-bold text-ink-900">Owner</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Every business on the platform. This view is cross-tenant and only the platform owner can reach it.
            </p>
          </div>
          <Link href="/admin" className="shrink-0 px-3 py-1.5 rounded-control border border-line text-xs font-bold text-ink-900 hover:bg-white">
            Back to the portal
          </Link>
        </header>

        <section className="bg-white rounded-card border border-line p-5 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-xs font-bold text-slate-400 uppercase">Tenants</p>
            {!error && <p className="text-xs font-bold text-ink-400">{tenants.length}</p>}
          </div>

          {error && <p className="text-xs text-red-700 bg-red-50 rounded-control px-3 py-2">{error}</p>}

          {!error && tenants.length === 0 && (
            <p className="text-xs text-ink-400">
              No tenants yet — apply <code className="font-mono">0083_tenants.sql</code> if that is unexpected.
            </p>
          )}

          {tenants.map(t => (
            <div key={t.id} className="flex items-center gap-3 border border-line rounded-control px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-ink-900 truncate">{t.name}</p>
                <p className="text-[11px] text-ink-400 font-mono">{t.slug}</p>
              </div>
              <span className="shrink-0 text-[11px] text-ink-400">
                since {new Date(t.createdAt).toLocaleDateString()}
              </span>
              <span className={`shrink-0 text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${STATUS_STYLE[t.status] ?? STATUS_STYLE.cancelled}`}>
                {t.status}
              </span>
            </div>
          ))}
        </section>

        <p className="text-[11px] text-ink-400 px-1">
          Alerts — failing numbers, dead CRM syncs, stuck escalations, silent channels — land here next.
        </p>
      </div>
    </main>
  );
}
