"use client";

// The owner console shell — sidebar, and ⌘K to find a tenant.
//
// Before this the console was one long page with no address of its own: health,
// the register and the commercials were stacked on /admin/owner, so there was
// no way to link somebody to a view, no back button after drilling in, and the
// screen you wanted was always a scroll away from three you did not.
//
// Navigation is real routing rather than tab state, for that reason. Each
// section is a URL.

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { Activity, ArrowLeft, CornerDownLeft, CreditCard, LayoutDashboard, Loader2, Search, SlidersHorizontal, Users, TrendingUp, Mail, ShieldCheck, Heart, Sparkles, Ban, Siren } from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { Badge, STATUS_TONE } from "./_ui";

// Only sections that exist. A nav item leading to a page that says "coming
// soon" is worse than no nav item.
const NAV = [
  { href: "/admin/owner", label: "Today", icon: LayoutDashboard, exact: true },
  { href: "/admin/owner/tenants", label: "Tenants", icon: Users },
  { href: "/admin/owner/revenue", label: "Revenue", icon: TrendingUp },
  { href: "/admin/owner/ai", label: "AI spend", icon: Sparkles },
  { href: "/admin/owner/health", label: "Health", icon: Activity },
  { href: "/admin/owner/security", label: "Security", icon: ShieldCheck },
  { href: "/admin/owner/takedown", label: "Takedowns", icon: Ban },
  { href: "/admin/owner/incidents", label: "Incidents", icon: Siren },
  { href: "/admin/owner/feedback", label: "Feedback", icon: Heart },
  { href: "/admin/owner/emails", label: "Emails", icon: Mail },
  { href: "/admin/owner/plans", label: "Plans", icon: CreditCard },
  { href: "/admin/owner/platform", label: "Platform", icon: SlidersHorizontal },
];

export function OwnerShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [paletteOpen, setPaletteOpen] = useState(false);

  // ⌘K / Ctrl-K anywhere, and "/" unless something is already being typed into.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement)?.tagName ?? "");
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) {
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  return (
    <main className="min-h-screen bg-canvas">
      <div className="mx-auto max-w-[1400px] flex flex-col md:flex-row md:gap-6 p-4 md:p-6">
        <aside className="md:w-52 shrink-0 md:sticky md:top-6 md:self-start">
          <div className="flex items-center gap-2 px-1 mb-3">
            <BrandMark size={24} />
            <span className="text-sm font-bold text-ink-900">Mindbird</span>
          </div>

          <button onClick={() => setPaletteOpen(true)}
            className="w-full mb-3 flex items-center gap-2 rounded-control border border-line bg-white px-3 py-2 text-xs text-ink-600 hover:border-brand-500 transition-colors">
            <Search className="w-3.5 h-3.5 shrink-0" />
            <span className="flex-1 text-left">Find a tenant…</span>
            <kbd className="text-[10px] font-semibold text-ink-600 bg-canvas border border-line rounded px-1">⌘K</kbd>
          </button>

          <nav className="flex md:flex-col gap-1 overflow-x-auto pb-2 md:pb-0">
            {NAV.map(n => {
              const Icon = n.icon;
              const active = n.exact ? pathname === n.href : pathname.startsWith(n.href);
              return (
                <Link key={n.href} href={n.href}
                  className={`flex items-center gap-2 rounded-control px-3 py-2 text-xs font-semibold whitespace-nowrap transition-colors ${
                    active ? "bg-ink-900 text-white" : "text-ink-600 hover:bg-white"
                  }`}>
                  <Icon className="w-4 h-4 shrink-0" /> {n.label}
                </Link>
              );
            })}
          </nav>

          <div className="hidden md:flex flex-col gap-1 mt-4 pt-4 border-t border-line">
            <a href="/admin"
              className="flex items-center gap-2 rounded-control px-3 py-2 text-xs font-semibold text-ink-600 hover:bg-white">
              <ArrowLeft className="w-4 h-4" /> Back to the portal
            </a>
          </div>
        </aside>

        <div className="flex-1 min-w-0">{children}</div>
      </div>

      {paletteOpen && <CommandPalette onClose={() => setPaletteOpen(false)} />}
    </main>
  );
}

