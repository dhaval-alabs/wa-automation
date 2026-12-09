"use client";

// The tenant register, and the only place it can be changed.
//
// The board at /admin/owner answers "is anything broken right now?". This
// answers "who is on the platform, and what is their commercial state?" — and
// unlike the board it writes.
//
// Two things shape the screen. Suspending a tenant is not a display change: the
// cron sweep skips a suspended tenant, so their queued broadcasts, drip
// sequences and follow-ups all stop. That is confirmed, with the consequence
// spelled out, not toggled. And every change is written to an audit trail shown
// on the same screen, because an owner action on someone else's business should
// be answerable for later.

import { useState, useEffect, useCallback } from "react";
import { Eye, History, Loader2, Plus, ShieldAlert, X } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Badge, PageHead, STATUS_TONE, shortDate, when } from "../_ui";
import { ConfirmProvider, useConfirm } from "@/components/confirm-dialog";
import { PLAN_TIERS } from "@/lib/plantiers";

type Tenant = {
  id: string; name: string; slug: string; status: string; createdAt: string;
  plan: string | null; trialEndsAt: string | null; renewsAt: string | null;
  graceUntil: string | null; gstin: string | null; notes?: string;
  // 0096. deletedAt set = dark. deletedAt set with purgeAfter null = purged.
  deletedAt: string | null; purgeAfter: string | null;
};
type Audit = { id: string; tenantId: string | null; actorEmail: string; action: string; detail: Record<string, unknown>; at: string };
type Stats = { channels: number; members: number; conversations: number; messages30d: number; aiCredits: number; aiAllowance: number | null; partial: boolean };

const COMPANY = "00000000-0000-0000-0000-000000000001";

// Mirrors DELETION_WINDOW_DAYS in tenantdelete.ts. Stated rather than fetched:
// it is a sentence in a dialog, and the server is what actually enforces it.
const DELETION_WINDOW_DAYS = 30;

const STATUSES = ["active", "trialing", "grace", "suspended", "cancelled"] as const;

// Suspension and cancellation stop sending. Saying so at the point of the
// decision is the whole reason this map exists — and keeping it TRUE matters
// just as much: this text used to say replies were unaffected, which was
// accurate only while the status gated the cron alone. It now gates every
// outbound message (sendgate.ts), so the old wording would have understated a
// suspension to the person deciding whether to apply one.
const STATUS_EFFECT: Record<string, string> = {
  active:    "Everything runs normally.",
  trialing:  "Everything runs normally. The trial end date is for your records — nothing enforces it yet.",
  grace:     "Everything still runs. Grace is the window after a failed payment, before sending stops.",
  suspended: "ALL sending stops — broadcasts, drip sequences, AI follow-ups AND replies to customers who message in. Inbound messages are still received and stored; nothing goes back out.",
  cancelled: "All sending stops, permanently. Same effect as suspended; the difference is what it means commercially.",
};


