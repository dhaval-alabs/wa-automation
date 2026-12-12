"use client";

// Integrations → LeadSquared: everything about LeadSquared in one drawer.
//
// It used to be split: the three keys and the two switches (pause sync, follow
// ownership) sat in Settings next to the AI keys, while Integrations showed a
// second, thinner copy of the same key form. LeadSquared is an integration like
// the others, so it lives here, and Settings keeps only the AI keys.
//
// A saved key is never sent back to the browser (tenantsecrets.ts): a set key
// shows as "saved" and is replaced, not edited.

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CircleCheck, Loader2, Plug, Trash2 } from "lucide-react";
import { useConfirm } from "@/components/confirm-dialog";
import { apiErrorText, delJson, getJson, postJson, putJson } from "@/lib/apicall";
import type { IntegrationField } from "@/lib/integrations/catalog";

const inp = "border border-line rounded-control px-3 py-2 text-sm bg-white text-ink-900 placeholder:text-ink-400";
const SECRETS_URL = "/api/admin/settings/secrets";

export type LsqKey = {
  key: string; label: string; hint: string; group: string;
  set: boolean; source: "tenant" | "server" | "platform" | "none" | "unreadable"; updatedBy: string | null;
};
export type LsqState = {
  keys: LsqKey[];
  /** The same check the sync itself runs (lsqConfigured), not a guess from the keys. */
  connected: boolean;
  /** null while loading; false is a real value for both switches. */
  paused: boolean | null;
  ownerOn: boolean | null;
  /** Messages waiting to reach LeadSquared, when paused. */
  buffered: number | null;
};
type Msg = { ok: boolean; text: string } | null;
type SecretsReply = { secrets?: LsqKey[]; connections?: { leadsquared?: boolean } };
type SettingsReply = { crmPaused?: { enabled?: boolean }; crmOwnerSync?: { enabled?: boolean } };

const onlyLsq = (s: LsqKey[] | undefined) => (s ?? []).filter(k => k.group === "leadsquared");
const shortLabel = (k: LsqKey) => k.label.replace(/^LeadSquared /, "");
/** A row saved here, readable or not: it can be removed. */
const savedHere = (k: LsqKey | undefined) => k?.source === "tenant" || k?.source === "unreadable";
const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

function statusLine(state: LsqState): { ok: boolean; title: string; detail: string } {
  if (state.connected) {
    return { ok: true, title: "LeadSquared: connected.", detail: "Conversations and new leads are syncing with your LeadSquared account." };
  }
  const missing = state.keys.filter(k => k.source === "none").map(shortLabel);
  // Saved here, but the server can't unlock it (tenantsecrets.ts): not used,
  // and no other key is used in its place, so it must be pasted again.
  const unreadable = state.keys.filter(k => k.source === "unreadable").map(shortLabel);
  if (unreadable.length) {
    const one = unreadable.length === 1;
    return {
      ok: false, title: "LeadSquared: not connected.",
      detail: `Your saved ${list(unreadable)} can't be read any more, so ${one ? "it isn't" : "they aren't"} being used. Paste your ${list(unreadable)} again${missing.length ? `, add your ${list(missing)},` : ""} below and press Save keys.`,
    };
  }
  return {
    ok: false, title: "LeadSquared: not connected.",
    detail: missing.length
      ? `Add your ${list(missing)} below.`
      : "All three keys are saved, but LeadSquared isn't switched on for this workspace yet, so nothing can be posted to a lead's timeline. Contact support to finish setting it up.",
  };
}

const badge = (k: LsqKey | undefined) =>
  k?.source === "unreadable" ? { text: "can't be read", cls: "bg-red-50 text-red-700" }
  : k?.source === "tenant" ? { text: "saved here", cls: "bg-brand-50 text-brand-700" }
  : k?.source === "server" ? { text: "set on the server", cls: "bg-brand-50 text-brand-700" }
  : { text: "not set", cls: "bg-ink-100 text-ink-500" };

