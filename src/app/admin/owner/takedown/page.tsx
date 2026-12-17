"use client";

// Takedowns — removing specific content on a government or court order
// (lib/takedown.ts). India's IT Rules expect it within 3 hours of the order.
// Every step needs the order's reference and is kept in the owner audit trail.

import { useEffect, useState } from "react";
import { ConfirmProvider, useConfirm } from "@/components/confirm-dialog";
import { ErrorNote, PageHead, Panel, Spinner, when } from "../_ui";

type Tenant = { id: string; name: string; slug: string };
type Found = { id: string; at: string; from: "customer" | "business"; body: string; mediaUrl: string | null };

const inp = "w-full border border-line rounded-control px-3 py-2 text-sm bg-white text-ink-900 placeholder:text-ink-400";

function Board() {
  const ask = useConfirm();
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [order, setOrder] = useState("");
  const [fileUrl, setFileUrl] = useState("");
  const [tenantId, setTenantId] = useState("");
  const [phone, setPhone] = useState("");
  const [found, setFound] = useState<Found[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/owner/tenants").then(r => r.json()).then(d => setTenants((d.tenants ?? []) as Tenant[])).catch(() => {});
  }, []);

  async function call(body: Record<string, unknown>) {
    setBusy(true); setError(null); setDone(null);
    try {
      const r = await fetch("/api/owner/takedown", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order, ...body }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error || `HTTP ${r.status}`); return null; }
      return d;
    } finally { setBusy(false); }
  }

  async function removeFile() {
    const ok = await ask({
      title: "Take this file down everywhere?", tone: "danger", confirmLabel: "Take it down",
      message: "The file is deleted from storage and backups, and every message in any business that showed it loses the attachment. This cannot be undone.",
      facts: [{ label: "Order", value: order }, { label: "File", value: fileUrl }],
    });
    if (!ok) return;
    const d = await call({ fileUrl });
    if (d) { setDone(`Done: the file is gone, and ${d.messages} message${d.messages === 1 ? "" : "s"} no longer show it.`); setFileUrl(""); }
  }

  async function find() {
    const d = await call({ find: { tenantId, phone } });
    if (d) setFound(d.messages as Found[]);
  }

  async function removeMessage(m: Found) {
    const ok = await ask({
      title: "Remove this message?", tone: "danger", confirmLabel: "Remove",
      message: `Its text becomes "[Removed on a legal order]"${m.mediaUrl ? ", and its file is taken down everywhere" : ""}. This cannot be undone.`,
      facts: [{ label: "Order", value: order }, { label: "Sent", value: when(m.at) }, { label: "Text", value: m.body.slice(0, 160) || "(a file)" }],
    });
    if (!ok) return;
    const d = await call({ tenantId, messageId: m.id });
    if (d) {
      setDone("Done: the message was removed.");
      setFound(f => (f ?? []).map(x => (x.id === m.id ? { ...x, body: "[Removed on a legal order]", mediaUrl: null } : x)));
    }
  }

  const ready = order.trim().length >= 4;

  return (
    <div className="space-y-4 max-w-3xl">
      <PageHead title="Takedowns" subtitle="Remove specific content when a government authority or court orders it. India's IT Rules expect this within 3 hours of the order." />
      <Panel title="1. The order" sub="Required for every step. It is saved with what was removed, who removed it and when.">
        <input className={inp} value={order} onChange={e => setOrder(e.target.value)} maxLength={300} placeholder="Authority or court, order number, date" />
      </Panel>

      <Panel title="2a. A file, by its link" sub="Deleted from storage and backups. Every message in any business that showed it loses the attachment.">
        <div className="flex gap-2">
          <input className={inp} value={fileUrl} onChange={e => setFileUrl(e.target.value)} placeholder="https://media.mindbird.ai/…" />
          <button disabled={busy || !ready || !fileUrl.trim()} onClick={removeFile} className="shrink-0 px-4 py-2 rounded-control bg-red-600 text-white text-sm font-bold disabled:opacity-40">Take down</button>
        </div>
      </Panel>

      <Panel title="2b. A message, by business and number" sub="Lists the latest 200 messages with that number. Looking is recorded too.">
        <div className="grid sm:grid-cols-[1fr_1fr_auto] gap-2">
          <select className={inp} value={tenantId} onChange={e => { setTenantId(e.target.value); setFound(null); }}>
            <option value="">Choose the business</option>
            {tenants.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <input className={inp} value={phone} onChange={e => { setPhone(e.target.value); setFound(null); }} placeholder="Number with country code" inputMode="tel" />
          <button disabled={busy || !ready || !tenantId || !phone.trim()} onClick={find} className="px-4 py-2 rounded-control bg-ink-900 text-white text-sm font-bold disabled:opacity-40">Find</button>
        </div>
        {found && (
          found.length === 0 ? <p className="text-sm text-ink-600 mt-3">No messages with that number in this business.</p> : (
            <ul className="mt-3 divide-y divide-line border border-line rounded-control max-h-[28rem] overflow-y-auto">
              {found.map(m => (
                <li key={m.id} className="px-3 py-2 flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] text-ink-400">{when(m.at)} · {m.from === "customer" ? "from the customer" : "from the business"}{m.mediaUrl ? " · has a file" : ""}</p>
                    <p className="text-sm text-ink-900 break-words">{m.body || "(a file)"}</p>
                  </div>
                  {m.body !== "[Removed on a legal order]" && (
                    <button disabled={busy || !ready} onClick={() => removeMessage(m)} className="shrink-0 px-3 py-1 rounded-control border border-red-200 text-red-600 text-xs font-bold hover:bg-red-50 disabled:opacity-40">Remove</button>
                  )}
                </li>
              ))}
            </ul>
          )
        )}
      </Panel>

      {busy && <Spinner />}
      {error && <ErrorNote>{error}</ErrorNote>}
      {done && <p className="text-sm font-semibold text-brand-700">{done}</p>}
      <p className="text-xs text-ink-600">Not reached from here: messages already moved to the archive keep their text (their file is still deleted), and copies held by Meta or a business&apos;s own tools.</p>
    </div>
  );
}

export default function TakedownPage() {
  return <ConfirmProvider><Board /></ConfirmProvider>;
}
