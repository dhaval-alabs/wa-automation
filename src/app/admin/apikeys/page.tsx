"use client";

// API keys — a tenant's own credentials for the integration endpoints.
//
// Before this screen the only way a business could call /api/broadcast was with
// the platform's environment key, which is the COMPANY's identity: it reads and
// writes company data. So there was nothing to put here, and no second tenant
// could use the integration API at all.
//
// The two things this screen exists to get right:
//
//   1. The key is shown ONCE. It is stored as a hash, so nobody — not support,
//      not an admin, not the database — can recover it afterwards. That has to
//      be obvious at the moment of creation rather than discovered later.
//
//   2. Permissions are chosen deliberately. A key minted so a website can send
//      OTPs should not also be able to broadcast to every contact the business
//      has, and the only way that stays true is if choosing is easier than
//      ticking everything.

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, KeyRound, Copy, Check, Loader2, ShieldAlert, Trash2 } from "lucide-react";
import { ConfirmProvider, useConfirm } from "@/components/confirm-dialog";
import { keyWarnings, keyAgeDays, KEY_REPLACE_DAYS, KEY_IDLE_DAYS } from "@/lib/keyage";

interface ScopeDef { key: string; label: string; detail: string }
interface ApiKeyRecord {
  id: string; prefix: string; name: string; scopes: string[];
  createdAt: string; createdBy: string; lastUsedAt: string | null; revokedAt: string | null;
}

const when = (iso: string | null) => {
  if (!iso) return "never";
  const d = new Date(iso);
  return Number.isFinite(d.getTime())
    ? d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
    : "—";
};

