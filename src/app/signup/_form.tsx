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
            <MessageSquare className="w-6 h-6 text-white" aria-hidden="true" />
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
            <p role="alert" className="rounded-control border border-red-300 bg-red-50 px-3 py-2.5 text-xs text-red-700">{error}</p>
          )}

          {step === "details" ? (
            // A real <form>. Without one, Enter in a text field did nothing at
            // all: both buttons were onClick handlers on a bare <div>, so the
            // only way to submit was to reach the button with a mouse or a Tab.
            // That is the single most common keyboard trap in a sign-up flow.
            <form onSubmit={e => { e.preventDefault(); if (!busy) sendCode(); }} className="space-y-5" noValidate>
              <Field id="businessName" label="Business name" value={businessName} onChange={setBusinessName}
                error={err("businessName")} autoFocus placeholder="Acme Advisory" autoComplete="organization" />
              <Field id="yourName" label="Your name" value={yourName} onChange={setYourName}
                error={err("yourName")} placeholder="Priya Sharma" autoComplete="name" />
              <Field id="email" label="Work email" value={email} onChange={setEmail} type="email"
                error={err("email")} placeholder="priya@acme.com" hint="This is how you will sign in." autoComplete="email" />
              <Field id="password" label="Password" value={password} onChange={setPassword} type="password"
                error={err("password")} hint="At least 10 characters." />
              <Field id="phone" label="WhatsApp number" value={phone} onChange={setPhone} type="tel"
                error={err("phone")} placeholder="919876543210" autoComplete="tel"
                hint="With country code. We send a code here to check it is yours." />

              {/* Notice at the point of collection, which is what India's DPDP
                  Act asks for — before the data is taken, not in a policy the
                  person is never shown. Creating the account is the clear
                  affirmative act; the links are real and open the actual
                  pages. No pre-ticked box, because a pre-ticked box is not
                  consent under the Act. */}
              <p className="text-xs text-ink-600 leading-relaxed">
                We use your name and work email to create and secure your account, and your
                WhatsApp number to send the verification code and reach you about the service.
                By continuing you agree to our{" "}
                <Link href="/legal/terms" className="text-brand-700 underline font-semibold">Terms</Link>
                {" "}and{" "}
                <Link href="/legal/privacy" className="text-brand-700 underline font-semibold">Privacy policy</Link>,
                {" "}and you confirm you may accept them for your business. You can withdraw consent and{" "}
                <Link href="/legal/data-deletion" className="text-brand-700 underline font-semibold">delete everything</Link>
                {" "}at any time.
              </p>

              <button type="submit" disabled={busy}
                className="w-full py-2.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white font-semibold text-sm disabled:opacity-60 flex items-center justify-center gap-2">
                {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                {busy ? "Sending the code…" : "Send the code to my WhatsApp"}
              </button>
            </form>
          ) : (
            <form onSubmit={e => { e.preventDefault(); if (!busy && code.trim().length >= 4) finish(); }} className="space-y-5" noValidate>
              <p className="text-sm text-ink-600">
                Enter the code sent to <span className="font-semibold text-ink-900">{phone}</span>.
                It lasts {expiry} minutes.
              </p>
              <Field id="code" label="Code" value={code} onChange={setCode} error={err("code")}
                autoFocus placeholder="123456" inputMode="numeric" mono autoComplete="one-time-code" />

              <button type="submit" disabled={busy || code.trim().length < 4}
                className="w-full py-2.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white font-semibold text-sm disabled:opacity-60 flex items-center justify-center gap-2">
                {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                {busy ? "Creating your workspace…" : "Create the workspace"}
              </button>

              <div className="flex items-center justify-between text-xs">
                <button type="button" onClick={() => { setStep("details"); setError(""); setCode(""); }}
                  className="flex items-center gap-1 text-ink-600 hover:text-ink-900">
                  <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" /> Change my details
                </button>
                <button type="button" onClick={sendCode} disabled={busy} className="text-brand-700 font-semibold disabled:opacity-60">
                  Send a new code
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Said before signing up, not after. A workspace with no number
            connected cannot send or receive, and finding that out on the other
            side of a form is how a trial ends on day one. */}
        <div className="flex gap-2.5 rounded-card border border-line bg-white p-4">
          <ShieldCheck className="w-4 h-4 text-ink-600 shrink-0 mt-0.5" aria-hidden="true" />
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

// A field that a screen reader and a keyboard can both use.
//
// Three things were missing, and each one fails a different person:
//
//   • aria-invalid — nothing marked the field as wrong, so a screen reader
//     read a rejected field exactly like an accepted one.
//   • aria-describedby — the error text sat next to the input in the DOM but
//     was not ASSOCIATED with it, so it was never read out when the field took
//     focus. Sighted users saw red; nobody else was told anything.
//   • role="alert" — the message appears after submission, and an element that
//     appears silently is an element that does not exist to a screen reader.
//
// The hint colour also changed. text-ink-400 is #a3a3a3, which is 2.5:1 on
// white — WCAG AA wants 4.5:1 for body text, so the hints ("With country
// code", "At least 10 characters") were the least readable text on a form
// where getting them wrong is what causes the errors above.
function Field({ id, label, value, onChange, error, hint, type = "text", autoFocus, placeholder, inputMode, mono, autoComplete }: {
  id: string;
  label: string; value: string; onChange: (v: string) => void;
  error?: string; hint?: string; type?: string; autoFocus?: boolean;
  placeholder?: string; inputMode?: "numeric"; mono?: boolean; autoComplete?: string;
}) {
  const errId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy = error ? errId : hint ? hintId : undefined;
  return (
    <div className="block">
      <label htmlFor={id} className="text-xs font-semibold text-ink-600">{label}</label>
      <input
        id={id} name={id}
        value={value} onChange={e => onChange(e.target.value)}
        type={type} autoFocus={autoFocus} placeholder={placeholder} inputMode={inputMode}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        autoComplete={autoComplete ?? (type === "password" ? "new-password" : "on")}
        className={`mt-1 w-full border rounded-control px-3 py-2.5 text-sm bg-white text-ink-900 placeholder:text-ink-500 ${
          error ? "border-red-400" : "border-line"
        } ${mono ? "font-mono tracking-widest" : ""}`}
      />
      {error
        ? <span id={errId} role="alert" className="text-xs text-red-700 mt-1 block">{error}</span>
        : hint ? <span id={hintId} className="text-xs text-ink-600 mt-1 block">{hint}</span> : null}
    </div>
  );
}