function Board() {
  const ask = useConfirm();
  // ?open=<id> so the palette, and any link anyone sends, lands on the tenant
  // rather than on the list with a note to scroll.
  const params = useSearchParams();
  const [tenants, setTenants] = useState<Tenant[] | null>(null);
  const [ownerHome, setOwnerHome] = useState<string>(COMPANY);
  const [audit, setAudit] = useState<Audit[]>([]);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(params.get("open"));
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      const r = await fetch("/api/owner/tenants", { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setTenants(j.tenants);
      if (typeof j.ownerTenantId === "string") setOwnerHome(j.ownerTenantId);
      setAudit(j.audit ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setTenants([]);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  return (
    <div className="space-y-4">
      <PageHead title="Tenants" subtitle="Every business on Mindbird"
        action={
          <button onClick={() => setCreating(true)}
            className="shrink-0 flex items-center gap-2 px-3 h-9 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-sm font-semibold">
            <Plus className="w-4 h-4" /> New tenant
          </button>
        } />

        {error && (
          <div className="rounded-card border border-red-200 bg-red-50 p-4 text-sm text-red-700">
            {error}
          </div>
        )}

        {tenants === null ? (
          <div className="flex items-center gap-2 text-sm text-ink-400 py-12 justify-center">
            <Loader2 className="w-4 h-4 animate-spin" /> Loading the register…
          </div>
        ) : tenants.length === 0 && !error ? (
          <div className="rounded-card border border-line bg-white p-8 text-center text-sm text-ink-400">
            No tenants yet.
          </div>
        ) : (
          <div className="rounded-card border border-line bg-white overflow-hidden">
            {tenants.map(t => (
              <button key={t.id} onClick={() => setOpen(t.id)}
                className="w-full flex items-center gap-4 px-4 py-3 border-b border-line last:border-0 hover:bg-canvas text-left">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-ink-900 text-sm truncate">{t.name}</span>
                    {t.id === ownerHome && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-canvas text-ink-600 font-medium">your workspace</span>
                    )}
                  </div>
                  <div className="text-xs text-ink-400 truncate">/{t.slug} · joined {shortDate(t.createdAt)}</div>
                </div>
                <span className="text-xs text-ink-600 hidden sm:block">{t.plan ?? "no plan"}</span>
<Badge tone={STATUS_TONE[t.status] ?? "muted"}>{t.status}</Badge>
              </button>
            ))}
          </div>
        )}

        {audit.length > 0 && (
          <div className="rounded-card border border-line bg-white p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-ink-900 mb-3">
              <History className="w-4 h-4 text-ink-400" /> Recent owner actions
            </div>
            <div className="space-y-1.5">
              {audit.slice(0, 10).map(a => (
                <div key={a.id} className="text-xs text-ink-600 flex gap-2">
                  <span className="text-ink-400 shrink-0 w-28">{when(a.at)}</span>
                  <span className="font-medium text-ink-900">{a.action}</span>
                  <span className="truncate">{describe(a.detail)}</span>
                  <span className="ml-auto text-ink-400 shrink-0 hidden sm:block">{a.actorEmail}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      {open && <Drawer id={open} ownerHome={ownerHome} onClose={() => setOpen(null)} onSaved={load} ask={ask} />}
      {creating && <CreateDrawer onClose={() => setCreating(false)} onSaved={load} />}
    </div>
  );
}

// "status active → suspended, plan growth → enterprise"
function describe(detail: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(detail ?? {})) {
    if (v && typeof v === "object" && "from" in (v as object) && "to" in (v as object)) {
      const { from, to } = v as { from: unknown; to: unknown };
      parts.push(`${k} ${from ?? "—"} → ${to ?? "—"}`);
    } else parts.push(`${k} ${String(v)}`);
  }
  return parts.join(", ");
}

function Drawer({ id, ownerHome, onClose, onSaved, ask }: {
  id: string; ownerHome: string; onClose: () => void; onSaved: () => void;
  ask: (o: Parameters<ReturnType<typeof useConfirm>>[0]) => Promise<boolean>;
}) {
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [audit, setAudit] = useState<Audit[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notes, setNotes] = useState("");

  const load = useCallback(async () => {
    const r = await fetch(`/api/owner/tenants/${id}`, { cache: "no-store" });
    const j = await r.json();
    if (!r.ok) { setError(j.error || `HTTP ${r.status}`); return; }
    setTenant(j.tenant); setStats(j.stats); setAudit(j.audit ?? []); setNotes(j.tenant.notes ?? "");
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  const patch = async (body: Record<string, unknown>) => {
    setSaving(true); setError("");
    try {
      const r = await fetch(`/api/owner/tenants/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setTenant(j.tenant);
      await load();
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setSaving(false); }
  };

  // Request / cancel / purge. Separate from patch() because these are not
  // field edits — they are stage changes, and the server refuses an impossible
  // one (purging before the window, purging the company) with a message worth
  // showing verbatim.
  const deletion = async (body: Record<string, unknown>) => {
    setSaving(true); setError("");
    try {
      const r = await fetch(`/api/owner/tenants/${id}/deletion`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      await load();
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setSaving(false); }
  };

  const changeStatus = async (next: string) => {
    if (!tenant || next === tenant.status) return;
    const stops = next === "suspended" || next === "cancelled";
    const ok = await ask({
      title: stops ? `Stop ${tenant.name}'s scheduled sending?` : `Set ${tenant.name} to ${next}?`,
      message: STATUS_EFFECT[next],
      facts: [
        { label: "Tenant", value: `${tenant.name} (/${tenant.slug})` },
        { label: "Status", value: `${tenant.status} → ${next}` },
      ],
      tone: stops ? "caution" : "neutral",
      confirmLabel: stops ? "Stop sending" : "Change status",
    });
    if (ok) await patch({ status: next });
  };

  // The plan decides every feature and limit the business gets. Confirmed like
  // a status change, and recorded in the history below.
  const planLabel = (p: string | null) => PLAN_TIERS.find(t => t.tier === p)?.label ?? (p ? `${p} (unknown — gets Inbox)` : "No plan (Inbox)");
  const changePlan = async (next: string) => {
    if (!tenant || next === (tenant.plan ?? "")) return;
    const ok = await ask({
      title: `Move ${tenant.name} to ${planLabel(next || null)}?`,
      message: "Features and limits change for everyone in this business within a few minutes.",
      facts: [
        { label: "Tenant", value: `${tenant.name} (/${tenant.slug})` },
        { label: "Plan", value: `${planLabel(tenant.plan)} → ${planLabel(next || null)}` },
      ],
      tone: "neutral",
      confirmLabel: "Change plan",
    });
    if (ok) await patch({ plan: next || null });
  };

  // The company (server-set WhatsApp number and keys) and the business the
  // owner works in are both refused suspension and deletion by the server.
  const isProtected = !!tenant && (tenant.id === COMPANY || tenant.id === ownerHome);

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-ink-900/20" onClick={onClose}>
      <div className="w-full max-w-md bg-white h-full overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="sticky top-0 bg-white border-b border-line px-5 py-4 flex items-center justify-between">
          <div className="min-w-0">
            <div className="font-bold text-ink-900 truncate">{tenant?.name ?? "…"}</div>
            {tenant && <div className="text-xs text-ink-400">/{tenant.slug}</div>}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {tenant && tenant.id !== ownerHome && <ViewAsButton tenantId={tenant.id} />}
            <button onClick={onClose} className="text-ink-400 hover:text-ink-900"><X className="w-5 h-5" /></button>
          </div>
        </div>

        {!tenant ? (
          <div className="p-8 flex justify-center"><Loader2 className="w-4 h-4 animate-spin text-ink-400" /></div>
        ) : (
          <div className="p-5 space-y-6">
            {error && <div className="rounded-control border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>}

            {isProtected && (
              <div className="rounded-control border border-line bg-canvas p-3 text-xs text-ink-600 flex gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 text-ink-400" />
                <span>{tenant.id === ownerHome
                  ? "This is the workspace you work in as the platform owner. It cannot be suspended, cancelled or deleted."
                  : "This business uses the WhatsApp number and keys set on the server. It cannot be suspended, cancelled or deleted."}</span>
              </div>
            )}

            <section>
              <div className="text-xs font-semibold text-ink-400 uppercase tracking-wide mb-2">Status</div>
              <div className="flex flex-wrap gap-1.5">
                {STATUSES.map(s => {
                  const blocked = isProtected && (s === "suspended" || s === "cancelled");
                  return (
                    <button key={s} disabled={saving || blocked} onClick={() => changeStatus(s)}
                      title={blocked ? "This business is protected" : STATUS_EFFECT[s]}
                      className={`text-xs px-2.5 py-1.5 rounded-control border font-medium transition-colors
                        ${tenant.status === s ? "border-ink-900 bg-ink-900 text-white"
                          : blocked ? "border-line text-ink-400 cursor-not-allowed"
                          : "border-line text-ink-600 hover:border-ink-400"}`}>
                      {s}
                    </button>
                  );
                })}
              </div>
              <p className="text-xs text-ink-400 mt-2">{STATUS_EFFECT[tenant.status]}</p>
            </section>

            {stats && (
              <section>
                <div className="text-xs font-semibold text-ink-400 uppercase tracking-wide mb-2">Usage</div>
                <div className="grid grid-cols-2 gap-2">
                  {[["Numbers", stats.channels], ["Members", stats.members],
                    ["Conversations", stats.conversations], ["Messages (30d)", stats.messages30d]].map(([l, v]) => (
                    <div key={l as string} className="rounded-control border border-line p-2.5">
                      <div className="text-[11px] text-ink-400">{l}</div>
                      <div className="text-lg font-semibold text-ink-900">{stats.partial ? "—" : String(v)}</div>
                    </div>
                  ))}
                </div>
                {stats.partial && <p className="text-xs text-ink-400 mt-1.5">Some counts could not be read — shown as dashes rather than zero.</p>}
              </section>
            )}

            <section className="space-y-2">
              <div className="text-xs font-semibold text-ink-400 uppercase tracking-wide">Commercial</div>
              <label className="flex justify-between items-center text-sm gap-3">
                <span className="text-ink-400">Plan</span>
                <select aria-label="Plan" value={tenant.plan ?? ""} disabled={saving}
                  onChange={e => void changePlan(e.target.value)}
                  className="border border-line rounded-control px-2 py-1.5 text-sm text-ink-900">
                  <option value="">No plan (Inbox)</option>
                  {PLAN_TIERS.map(p => <option key={p.tier} value={p.tier}>{p.label}</option>)}
                  {tenant.plan && !PLAN_TIERS.some(p => p.tier === tenant.plan) && (
                    <option value={tenant.plan} disabled>{planLabel(tenant.plan)}</option>
                  )}
                </select>
              </label>
              {tenant.status === "trialing" && (
                <p className="text-xs text-ink-400">On trial: the trial&apos;s features apply until the status is changed.</p>
              )}
              {([["Trial ends", shortDate(tenant.trialEndsAt)],
                 ["Renews", shortDate(tenant.renewsAt)], ["Grace until", shortDate(tenant.graceUntil)],
                 ["GSTIN", tenant.gstin || "—"],
                 // Credits on MINDBIRD's Gemini key. A business on its own key
                 // is billed by its provider and uses none, which is why zero
                 // can mean "own key" as well as "not used". AI spend has both.
                 ["AI credits this month", stats
                    ? `${stats.aiCredits.toLocaleString("en-IN")}${stats.aiAllowance === null ? " (no ceiling)" : ` of ${stats.aiAllowance.toLocaleString("en-IN")}`}`
                    : "—"]] as [string, string][]).map(([l, v]) => (
                <div key={l} className="flex justify-between text-sm">
                  <span className="text-ink-400">{l}</span><span className="text-ink-900">{v}</span>
                </div>
              ))}
            </section>

            <AddonsSection tenantId={id} plan={tenant.plan} />

            <section>
              <div className="text-xs font-semibold text-ink-400 uppercase tracking-wide mb-2">Notes</div>
              <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={3}
                placeholder="Why this status, what was agreed, who introduced them…"
                className="w-full border border-line rounded-control px-3 py-2 text-sm text-ink-900 placeholder:text-ink-400" />
              <button disabled={saving || notes === (tenant.notes ?? "")} onClick={() => patch({ notes })}
                className="mt-2 text-xs px-3 py-1.5 rounded-control bg-ink-900 text-white font-medium disabled:opacity-40">
                Save note
              </button>
            </section>

            {/* The other half of offboarding, and the one customers ask for far
                more often than deletion. Offered above it deliberately: taking
                a copy before destroying anything is the right order. */}
            <section>
              <div className="text-xs font-semibold text-ink-400 uppercase tracking-wide mb-2">Data</div>
              <p className="text-xs text-ink-400 mb-2">
                Contacts, conversations, every message, campaigns and the knowledge base, as one
                JSON file. Credentials are never included.
              </p>
              <a
                href={`/api/owner/tenants/${id}/export`}
                className="inline-block text-xs px-3 py-1.5 rounded-control border border-line text-ink-900 font-medium hover:bg-canvas"
              >
                Export their data
              </a>
            </section>

            {/* Offboarding. Two stages with a window between them, because a
                button that immediately destroys a business's history is one
                misclick from an incident nobody can undo. */}
            <section>
              <div className="text-xs font-semibold text-rose-600 uppercase tracking-wide mb-2">Deletion</div>
              {!tenant.deletedAt ? (
                <>
                  <p className="text-xs text-ink-400 mb-2">
                    Stops sending and sign-in at once. Nothing is destroyed for {DELETION_WINDOW_DAYS} days,
                    and it can be undone at any point in that time.
                  </p>
                  <button
                    disabled={saving || isProtected}
                    onClick={async () => {
                      const ok = await ask({
                        title: `Delete ${tenant.name}?`,
                        message: `Their workspace goes dark immediately — no sending, and nobody on their team can sign in. Nothing is destroyed yet: you have ${DELETION_WINDOW_DAYS} days to undo this.`,
                        facts: [
                          { label: "Business", value: tenant.name },
                          { label: "Conversations", value: String(stats?.conversations ?? "—") },
                          { label: "Team members", value: String(stats?.members ?? "—") },
                        ],
                        confirmLabel: "Go dark",
                        tone: "danger",
                      });
                      if (ok) await deletion({ action: "request", reason: notes });
                    }}
                    className="text-xs px-3 py-1.5 rounded-control border border-rose-300 text-rose-700 font-medium disabled:opacity-40"
                  >
                    {isProtected ? "This business cannot be deleted" : "Delete this business"}
                  </button>
                </>
              ) : (
                <>
                  <p className="text-xs text-ink-600 mb-2">
                    {tenant.purgeAfter
                      ? <>Dark since {shortDate(tenant.deletedAt)}. Data can be destroyed from {shortDate(tenant.purgeAfter)}, and not before.</>
                      : <>Purged. Only an anonymised record remains.</>}
                  </p>
                  {tenant.purgeAfter && (
                    <div className="flex gap-2">
                      <button
                        disabled={saving}
                        onClick={() => deletion({ action: "cancel" })}
                        className="text-xs px-3 py-1.5 rounded-control bg-ink-900 text-white font-medium disabled:opacity-40"
                      >
                        Restore
                      </button>
                      <button
                        disabled={saving}
                        onClick={async () => {
                          const due = new Date(tenant.purgeAfter!).getTime() <= Date.now();
                          const ok = await ask({
                            title: "Destroy this data permanently?",
                            message: due
                              ? "Every conversation, contact, template and message belonging to this business is deleted. This cannot be undone and there is no backup to restore from here."
                              : `This business is not due until ${shortDate(tenant.purgeAfter)}. Purging now destroys their data before the window they were given has passed.`,
                            facts: [
                              { label: "Business", value: tenant.name },
                              { label: "Conversations", value: String(stats?.conversations ?? "—") },
                              { label: "Team members", value: String(stats?.members ?? "—") },
                              { label: "Due", value: shortDate(tenant.purgeAfter) },
                            ],
                            confirmLabel: "Destroy permanently",
                            tone: "danger",
                            // The one action on the platform with no way back.
                            typeToConfirm: tenant.name,
                          });
                          if (ok) await deletion({ action: "purge", confirm: tenant.id, force: !due });
                        }}
                        className="text-xs px-3 py-1.5 rounded-control bg-rose-600 text-white font-medium disabled:opacity-40"
                      >
                        Purge data
                      </button>
                    </div>
                  )}
                </>
              )}
            </section>

            <section>
              <div className="text-xs font-semibold text-ink-400 uppercase tracking-wide mb-2">History</div>
              {audit.length === 0 ? (
                <p className="text-xs text-ink-400">Nothing recorded yet.</p>
              ) : (
                <div className="space-y-1.5">
                  {audit.map(a => (
                    <div key={a.id} className="text-xs text-ink-600">
                      <span className="text-ink-400">{when(a.at)}</span>{" · "}
                      <span className="font-medium text-ink-900">{a.action}</span>{" "}
                      {describe(a.detail)}
                      <div className="text-ink-400">{a.actorEmail}</div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

// Storage packs, Extended history and Enterprise limits for one business.
// Granted here by billing; the business sees them in Settings > Files and storage.
type AddonGrant = { id: string; addon_code: string; quantity: number; starts_at: string; ends_at: string | null };
type AddonOffer = { code: string; name: string; kind: "storage" | "history"; storage_gb: number | null; history_months: number | null; plan_tier: string | null; price_monthly_paise: number | null };
const LIMIT_FIELDS: [string, string][] = [
  ["storage_gb", "Storage (GB)"], ["max_file_mb", "Largest document/video (MB)"], ["max_photo_mb", "Largest photo (MB)"],
  ["file_retention_months", "Chat files kept (months)"], ["fast_search_months", "Fast search (months)"], ["voice_retention_days", "Voice audio kept (days)"],
];

function AddonsSection({ tenantId, plan }: { tenantId: string; plan: string | null }) {
  const [grants, setGrants] = useState<AddonGrant[]>([]);
  const [offers, setOffers] = useState<AddonOffer[]>([]);
  const [override, setOverride] = useState<Record<string, string>>({});
  const [code, setCode] = useState("");
  const [qty, setQty] = useState(1);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    const r = await fetch(`/api/owner/tenants/${tenantId}/addons`, { cache: "no-store" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setMsg(j.error || `HTTP ${r.status}`); return; }
    setGrants(j.grants ?? []); setOffers(j.catalogue ?? []);
    setOverride(Object.fromEntries(Object.entries(j.override ?? {}).map(([k, v]) => [k, v === null ? "" : String(v)])));
  }, [tenantId]);
  useEffect(() => { void load(); }, [load]);

  const post = async (body: Record<string, unknown>, done: string) => {
    setBusy(true); setMsg("");
    try {
      const r = await fetch(`/api/owner/tenants/${tenantId}/addons`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setMsg(done); await load();
    } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  const now = Date.now();
  const live = grants.filter(g => !g.ends_at || Date.parse(g.ends_at) > now);
  const usable = offers.filter(o => o.kind === "storage" || !o.plan_tier || o.plan_tier === plan);
  const nameOf = (c: string) => offers.find(o => o.code === c)?.name ?? c;
  return (
    <section className="space-y-2">
      <div className="text-xs font-semibold text-ink-400 uppercase tracking-wide">Storage add-ons</div>
      {live.length === 0 && <p className="text-xs text-ink-400">None. The plan&apos;s own limits apply.</p>}
      {live.map(g => (
        <div key={g.id} className="flex items-center justify-between gap-2 text-sm">
          <span className="text-ink-900">{nameOf(g.addon_code)}{g.quantity > 1 ? ` × ${g.quantity}` : ""}{g.ends_at ? <span className="text-ink-400"> (until {new Date(g.ends_at).toLocaleDateString("en-IN")})</span> : null}</span>
          <button disabled={busy} onClick={() => post({ action: "end", grantId: g.id }, "Add-on ended.")} className="text-xs px-2 py-1 rounded-control border border-line text-ink-600 disabled:opacity-40">End</button>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <select value={code} onChange={e => setCode(e.target.value)} className="border border-line rounded-control px-2 py-1.5 text-sm text-ink-900">
          <option value="">Add an add-on…</option>
          {usable.map(o => <option key={o.code} value={o.code}>{o.name}{o.price_monthly_paise !== null ? ` (Rs ${Math.round(o.price_monthly_paise / 100).toLocaleString("en-IN")}/mo)` : " (quoted)"}</option>)}
        </select>
        <input type="number" min={1} max={100} value={qty} onChange={e => setQty(Math.max(1, Math.min(100, Number(e.target.value) || 1)))} aria-label="Quantity" className="w-16 border border-line rounded-control px-2 py-1.5 text-sm" />
        <button disabled={busy || !code} onClick={() => post({ action: "grant", code, quantity: qty }, "Add-on granted.")} className="text-xs px-3 py-1.5 rounded-control bg-ink-900 text-white font-medium disabled:opacity-40">Grant</button>
      </div>
      {plan === "enterprise" && (
        <div className="space-y-1.5 pt-1">
          <div className="text-[11px] text-ink-400">Enterprise limits for this business. Empty uses the plan; these win over it.</div>
          <div className="grid grid-cols-2 gap-2">
            {LIMIT_FIELDS.map(([k, label]) => (
              <label key={k} className="text-[11px] text-ink-400">{label}
                <input inputMode="numeric" value={override[k] ?? ""} onChange={e => setOverride(o => ({ ...o, [k]: e.target.value.replace(/\D/g, "") }))}
                  className="mt-0.5 w-full border border-line rounded-control px-2 py-1 text-sm text-ink-900" />
              </label>
            ))}
          </div>
          <button disabled={busy} onClick={() => post({ action: "override", limits: Object.fromEntries(Object.entries(override).filter(([, v]) => v !== "").map(([k, v]) => [k, Number(v)])) }, "Limits saved.")}
            className="text-xs px-3 py-1.5 rounded-control bg-ink-900 text-white font-medium disabled:opacity-40">Save limits</button>
        </div>
      )}
      {msg && <p className="text-xs text-ink-600">{msg}</p>}
    </section>
  );
}

function CreateDrawer({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [touched, setTouched] = useState(false);
  const [status, setStatus] = useState<string>("trialing");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // The slug follows the name until it is edited by hand, and then stops —
  // otherwise typing a slug and then correcting a typo in the name silently
  // discards what was typed.
  const effectiveSlug = touched ? slug : name.toLowerCase().normalize("NFKD")
    .replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

  const submit = async () => {
    setSaving(true); setError("");
    try {
      const r = await fetch("/api/owner/tenants", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, slug: effectiveSlug, status }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      onSaved(); onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setSaving(false); }
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-ink-900/20" onClick={onClose}>
      <div className="w-full max-w-md bg-white h-full overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="border-b border-line px-5 py-4 flex items-center justify-between">
          <div className="font-bold text-ink-900">New tenant</div>
          <button onClick={onClose} className="text-ink-400 hover:text-ink-900"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-5 space-y-4">
          {error && <div className="rounded-control border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>}

          <label className="block">
            <span className="text-xs font-semibold text-ink-400 uppercase tracking-wide">Business name</span>
            <input value={name} onChange={e => setName(e.target.value)} autoFocus
              className="mt-1 w-full border border-line rounded-control px-3 py-2 text-sm text-ink-900" />
          </label>

          <label className="block">
            <span className="text-xs font-semibold text-ink-400 uppercase tracking-wide">Slug</span>
            <input value={effectiveSlug} onChange={e => { setTouched(true); setSlug(e.target.value); }}
              className="mt-1 w-full border border-line rounded-control px-3 py-2 text-sm text-ink-900 font-mono" />
            <span className="text-xs text-ink-400">Permanent and public. It cannot be changed later.</span>
          </label>

          <label className="block">
            <span className="text-xs font-semibold text-ink-400 uppercase tracking-wide">Status</span>
            <select value={status} onChange={e => setStatus(e.target.value)}
              className="mt-1 w-full border border-line rounded-control px-3 py-2 text-sm text-ink-900 bg-white">
              {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>

          <div className="rounded-control border border-line bg-canvas p-3 text-xs text-ink-600">
            This creates the register row only. The tenant has no WhatsApp number, no team
            member and no channel until those are added, so it cannot send or receive
            anything yet — which is the correct starting state, not a missing step.
          </div>

          <button disabled={saving || !name.trim() || !effectiveSlug} onClick={submit}
            className="w-full py-2.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white font-semibold text-sm disabled:opacity-40 flex items-center justify-center gap-2">
            {saving && <Loader2 className="w-4 h-4 animate-spin" />} Create tenant
          </button>
        </div>
      </div>
    </div>
  );
}

export default function TenantsPage() {
  return <ConfirmProvider><Board /></ConfirmProvider>;
}

// "View as" — open this business's workspace read-only, for support.
//
// Not offered for the company's own tenant: that is the workspace the owner is
// already in, so it would be a no-op that looks like a feature.
function ViewAsButton({ tenantId }: { tenantId: string }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function go() {
    setBusy(true); setErr(null);
    try {
      const res = await fetch("/api/owner/impersonate", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setErr(d.error || "Could not start"); setBusy(false); return; }
      // Straight to the portal, not back to the owner board: the point is to
      // see what they see. A full navigation so nothing rendered as the owner
      // survives into the impersonated view.
      window.location.href = "/admin";
    } catch {
      setErr("Could not start"); setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-2">
      {err && <span className="text-[11px] text-red-700">{err}</span>}
      <button onClick={go} disabled={busy} title="Open their workspace read-only, for support"
        className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:border-brand-500 hover:text-ink-900 disabled:opacity-60 flex items-center gap-1.5">
        <Eye className="w-3.5 h-3.5" /> {busy ? "Opening…" : "View as"}
      </button>
    </div>
  );
}