function Keys() {
  const router = useRouter();
  const confirm = useConfirm();
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [scopes, setScopes] = useState<ScopeDef[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    fetch("/api/admin/apikeys")
      .then(r => r.json())
      .then(d => { setKeys(d.keys ?? []); setScopes(d.scopes ?? []); setError(d.error ?? null); })
      .catch(() => setError("Could not reach the server."))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const toggle = (k: string) => setChosen(s => {
    const next = new Set(s);
    if (next.has(k)) next.delete(k); else next.add(k);
    return next;
  });

  const create = async () => {
    setCreating(true); setError(null);
    try {
      const r = await fetch("/api/admin/apikeys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, scopes: [...chosen] }),
      });
      const d = await r.json();
      if (!r.ok) { setError(d.error ?? "Could not create the key."); return; }
      setFresh(d.key); setCopied(false); setName(""); setChosen(new Set());
      load();
    } finally { setCreating(false); }
  };

  const revoke = async (k: ApiKeyRecord) => {
    const ok = await confirm({
      title: "Revoke this key?",
      message: "Anything using it stops working on its very next request. This cannot be undone — a replacement is a new key, with a new value to deploy.",
      facts: [
        { label: "Name", value: k.name || "(unnamed)" },
        { label: "Key", value: `${k.prefix}…` },
        { label: "Can do", value: k.scopes.join(", ") || "nothing" },
        { label: "Last used", value: when(k.lastUsedAt) },
      ],
      confirmLabel: "Revoke",
      tone: "danger",
    });
    if (!ok) return;
    await fetch("/api/admin/apikeys", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: k.id }),
    });
    load();
  };

  const live = keys.filter(k => !k.revokedAt);
  const dead = keys.filter(k => k.revokedAt);
  const needsCare = live.filter(k => keyWarnings(k).length > 0).length;

  return (
    <div className="min-h-screen bg-canvas">
      <header className="px-6 h-14 bg-white border-b border-line flex items-center gap-3">
        <button onClick={() => router.push("/admin")} className="p-1.5 rounded-lg text-slate-400 hover:bg-canvas hover:text-ink-900" aria-label="Back">
          <ArrowLeft className="w-4 h-4" />
        </button>
        <h1 className="font-bold text-sm text-ink-900">API keys</h1>
      </header>

      <div className="max-w-3xl mx-auto p-6 space-y-5">
        <p className="text-xs text-slate-500">
          For calling Mindbird from your own systems — sending broadcasts, pushing contacts and
          events, OTPs, and the CRM bridge. Each key belongs to this business and reaches only
          this business&apos;s data.
        </p>

        {error && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800 flex gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-px" /><span>{error}</span>
          </div>
        )}

        {needsCare > 0 && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800 flex gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-px" />
            <span>
              {needsCare} key{needsCare === 1 ? " needs" : "s need"} attention. Replace keys older than {KEY_REPLACE_DAYS} days,
              and revoke keys nothing has used for {KEY_IDLE_DAYS} days. Keys never stop working on their own.
            </span>
          </div>
        )}

        {/* The one moment the plaintext exists */}
        {fresh && (
          <section className="bg-white border-2 border-brand-500 rounded-2xl p-5">
            <h2 className="font-bold text-sm text-ink-900 mb-1">Copy it now</h2>
            <p className="text-xs text-slate-500 mb-3">
              This is the only time this key will ever be shown. It is stored as a one-way hash,
              so nobody can look it up again — not us, not you. If it is lost, revoke it and make
              another.
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 font-mono text-[12px] bg-canvas border border-line rounded-lg px-3 py-2 break-all text-ink-900">{fresh}</code>
              <button
                onClick={() => { navigator.clipboard?.writeText(fresh); setCopied(true); }}
                className="shrink-0 inline-flex items-center gap-1.5 text-xs font-bold px-3 py-2 rounded-lg bg-brand-600 text-white hover:bg-brand-700"
              >
                {copied ? <><Check className="w-3.5 h-3.5" /> Copied</> : <><Copy className="w-3.5 h-3.5" /> Copy</>}
              </button>
            </div>
            <button onClick={() => setFresh(null)} className="mt-3 text-[11px] font-bold text-slate-500 hover:text-ink-900">
              I have saved it — hide
            </button>
          </section>
        )}

        {/* Mint */}
        <section className="bg-white border border-line rounded-2xl p-5">
          <h2 className="font-bold text-sm text-ink-900 mb-3">New key</h2>
          <label className="block text-xs font-semibold text-ink-800 mb-1">What is it for?</label>
          <input
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="e.g. Website OTP, Zapier, Nightly contact sync"
            maxLength={80}
            className="w-full text-sm border border-line rounded-lg px-3 py-2 mb-1 focus:outline-none focus:border-brand-500"
          />
          <p className="text-[11px] text-slate-400 mb-4">
            You will not be able to see the key itself later, so the name is how you will know
            which one to revoke.
          </p>

          <p className="text-xs font-semibold text-ink-800 mb-2">What may it do?</p>
          <div className="space-y-2 mb-4">
            {scopes.map(s => (
              <label key={s.key} className="flex gap-2.5 items-start cursor-pointer">
                <input
                  type="checkbox"
                  checked={chosen.has(s.key)}
                  onChange={() => toggle(s.key)}
                  className="mt-0.5 accent-brand-600"
                />
                <span className="min-w-0">
                  <span className="text-xs font-semibold text-ink-900">{s.label}</span>
                  <span className="block text-[11px] text-slate-500">{s.detail}</span>
                </span>
              </label>
            ))}
          </div>
          <p className="text-[11px] text-slate-400 mb-3">
            Give each integration only what it needs. A key that can do one thing is a much
            smaller problem if it leaks.
          </p>

          <button
            onClick={create}
            disabled={creating || !name.trim() || chosen.size === 0}
            className="inline-flex items-center gap-1.5 text-xs font-bold px-4 py-2 rounded-lg bg-ink-900 text-white disabled:opacity-40 hover:bg-ink-800"
          >
            {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <KeyRound className="w-3.5 h-3.5" />}
            Create key
          </button>
        </section>

        {/* Existing */}
        <section className="bg-white border border-line rounded-2xl p-5">
          <h2 className="font-bold text-sm text-ink-900 mb-3">
            Keys {live.length > 0 && <span className="text-slate-400 font-normal">· {live.length} live</span>}
          </h2>
          {loading ? <Loader2 className="w-5 h-5 animate-spin text-slate-300" />
            : keys.length === 0 ? <p className="text-xs text-slate-400">No keys yet.</p>
            : (
              <ul className="divide-y divide-line">
                {[...live, ...dead].map(k => (
                  <li key={k.id} className="py-3 flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-ink-900">
                        {k.name || "(unnamed)"}
                        {k.revokedAt && <span className="ml-2 text-[10px] font-bold uppercase tracking-wide text-slate-400">revoked</span>}
                      </p>
                      <p className="font-mono text-[11px] text-slate-400">{k.prefix}…</p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {k.scopes.join(" · ") || "no permissions"} — created {when(k.createdAt)}
                        {!k.revokedAt && keyAgeDays(k) !== null && ` (${keyAgeDays(k)} days ago)`}
                        {k.createdBy && ` by ${k.createdBy}`}, last used {when(k.lastUsedAt)}
                      </p>
                      {keyWarnings(k).map(w => (
                        <p key={w.kind} className="text-[11px] font-semibold text-amber-700 mt-0.5">{w.kind === "replace" ? "Due for replacement: " : "Unused: "}{w.text}</p>
                      ))}
                    </div>
                    {!k.revokedAt && (
                      <button
                        onClick={() => revoke(k)}
                        className="shrink-0 inline-flex items-center gap-1 text-[11px] font-bold text-rose-600 hover:text-rose-700 px-2 py-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> Revoke
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
        </section>

        <section className="bg-white border border-line rounded-2xl p-5">
          <h2 className="font-bold text-sm text-ink-900 mb-2">How to use one</h2>
          <p className="text-xs text-slate-500 mb-2">Send it as a bearer token:</p>
          <code className="block font-mono text-[11px] bg-canvas border border-line rounded-lg px-3 py-2 text-ink-800 mb-3 break-all">
            Authorization: Bearer mb_live_…
          </code>
          <p className="text-xs text-slate-500">
            This works for every endpoint, one-time codes included. Older integrations may send it as
            <code className="font-mono text-[11px]"> x-otp-secret</code> or <code className="font-mono text-[11px]">x-crm-token</code> instead,
            and those still work. Keep keys on your server, never in a browser or a mobile app, and
            never in a repository.
          </p>
        </section>

        {/* Connecting an outside agent to this account.
            The key IS the login: it is minted here by a signed-in admin and
            carries one tenant's identity. No tool schema has a tenant field,
            so an agent cannot ask for anybody else's data. */}
        <section className="bg-white border border-line rounded-xl p-4">
          <h2 className="font-bold text-sm text-ink-900 mb-2">Connect an AI agent</h2>
          <p className="text-xs text-slate-500 mb-2">
            Point Claude Desktop, Claude Code or your own agent at this address and authenticate
            with a key from above. The agent sees only this business, and only the tools that
            key&apos;s permissions cover.
          </p>
          <code className="block font-mono text-[11px] bg-canvas border border-line rounded-lg px-3 py-2 text-ink-800 mb-3 break-all">
            {typeof window === "undefined" ? "/api/mcp" : `${window.location.origin}/api/mcp`}
          </code>
          <p className="text-xs text-slate-500">
            Send the key as <code className="font-mono text-[11px]">Authorization: Bearer …</code>,
            the same header as above. Revoking it cuts the agent off immediately. Today the agent
            can <b>read</b> contacts and conversations; it cannot send, change or delete anything.
          </p>
        </section>
      </div>
    </div>
  );
}

export default function ApiKeysPage() {
  return <ConfirmProvider><Keys /></ConfirmProvider>;
}