export function LeadSquaredSetupView({ state, fields, busy, msg, onSaveKeys, onRemoveKeys, onTogglePause, onToggleOwner }: {
  state: LsqState; fields: IntegrationField[]; busy: boolean; msg: Msg;
  onSaveKeys: (values: Record<string, string>) => Promise<void>;
  onRemoveKeys: () => Promise<void>;
  onTogglePause: () => Promise<void>;
  onToggleOwner: () => Promise<void>;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const status = statusLine(state);
  const byKey = new Map(state.keys.map(k => [k.key, k]));
  const anySaved = state.keys.some(savedHere);
  const typed = Object.values(drafts).some(v => v.trim());
  // The switches only do something once LeadSquared is connected — but a
  // paused sync or a live ownership rule is never hidden, so it can be undone.
  const showSwitches = state.connected || state.paused === true || state.ownerOn === true;

  return (
    <div className="space-y-5">
      <div className={`rounded-control px-3 py-2.5 text-xs flex items-start gap-2 ${status.ok ? "bg-brand-50 text-brand-700" : "bg-amber-50 text-amber-800"}`}>
        {status.ok ? <CircleCheck className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
        <p><b>{status.title}</b> {status.detail}</p>
      </div>

      <div className="space-y-3 border border-line rounded-card p-4">
        <div>
          <p className="text-sm font-extrabold text-ink-900">Your LeadSquared keys</p>
          <p className="text-[11px] text-slate-500 mt-0.5">Used for this business only. Stored encrypted: once saved, a key is never shown again, only replaced.</p>
        </div>
        {fields.map(f => {
          const k = byKey.get(f.key);
          const b = badge(k);
          const saved = k?.source === "tenant" || k?.source === "server";
          return (
            <label key={f.key} className="block space-y-1">
              <span className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-slate-600">{f.label}{f.required ? " *" : ""}</span>
                <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${b.cls}`}>{b.text}</span>
              </span>
              <input className={`${inp} w-full`} type={f.secret ? "password" : "text"} autoComplete="off"
                placeholder={k?.source === "unreadable" ? "Paste it again" : saved ? "Saved — leave blank to keep" : f.placeholder}
                value={drafts[f.key] ?? ""} onChange={e => setDrafts(d => ({ ...d, [f.key]: e.target.value }))} />
              {savedHere(k) && k?.updatedBy && <span className="block text-[11px] text-slate-400">Saved by {k.updatedBy}.</span>}
              {f.hint && <span className="block text-[11px] text-slate-400">{f.hint}</span>}
            </label>
          );
        })}
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={async () => { await onSaveKeys(drafts); setDrafts({}); }} disabled={busy || !typed}
            className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-60">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plug className="w-4 h-4" />} Save keys
          </button>
          {anySaved && (
            <button onClick={onRemoveKeys} disabled={busy}
              className="px-3 py-2 rounded-lg border border-red-200 text-xs font-bold text-red-600 hover:bg-red-50 flex items-center gap-1 disabled:opacity-60">
              <Trash2 className="w-3.5 h-3.5" /> Remove saved keys
            </button>
          )}
        </div>
      </div>

      {msg && <p className={`text-xs font-semibold rounded-control px-3 py-2 border ${msg.ok ? "text-brand-700 bg-brand-50 border-brand-200" : "text-amber-800 bg-amber-50 border-amber-200"}`}>{msg.text}</p>}

      {showSwitches && (
        <div className="space-y-3">
          <div className="border border-line rounded-card p-4 space-y-1">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-extrabold text-ink-900">Pause LeadSquared sync</p>
                <p className="text-xs text-slate-500 mt-0.5">
                  Holds every automatic write to LeadSquared: timeline activities, new leads, profile updates and the
                  ownership check. Reading still works, so lead lookups carry on. Nothing is thrown away: conversations
                  wait and go through in order when you resume.
                </p>
              </div>
              {state.paused === null ? <Loader2 className="w-4 h-4 animate-spin text-slate-300" /> : (
                <button onClick={onTogglePause} disabled={busy} aria-pressed={state.paused}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold disabled:opacity-60 shrink-0 ${state.paused ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-500"}`}>
                  {state.paused ? "PAUSED" : "LIVE"}
                </button>
              )}
            </div>
            {state.paused === true && (
              <p className="text-[11px] text-amber-600">
                Paused: nothing is reaching LeadSquared, so it is falling behind.
                {state.buffered ? ` ${state.buffered} message(s) are waiting to go through.` : ""} Resuming sends everything
                that is waiting, so if it built up during a problem, clear what you don&apos;t want first.
              </p>
            )}
            {state.paused === false && (
              <p className="text-[11px] text-slate-500">Live: WhatsApp, Instagram and Messenger conversations post to the lead&apos;s timeline as they happen.</p>
            )}
          </div>

          <div className="border border-line rounded-card p-4 space-y-1">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-extrabold text-ink-900">Follow LeadSquared ownership</p>
                <p className="text-xs text-slate-500 mt-0.5">
                  When a lead changes owner in LeadSquared, move its chat onto that person&apos;s number here, so a
                  hand-off in LeadSquared lands in the right inbox without anybody redoing it. Matches the owner&apos;s
                  email to a team member, then to the number set against them in Settings → Team.
                </p>
              </div>
              {state.ownerOn === null ? <Loader2 className="w-4 h-4 animate-spin text-slate-300" /> : (
                <button onClick={onToggleOwner} disabled={busy} aria-pressed={state.ownerOn}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold disabled:opacity-60 shrink-0 ${state.ownerOn ? "bg-brand-100 text-brand-700" : "bg-slate-100 text-slate-500"}`}>
                  {state.ownerOn ? "ON" : "OFF"}
                </button>
              )}
            </div>
            {state.ownerOn === false && (
              <p className="text-[11px] text-slate-500">
                Off: chats only change hands when someone presses <b>Hand to</b> in Live Chat, or LeadSquared reports an
                owner change. Turning this on also checks recently active chats every 10 minutes.
              </p>
            )}
            {state.ownerOn === true && (
              <p className="text-[11px] text-amber-600">
                On: LeadSquared decides who owns a lead. A chat handed over by hand stays put until the owner in
                LeadSquared actually changes; a member with no number of their own moves nothing.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function LeadSquaredSetup({ fields, onChanged }: { fields: IntegrationField[]; onChanged: () => void }) {
  const ask = useConfirm();
  const [state, setState] = useState<LsqState | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  // How much is waiting for LeadSquared. The server serves its last health
  // sweep, so this costs no extra calls to LeadSquared or Meta.
  const loadBuffered = useCallback(() => {
    getJson<{ checks?: { key: string; detail?: unknown }[] }>("/api/admin/health")
      .then(d => {
        const c = (d.checks ?? []).find(x => x.key === "crmsync");
        const n = c ? Number((String(c.detail).match(/(\d+)/) ?? [])[1] ?? 0) : null;
        setState(s => (s ? { ...s, buffered: n } : s));
      })
      .catch(() => setState(s => (s ? { ...s, buffered: null } : s)));
  }, []);

  const load = useCallback(() => {
    Promise.all([getJson<SecretsReply>(SECRETS_URL), getJson<SettingsReply>("/api/admin/settings")])
      .then(([sec, set]) => {
        const paused = set.crmPaused?.enabled === true;
        setState({ keys: onlyLsq(sec.secrets), connected: sec.connections?.leadsquared === true, paused, ownerOn: set.crmOwnerSync?.enabled === true, buffered: null });
        setLoadError("");
        if (paused) loadBuffered();
      })
      .catch(e => setLoadError(apiErrorText(e)));
  }, [loadBuffered]);
  useEffect(load, [load]);

  const applySecrets = (d: SecretsReply) =>
    setState(s => (s ? { ...s, keys: onlyLsq(d.secrets), connected: d.connections?.leadsquared === true } : s));

  async function saveKeys(values: Record<string, string>) {
    setBusy(true); setMsg(null);
    try {
      let last: SecretsReply | null = null;
      for (const f of fields) {
        const v = (values[f.key] ?? "").trim();
        if (v) last = await putJson<SecretsReply>(SECRETS_URL, { key: f.key, value: v });
      }
      if (last) {
        applySecrets(last);
        setMsg(last.connections?.leadsquared
          ? { ok: true, text: "Saved. Conversations now sync to LeadSquared." }
          : { ok: true, text: "Saved. LeadSquared connects once all three keys are in." });
      }
      onChanged();
    } catch (e) { setMsg({ ok: false, text: apiErrorText(e) }); }
    setBusy(false);
  }

  async function removeKeys() {
    const saved = (state?.keys ?? []).filter(savedHere);
    if (!saved.length) return;
    const ok = await ask({
      title: "Remove your LeadSquared keys?", tone: "danger", confirmLabel: "Remove keys",
      message: "Deletes the keys saved here. Without them, conversations stop syncing to LeadSquared. To reconnect later you paste the keys again.",
      facts: [{ label: "Keys", value: saved.map(shortLabel).join(", ") }],
    });
    if (!ok) return;
    setBusy(true); setMsg(null);
    try {
      let last: SecretsReply | null = null;
      for (const k of saved) last = await delJson<SecretsReply>(`${SECRETS_URL}?key=${encodeURIComponent(k.key)}`);
      if (last) applySecrets(last);
      setMsg({ ok: true, text: "Removed." });
      onChanged();
    } catch (e) { setMsg({ ok: false, text: apiErrorText(e) }); }
    setBusy(false);
  }

  // Both switches save instantly and are logged by the server, like the AI
  // master switch. Nothing claims success unless the server said so; on a
  // failure the pill goes back to where it was.
  async function toggle(which: "paused" | "ownerOn") {
    if (!state || state[which] === null) return;
    const prev = state[which], next = !prev;
    setState(s => (s ? { ...s, [which]: next } : s));
    setBusy(true); setMsg(null);
    try {
      await postJson("/api/admin/settings", which === "paused" ? { crmPaused: { enabled: next } } : { crmOwnerSync: { enabled: next } });
      if (which === "paused" && next) loadBuffered();
    } catch (e) {
      setState(s => (s ? { ...s, [which]: prev } : s));
      setMsg({ ok: false, text: apiErrorText(e) });
    }
    setBusy(false);
  }

  if (loadError) return <p className="text-xs font-semibold rounded-control px-3 py-2 border text-amber-800 bg-amber-50 border-amber-200">{loadError}</p>;
  if (!state) return <Loader2 className="w-5 h-5 animate-spin text-slate-300" />;
  return (
    <LeadSquaredSetupView state={state} fields={fields} busy={busy} msg={msg}
      onSaveKeys={saveKeys} onRemoveKeys={removeKeys}
      onTogglePause={() => toggle("paused")} onToggleOwner={() => toggle("ownerOn")} />
  );
}
