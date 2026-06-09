"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";

export default function LoginPage() {
  const router = useRouter();
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true); setError(null);
    try {
      const res = await fetch("/api/admin/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ user, password }) });
      if (!res.ok) { const d = await res.json().catch(() => ({})); setError(d.error || "Login failed"); return; }
      router.push("/admin");
      router.refresh();
    } catch { setError("Connection error"); }
    finally { setLoading(false); }
  }

  return (
    <main className="min-h-screen flex items-center justify-center px-4">
      <form onSubmit={submit} className="w-full max-w-sm bg-white rounded-2xl shadow-sm border border-slate-200 p-7 space-y-4">
        <div>
          <h1 className="text-xl font-extrabold text-brand-dark">WhatsApp Broadcaster</h1>
          <p className="text-sm text-slate-500">Admin sign in</p>
        </div>
        <input className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm" placeholder="Username" value={user} onChange={e => setUser(e.target.value)} autoFocus />
        <input type="password" className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm" placeholder="Password" value={password} onChange={e => setPassword(e.target.value)} />
        {error && <p className="text-sm text-red-600">{error}</p>}
        <button disabled={loading} className="w-full py-2.5 rounded-lg bg-brand-dark text-white font-bold flex items-center justify-center gap-2 disabled:opacity-60">
          {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Sign in
        </button>
      </form>
    </main>
  );
}
