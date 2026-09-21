"use client";

// The banner that says you are not looking at your own data.
//
// Unmissable on purpose. The failure this prevents is not a security one — the
// session is already read-only and already audited — it is the owner reading a
// customer's numbers, forgetting, and acting on them as though they were the
// company's. A subtle indicator would be worse than none, because it would
// create the impression of having been told.
//
// Rendered from the server's answer rather than from anything the browser
// remembers, so it cannot show stale state after the 30-minute cookie expires.

import { useCallback, useEffect, useState } from "react";
import { Eye, LogOut } from "lucide-react";

interface State { tenantId: string; name: string; startedAt: number }

export default function ImpersonationBanner() {
  const [state, setState] = useState<State | null>(null);
  const [leaving, setLeaving] = useState(false);

  const check = useCallback(() => {
    fetch("/api/owner/impersonate", { cache: "no-store" })
      .then(r => r.json())
      .then(d => setState(d.impersonating ?? null))
      .catch(() => setState(null));
  }, []);

  useEffect(() => { check(); }, [check]);

  // Poll only once impersonation is actually active. The cookie expires on its
  // own after 30 minutes and the banner has to disappear when it does — but
  // polling regardless would have every ordinary admin's browser hitting an
  // owner-gated endpoint for a 403 once a minute, forever, to be told nothing.
  useEffect(() => {
    if (!state) return;
    const t = setInterval(check, 60_000);
    return () => clearInterval(t);
  }, [state, check]);

  if (!state) return null;

  async function leave() {
    setLeaving(true);
    try {
      await fetch("/api/owner/impersonate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reset: true }),
      });
      // Full reload rather than a state update: every screen already fetched
      // data as the impersonated tenant, and leaving them showing it would be
      // the exact confusion this banner exists to prevent.
      window.location.reload();
    } catch {
      setLeaving(false);
    }
  }

  return (
    <div className="sticky top-0 z-50 bg-amber-500 text-amber-950">
      <div className="flex items-center gap-3 px-4 py-2">
        <Eye className="w-4 h-4 shrink-0" />
        <p className="text-[13px] font-semibold min-w-0 flex-1 truncate">
          Viewing <span className="font-extrabold">{state.name}</span> as the platform owner — read-only.
          <span className="font-normal"> Nothing you do here can change their data.</span>
        </p>
        <button
          onClick={leave}
          disabled={leaving}
          className="shrink-0 px-2.5 py-1 rounded-control bg-amber-950 text-amber-50 text-xs font-bold hover:bg-amber-900 disabled:opacity-60 flex items-center gap-1.5">
          <LogOut className="w-3 h-3" /> {leaving ? "Leaving…" : "Leave"}
        </button>
      </div>
    </div>
  );
}
