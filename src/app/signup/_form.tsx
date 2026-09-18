"use client";

// Create a business on Mindbird.
//
// Two steps, and the split is deliberate. Everything typed is validated before
// a WhatsApp message is sent, because sending a code and then reporting that
// the password is too short spends money to deliver a worse experience. The
// second screen asks for one thing only.
//
// What it does not promise matters as much as what it does. A new workspace has
// no WhatsApp number, so nothing can be sent or received until one is
// connected — and that is said up front rather than discovered after signing
// up. Overstating readiness here is how a trial gets abandoned on day one.

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, MessageSquare, ArrowLeft, ShieldCheck } from "lucide-react";

type Step = "details" | "code";

export function SignupForm() {
  const router = useRouter();
  const [step, setStep] = useState<Step>("details");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [field, setField] = useState<string>("");

  const [businessName, setBusinessName] = useState("");
  const [yourName, setYourName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [expiry, setExpiry] = useState(10);

  const payload = () => ({ businessName, yourName, email, password, phone, code });

  async function post(url: string) {
    setBusy(true); setError(""); setField("");
    try {
      const r = await fetch(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload()),
      });
      const d = await r.json();
      if (!r.ok) { setError(d.error || `HTTP ${r.status}`); setField(d.field ?? ""); return null; }
      return d;
    } catch {
      setError("Could not reach the server"); return null;
    } finally { setBusy(false); }
  }

  async function sendCode() {
    const d = await post("/api/signup/start");
    if (d) { setExpiry(d.expiresInMinutes ?? 10); setStep("code"); }
  }

  async function finish() {
    const d = await post("/api/signup");
    if (d) router.push("/admin");
  }

  const err = (f: string) => (field === f ? error : "");

  return (
    <main className="min-h-screen flex items-center justify-center px-4 py-10 bg-canvas">
      <div className="w-full max-w-md space-y-4">
        <div className="flex flex-col items-center text-center gap-3">
          <div className="w-12 h-12 rounded-control bg-gradient-to-br from-brand-600 to-brand-900 flex items-center justify-center">
            <MessageSquare className="w-6 h-6 text-white" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-ink-900">Start on Mindbird</h1>
            <p className="text-sm text-ink-600">
              {step === "details" ? "A 14-day trial. No card needed." : "We sent a code to your WhatsApp."}
            </p>
          </div>
        </div>

        <div className="bg-white rounded-card border border-line p-7 space-y-5">
          {/* An error with no field belongs to the whole form. */}
          {error && !field && (
            <p className="rounded-control border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700">{error}</p>
          )}

          {step === "details" ? (
            <>
              <Field label="Business name" value={businessName} onChange={setBusinessName}
                error={err("businessName")} autoFocus placeholder="Acme Advisory" />
              <Field label="Your name" value={yourName} onChange={setYourName}
                error={err("yourName")} placeholder="Priya Sharma" />
              <Field label="Work email" value={email} onChange={setEmail} type="email"
                error={err("email")} placeholder="priya@acme.com" hint="This is how you will sign in." />
              <Field label="Password" value={password} onChange={setPassword} type="password"
                error={err("password")} hint="At least 10 characters." />
              <Field label="WhatsApp number" value={phone} onChange={setPhone} type="tel"
                error={err("phone")} placeholder="919876543210"
                hint="With country code. We send a code here to check it is yours." />

              <button onClick={sendCode} disabled={busy}
                className="w-full py-2.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white font-semibold text-sm disabled:opacity-60 flex items-center justify-center gap-2">
                {busy && <Loader2 className="w-4 h-4 animate-spin" />} Send the code
              </button>
            </>
          ) : (
            <>
              <p className="text-sm text-ink-600">
                Enter the code sent to <span className="font-semibold text-ink-900">{phone}</span>.
                It lasts {expiry} minutes.
              </p>
              <Field label="Code" value={code} onChange={setCode} error={err("code")}
                autoFocus placeholder="123456" inputMode="numeric" mono />

              <button onClick={finish} disabled={busy || code.trim().length < 4}
                className="w-full py-2.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white font-semibold text-sm disabled:opacity-60 flex items-center justify-center gap-2">
                {busy && <Loader2 className="w-4 h-4 animate-spin" />} Create the workspace
              </button>

              <div className="flex items-center justify-between text-xs">
                <button onClick={() => { setStep("details"); setError(""); setCode(""); }}
                  className="flex items-center gap-1 text-ink-600 hover:text-ink-900">
                  <ArrowLeft className="w-3.5 h-3.5" /> Change details
                </button>
                <button onClick={sendCode} disabled={busy} className="text-brand-700 font-semibold disabled:opacity-60">
                  Send a new code
                </button>
              </div>
            </>
          )}
        </div>

        {/* Said before signing up, not after. A workspace with no number
            connected cannot send or receive, and finding that out on the other
            side of a form is how a trial ends on day one. */}
        <div className="flex gap-2.5 rounded-card border border-line bg-white p-4">
          <ShieldCheck className="w-4 h-4 text-ink-400 shrink-0 mt-0.5" />
          <p className="text-xs text-ink-600">
            Your workspace starts empty. To send or receive anything you will connect your own
            WhatsApp Business number through Meta — we will walk you through it, and it usually
            needs someone with access to your Meta Business account.
          </p>
        </div>

        <p className="text-center text-xs text-ink-600">
          Already have an account? <Link href="/login" className="text-brand-700 font-semibold">Sign in</Link>
        </p>
      </div>
    </main>
  );
}

function Field({ label, value, onChange, error, hint, type = "text", autoFocus, placeholder, inputMode, mono }: {
  label: string; value: string; onChange: (v: string) => void;
  error?: string; hint?: string; type?: string; autoFocus?: boolean;
  placeholder?: string; inputMode?: "numeric"; mono?: boolean;
}) {
  return (
    <label className="block">
      <span className="text-xs font-semibold text-ink-600">{label}</span>
      <input
        value={value} onChange={e => onChange(e.target.value)}
        type={type} autoFocus={autoFocus} placeholder={placeholder} inputMode={inputMode}
        autoComplete={type === "password" ? "new-password" : "on"}
        className={`mt-1 w-full border rounded-control px-3 py-2.5 text-sm bg-white text-ink-900 placeholder:text-ink-400 ${
          error ? "border-red-300" : "border-line"
        } ${mono ? "font-mono tracking-widest" : ""}`}
      />
      {error
        ? <span className="text-xs text-red-700 mt-1 block">{error}</span>
        : hint ? <span className="text-xs text-ink-400 mt-1 block">{hint}</span> : null}
    </label>
  );
}
