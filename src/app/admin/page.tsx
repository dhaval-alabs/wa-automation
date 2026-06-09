"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Send, Users, History, Zap, Ban, LogOut, UploadCloud, Check, Trash2, Plus } from "lucide-react";

type Tab = "broadcast" | "contacts" | "campaigns" | "automations" | "optouts";

const NAV: { key: Tab; label: string; icon: React.ReactNode }[] = [
  { key: "broadcast", label: "Broadcast", icon: <Send className="w-4 h-4" /> },
  { key: "contacts", label: "Contacts", icon: <Users className="w-4 h-4" /> },
  { key: "campaigns", label: "History", icon: <History className="w-4 h-4" /> },
  { key: "automations", label: "Automations", icon: <Zap className="w-4 h-4" /> },
  { key: "optouts", label: "Opt-outs", icon: <Ban className="w-4 h-4" /> },
];

export default function Admin() {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("broadcast");

  async function logout() {
    await fetch("/api/admin/logout", { method: "POST" });
    router.push("/login");
  }

  return (
    <div className="min-h-screen flex">
      <aside className="w-52 shrink-0 bg-brand-dark text-white flex flex-col h-screen sticky top-0">
        <div className="px-5 py-5 border-b border-white/10">
          <p className="text-[10px] font-bold text-white/40 uppercase tracking-widest">WhatsApp</p>
          <h1 className="text-lg font-extrabold">Broadcaster</h1>
        </div>
        <nav className="flex-1 py-3 px-2 space-y-0.5">
          {NAV.map(n => (
            <button key={n.key} onClick={() => setTab(n.key)} className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-semibold text-left ${tab === n.key ? "bg-white/15" : "text-white/55 hover:bg-white/10"}`}>
              {n.icon}{n.label}
            </button>
          ))}
        </nav>
        <button onClick={logout} className="m-2 flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-white/60 hover:bg-white/10"><LogOut className="w-4 h-4" /> Sign out</button>
      </aside>
      <main className="flex-1 p-8 overflow-x-hidden">
        {tab === "broadcast" && <BroadcastTab />}
        {tab === "contacts" && <ContactsTab />}
        {tab === "campaigns" && <CampaignsTab />}
        {tab === "automations" && <AutomationsTab />}
        {tab === "optouts" && <OptoutsTab />}
      </main>
    </div>
  );
}

const inp = "border border-slate-300 rounded-lg px-3 py-2 text-sm";

// ── Broadcast ────────────────────────────────────────────────────────────────
function BroadcastTab() {
  const [audMode, setAudMode] = useState<"all" | "tag" | "recipients">("all");
  const [tag, setTag] = useState("");
  const [recipientsText, setRecipientsText] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [languageCode, setLanguageCode] = useState("en_US");
  const [variables, setVariables] = useState("{name}");
  const [headerImageUrl, setHeaderImageUrl] = useState("");
  const [templates, setTemplates] = useState<{ name: string; status: string; language: string; category: string }[]>([]);
  const [count, setCount] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { fetch("/api/admin/templates").then(r => r.json()).then(d => setTemplates(d.templates ?? [])).catch(() => {}); }, []);
  useEffect(() => {
    if (audMode === "recipients") { setCount(null); return; }
    fetch(`/api/admin/broadcast?mode=${audMode}&tag=${encodeURIComponent(tag)}`).then(r => r.json()).then(d => setCount(d.count ?? null)).catch(() => setCount(null));
  }, [audMode, tag]);

  function parseRecipients() {
    return recipientsText.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(line => {
      const [phone, ...rest] = line.split(",");
      return { phone: phone.trim(), name: rest.join(",").trim() };
    }).filter(r => r.phone);
  }

  async function send() {
    setError(null); setResult(null);
    if (!templateName.trim()) { setError("Pick or enter the approved template name."); return; }
    setSending(true);
    try {
      const body: Record<string, unknown> = {
        mode: audMode === "recipients" ? "recipients" : "audience",
        templateName: templateName.trim(),
        languageCode: languageCode.trim() || "en_US",
        variables: variables.split(/\r?\n/).map(v => v.trim()).filter(Boolean),
        headerImageUrl: headerImageUrl.trim() || null,
      };
      if (audMode === "recipients") body.recipients = parseRecipients();
      else body.audience = { mode: audMode, tag: audMode === "tag" ? tag.trim() : undefined };
      const res = await fetch("/api/admin/broadcast", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await res.json();
      if (!res.ok || !d.success) setError(d.error || "Failed"); else setResult(d.message);
    } catch { setError("Connection error"); }
    finally { setSending(false); }
  }

  const recipientCount = audMode === "recipients" ? parseRecipients().length : count;

  return (
    <div className="max-w-2xl space-y-5">
      <h2 className="text-xl font-extrabold text-brand-dark">Broadcast</h2>

      <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
        <p className="text-xs font-bold text-slate-400 uppercase">Who</p>
        <div className="flex gap-2">
          {(["all", "tag", "recipients"] as const).map(m => (
            <button key={m} onClick={() => setAudMode(m)} className={`px-3 py-1.5 rounded-lg text-sm font-semibold border ${audMode === m ? "border-brand-dark bg-brand-dark text-white" : "border-slate-200 text-slate-600"}`}>
              {m === "all" ? "All contacts" : m === "tag" ? "By tag" : "Paste list"}
            </button>
          ))}
        </div>
        {audMode === "tag" && <input className={`${inp} w-full`} placeholder="tag (e.g. webinar-june)" value={tag} onChange={e => setTag(e.target.value)} />}
        {audMode === "recipients"
          ? <textarea className={`${inp} w-full font-mono`} rows={4} placeholder={"919876543210, Asha\n919812345678, Ravi"} value={recipientsText} onChange={e => setRecipientsText(e.target.value)} />
          : <p className="text-sm text-slate-600">{recipientCount === null ? "—" : <><b className="text-brand-dark">{recipientCount.toLocaleString()}</b> active contacts will receive this.</>}</p>}
      </section>

      <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
        <p className="text-xs font-bold text-slate-400 uppercase">Message (approved template)</p>
        <div className="grid grid-cols-[1fr_7rem] gap-2">
          <input className={inp} list="tpls" placeholder="template name" value={templateName} onChange={e => setTemplateName(e.target.value)} />
          <input className={inp} placeholder="en_US" value={languageCode} onChange={e => setLanguageCode(e.target.value)} />
        </div>
        <datalist id="tpls">{templates.filter(t => t.status === "APPROVED").map(t => <option key={`${t.name}-${t.language}`} value={t.name}>{t.category} · {t.language}</option>)}</datalist>
        <textarea className={`${inp} w-full font-mono`} rows={2} placeholder={"Variables, one per line\n{name}"} value={variables} onChange={e => setVariables(e.target.value)} />
        <div className="flex items-center gap-3">
          <input className={`${inp} flex-1`} placeholder="Header image URL (optional)" value={headerImageUrl} onChange={e => setHeaderImageUrl(e.target.value)} />
          <ImageUpload onUploaded={setHeaderImageUrl} />
        </div>
      </section>

      {error && <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-sm text-red-700">{error}</div>}
      {result && <div className="bg-brand-green/10 border border-brand-green/40 rounded-lg px-4 py-3 text-sm text-brand-dark font-semibold">{result}</div>}

      <button onClick={send} disabled={sending} className="w-full py-3 rounded-xl bg-brand-green text-brand-dark font-bold flex items-center justify-center gap-2 disabled:opacity-60">
        {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Send broadcast
      </button>
    </div>
  );
}

function ImageUpload({ onUploaded }: { onUploaded: (url: string) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <label className={`flex items-center gap-1.5 px-3 py-2 rounded-lg border border-dashed border-slate-300 text-sm cursor-pointer ${busy ? "opacity-60" : ""}`}>
      {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <UploadCloud className="w-4 h-4" />} Upload
      <input type="file" accept="image/*" className="hidden" onChange={async e => {
        const f = e.target.files?.[0]; if (!f) return; setBusy(true);
        try { const fd = new FormData(); fd.append("file", f); const r = await fetch("/api/upload", { method: "POST", body: fd }); const d = await r.json(); if (d.url) onUploaded(d.url); } finally { setBusy(false); e.currentTarget.value = ""; }
      }} />
    </label>
  );
}

// ── Contacts ─────────────────────────────────────────────────────────────────
function ContactsTab() {
  const [contacts, setContacts] = useState<{ id: string; phone: string; name: string; tags: string[]; status: string }[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [csv, setCsv] = useState("");
  const [importing, setImporting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch(`/api/admin/contacts?search=${encodeURIComponent(search)}`).then(r => r.json()).then(d => { setContacts(d.contacts ?? []); setTotal(d.total ?? 0); }).catch(() => {});
  }, [search]);
  useEffect(() => { load(); }, [load]);

  async function importCsv() {
    // CSV columns: phone,name,tags (tags separated by ;)
    const rows = csv.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(line => {
      const [phone, name, tags] = line.split(",");
      return { phone: (phone ?? "").trim(), name: (name ?? "").trim(), tags: (tags ?? "").split(";").map(t => t.trim()).filter(Boolean) };
    }).filter(r => r.phone);
    if (rows.length === 0) { setMsg("No valid rows (need phone in first column)."); return; }
    setImporting(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/contacts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contacts: rows }) });
      const d = await res.json();
      setMsg(res.ok ? `Imported ${d.inserted}, skipped ${d.skipped} (duplicates/invalid).` : (d.error || "Import failed"));
      setCsv(""); load();
    } finally { setImporting(false); }
  }

  return (
    <div className="max-w-3xl space-y-5">
      <h2 className="text-xl font-extrabold text-brand-dark">Contacts <span className="text-sm font-normal text-slate-400">({total.toLocaleString()})</span></h2>

      <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
        <p className="text-xs font-bold text-slate-400 uppercase">Import (CSV: phone, name, tags)</p>
        <textarea className={`${inp} w-full font-mono`} rows={4} placeholder={"919876543210, Asha, webinar-june;hot\n919812345678, Ravi, webinar-june"} value={csv} onChange={e => setCsv(e.target.value)} />
        <div className="flex items-center gap-3">
          <button onClick={importCsv} disabled={importing} className="px-4 py-2 rounded-lg bg-brand-dark text-white text-sm font-bold flex items-center gap-2 disabled:opacity-60">
            {importing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Import
          </button>
          {msg && <span className="text-xs text-slate-500">{msg}</span>}
        </div>
        <p className="text-[11px] text-slate-400">Tags use <code className="bg-slate-100 px-1 rounded">;</code> as separator. Duplicates (by phone) are skipped.</p>
      </section>

      <input className={`${inp} w-full`} placeholder="Search name or phone…" value={search} onChange={e => setSearch(e.target.value)} />
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="px-4 py-2 font-semibold">Phone</th><th className="px-4 py-2 font-semibold">Name</th><th className="px-4 py-2 font-semibold">Tags</th><th className="px-4 py-2 font-semibold">Status</th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {contacts.map(c => (
              <tr key={c.id}><td className="px-4 py-2 font-mono text-xs">{c.phone}</td><td className="px-4 py-2">{c.name}</td><td className="px-4 py-2 text-xs text-slate-500">{c.tags.join(", ")}</td><td className="px-4 py-2 text-xs">{c.status}</td></tr>
            ))}
            {contacts.length === 0 && <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-400 text-sm">No contacts yet — import a list above.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── Campaign history ──────────────────────────────────────────────────────────
function CampaignsTab() {
  const [campaigns, setCampaigns] = useState<{ id: string; templateName: string; status: string; totalRecipients: number; sentCount: number; failedCount: number; createdAt: string }[]>([]);
  useEffect(() => { fetch("/api/admin/campaigns").then(r => r.json()).then(d => setCampaigns(d.campaigns ?? [])).catch(() => {}); }, []);
  return (
    <div className="max-w-3xl space-y-4">
      <h2 className="text-xl font-extrabold text-brand-dark">Campaign history</h2>
      <div className="space-y-2">
        {campaigns.map(c => (
          <div key={c.id} className="bg-white rounded-xl border border-slate-200 p-4 flex items-center justify-between">
            <div><p className="font-mono text-sm font-semibold text-brand-dark">{c.templateName}</p><p className="text-[11px] text-slate-400">{new Date(c.createdAt).toLocaleString()}</p></div>
            <div className="text-right text-xs text-slate-600"><span className="px-2 py-0.5 rounded-full bg-slate-100 font-semibold">{c.status}</span><p className="mt-1">{c.sentCount}/{c.totalRecipients} sent{c.failedCount ? ` · ${c.failedCount} failed` : ""}</p></div>
          </div>
        ))}
        {campaigns.length === 0 && <p className="text-center text-slate-400 text-sm py-8">No campaigns yet.</p>}
      </div>
    </div>
  );
}

// ── Automations ────────────────────────────────────────────────────────────────
function AutomationsTab() {
  const [list, setList] = useState<{ id: string; name: string | null; templateName: string; autoSendTrigger: string; triggerKey: string | null; delayValue: number; delayUnit: string }[]>([]);
  const [trigger, setTrigger] = useState("api_event");
  const [triggerKey, setTriggerKey] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [delayValue, setDelayValue] = useState(0);
  const [delayUnit, setDelayUnit] = useState("minutes");
  const [variables, setVariables] = useState("{name}");
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => { fetch("/api/admin/automations").then(r => r.json()).then(d => setList(d.automations ?? [])).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);

  async function add() {
    if (!templateName.trim()) return;
    setSaving(true);
    try {
      await fetch("/api/admin/automations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trigger, triggerKey: triggerKey.trim() || null, templateName: templateName.trim(), variables: variables.split(/\r?\n/).map(v => v.trim()).filter(Boolean), delayValue, delayUnit }) });
      setTemplateName(""); setTriggerKey(""); load();
    } finally { setSaving(false); }
  }
  async function disable(id: string) { await fetch("/api/admin/automations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, enabled: false }) }); load(); }

  return (
    <div className="max-w-2xl space-y-5">
      <div>
        <h2 className="text-xl font-extrabold text-brand-dark">Automations</h2>
        <p className="text-sm text-slate-500">Event-triggered sends. Fire them via the API: <code className="bg-slate-100 px-1 rounded">POST /api/events</code> (api_event) or <code className="bg-slate-100 px-1 rounded">POST /api/contacts</code> (contact_added).</p>
      </div>

      <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
        <p className="text-xs font-bold text-slate-400 uppercase">New automation</p>
        <div className="grid grid-cols-2 gap-2">
          <select className={inp} value={trigger} onChange={e => setTrigger(e.target.value)}>
            <option value="contact_added">When a contact is added</option>
            <option value="api_event">On API event (named)</option>
          </select>
          <input className={inp} placeholder="event name (for api_event)" value={triggerKey} onChange={e => setTriggerKey(e.target.value)} disabled={trigger !== "api_event"} />
        </div>
        <input className={`${inp} w-full`} placeholder="approved template name" value={templateName} onChange={e => setTemplateName(e.target.value)} />
        <textarea className={`${inp} w-full font-mono`} rows={2} placeholder="{name}" value={variables} onChange={e => setVariables(e.target.value)} />
        <div className="flex items-center gap-2 text-sm">
          <span className="text-xs font-semibold text-slate-500">Delay</span>
          <input type="number" min={0} className={`${inp} w-20`} value={delayValue} onChange={e => setDelayValue(parseInt(e.target.value || "0", 10))} />
          <select className={inp} value={delayUnit} onChange={e => setDelayUnit(e.target.value)}><option value="minutes">min</option><option value="hours">hours</option><option value="days">days</option></select>
          <button onClick={add} disabled={saving} className="ml-auto px-4 py-2 rounded-lg bg-brand-dark text-white text-sm font-bold flex items-center gap-2 disabled:opacity-60">{saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} Save</button>
        </div>
      </section>

      <div className="space-y-2">
        {list.map(a => (
          <div key={a.id} className="bg-white rounded-xl border border-slate-200 p-4 flex items-center justify-between">
            <div><p className="text-sm font-semibold text-brand-dark">{a.autoSendTrigger}{a.triggerKey ? ` · ${a.triggerKey}` : ""}</p><p className="text-[11px] text-slate-400 font-mono">{a.templateName} · after {a.delayValue} {a.delayUnit}</p></div>
            <button onClick={() => disable(a.id)} className="p-2 text-red-400 hover:text-red-600 hover:bg-red-50 rounded-lg"><Trash2 className="w-4 h-4" /></button>
          </div>
        ))}
        {list.length === 0 && <p className="text-center text-slate-400 text-sm py-6">No automations yet.</p>}
      </div>
    </div>
  );
}

// ── Opt-outs ────────────────────────────────────────────────────────────────────
function OptoutsTab() {
  const [list, setList] = useState<{ phone: string; reason: string | null }[]>([]);
  const [phone, setPhone] = useState("");
  const load = useCallback(() => { fetch("/api/admin/optouts").then(r => r.json()).then(d => setList(d.optouts ?? [])).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);
  async function add() { if (!phone.trim()) return; await fetch("/api/admin/optouts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: phone.trim() }) }); setPhone(""); load(); }
  async function remove(p: string) { await fetch("/api/admin/optouts", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: p }) }); load(); }
  return (
    <div className="max-w-xl space-y-4">
      <h2 className="text-xl font-extrabold text-brand-dark">Opt-outs</h2>
      <div className="flex gap-2"><input className={`${inp} flex-1`} placeholder="phone to suppress" value={phone} onChange={e => setPhone(e.target.value)} /><button onClick={add} className="px-4 py-2 rounded-lg bg-brand-dark text-white text-sm font-bold">Add</button></div>
      <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
        {list.map(o => <div key={o.phone} className="flex items-center justify-between px-4 py-2.5 text-sm"><span className="font-mono">{o.phone}</span><button onClick={() => remove(o.phone)} className="text-xs text-red-500 hover:underline">Remove</button></div>)}
        {list.length === 0 && <p className="text-center text-slate-400 text-sm py-6">No opt-outs.</p>}
      </div>
    </div>
  );
}