// ── Find a tenant ────────────────────────────────────────────────────────────
//
// One keystroke, type any fragment of a name or slug, enter. With one tenant
// this is barely useful; the point at which it becomes the only sane way to
// reach an account is also the point at which retrofitting it is a chore.

type Hit = { id: string; name: string; slug: string; status: string; plan: string | null };

function CommandPalette({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [all, setAll] = useState<Hit[] | null>(null);
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // The register is small and already loaded for the console, so this filters
  // in the browser rather than adding a search endpoint and a debounce for a
  // list that fits on one screen. If it stops fitting, that is the moment to
  // move it server-side — not before.
  useEffect(() => {
    fetch("/api/owner/tenants", { cache: "no-store" })
      .then(r => r.json())
      .then(d => setAll(d.tenants ?? []))
      .catch(() => setAll([]));
  }, []);

  const needle = q.trim().toLowerCase();
  const hits = (all ?? []).filter(t =>
    !needle || t.name.toLowerCase().includes(needle) || t.slug.toLowerCase().includes(needle),
  ).slice(0, 8);

  const go = useCallback((h: Hit) => {
    router.push(`/admin/owner/tenants?open=${h.id}`);
    onClose();
  }, [router, onClose]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") { onClose(); return; }
      if (e.key === "ArrowDown") { e.preventDefault(); setSel(s => Math.min(s + 1, hits.length - 1)); }
      if (e.key === "ArrowUp") { e.preventDefault(); setSel(s => Math.max(s - 1, 0)); }
      if (e.key === "Enter" && hits[sel]) { e.preventDefault(); go(hits[sel]); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [hits, sel, go, onClose]);

  return (
    <div className="fixed inset-0 z-[70] bg-ink-950/40 flex items-start justify-center p-4 pt-[12vh]" onClick={onClose}>
      <div className="w-full max-w-xl bg-white rounded-card border border-line shadow-float overflow-hidden"
        onClick={e => e.stopPropagation()}>
        <div className="flex items-center gap-2 px-4 border-b border-line">
          <Search className="w-4 h-4 text-ink-400 shrink-0" />
          <input ref={inputRef} autoFocus value={q}
            onChange={e => { setQ(e.target.value); setSel(0); }}
            placeholder="Business name or slug…"
            className="flex-1 py-3.5 text-sm bg-transparent text-ink-900 placeholder:text-ink-400 outline-none" />
          {all === null && <Loader2 className="w-4 h-4 animate-spin text-ink-400 shrink-0" />}
        </div>

        <div className="max-h-80 overflow-y-auto">
          {all !== null && hits.length === 0 && (
            <p className="px-4 py-6 text-[13px] text-ink-600">
              {needle ? `No business matches “${q.trim()}”.` : "No tenants yet."}
            </p>
          )}
          {hits.map((h, i) => (
            <button key={h.id} onMouseEnter={() => setSel(i)} onClick={() => go(h)}
              className={`w-full text-left px-4 py-2.5 flex items-center gap-3 border-b border-line last:border-0 ${
                i === sel ? "bg-brand-50" : "hover:bg-canvas"
              }`}>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-semibold text-ink-900 truncate">{h.name}</p>
                <p className="text-[11px] text-ink-600 truncate font-mono">/{h.slug}</p>
              </div>
              <Badge tone={STATUS_TONE[h.status] ?? "muted"}>{h.plan ?? "no plan"}</Badge>
              {i === sel && <CornerDownLeft className="w-3.5 h-3.5 text-ink-400 shrink-0" />}
            </button>
          ))}
        </div>

        <div className="px-4 py-2 bg-canvas border-t border-line flex items-center gap-3 text-[10px] text-ink-600">
          <span><kbd className="font-semibold">↑↓</kbd> move</span>
          <span><kbd className="font-semibold">↵</kbd> open</span>
          <span><kbd className="font-semibold">esc</kbd> close</span>
        </div>
      </div>
    </div>
  );
}
