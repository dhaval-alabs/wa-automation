"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { startAuthentication, browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { Loader2, ShieldCheck, Copy, Check, KeyRound } from "lucide-react";
import { BrandMark } from "@/components/brand-mark";

type Stage = "password" | "verify" | "enrol" | "codes" | "forgot" | "reset" | "link";

export default function LoginPage() {
  const [signupOpen, setSignupOpen] = useState(false);
  useEffect(() => {
    // Fails closed: if this cannot be answered, no link is offered rather than
    // one that leads nowhere.
    fetch("/api/signup").then(r => r.json()).then(d => setSignupOpen(d.open === true)).catch(() => {});
  }, []);
  const router = useRouter();
  const [stage, setStage] = useState<Stage>("password");
  const [canPasskey, setCanPasskey] = useState(false);
  const [noPasskey, setNoPasskey] = useState(false);
  useEffect(() => { setCanPasskey(browserSupportsWebAuthn()); }, []);
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [ticket, setTicket] = useState("");
  const [qr, setQr] = useState("");
  const [secret, setSecret] = useState("");
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [forgotId, setForgotId] = useState("");
  const [newPassword, setNewPassword] = useState("");
  // The emailed reset link (/login?reset=…) for accounts with no WhatsApp
  // recovery number. Taken out of the address bar at once, so it does not sit
  // in browser history or get shared with a screenshot of the page.
  const [resetToken, setResetToken] = useState("");
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("reset");
    if (!t) return;
    setResetToken(t); setStage("link");
    window.history.replaceState(null, "", window.location.pathname);
  }, []);

  // What happened when they followed the confirmation link.
  //
  // /api/signup/verify carefully distinguishes three outcomes and redirects
  // here with each one — and this page showed none of them, so every click
  // landed on a plain sign-in form with no sign that anything had happened.
  // Somebody who confirms an address and is told nothing assumes it failed and
  // clicks again, which is how a dead 48-hour link gets discovered late.
  //
  // window.location rather than useSearchParams(), which would need a Suspense
  // boundary here for no gain.
  //
  // Nothing offers to re-send, because nothing can: there is no resend path
  // yet, so saying "we'll send another" would be an invention. The honest and
  // more useful thing is that the account still works either way — the phone
  // was proved over WhatsApp before it was created.
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("verified");
    if (!v) return;
    setNotice(
      v === "1"
        ? "Email confirmed. Sign in below."
        : v === "invalid"
        ? "That confirmation link is no longer valid — they expire after 48 hours. Your account still works; sign in as usual."
        : "We could not confirm that address just now. Your account still works; sign in as usual and try the link again later.",
    );
  }, []);

  const post = async (url: string, payload: unknown) => {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Something went wrong");
    return data;
  };

  const enter = () => { router.push("/admin"); router.refresh(); };

  async function submitPassword(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true); setError(null);
    try {
      const data = await post("/api/admin/login", { user, password });
      if (data.success) return enter();
      setTicket(data.ticket);
      if (data.twoFactor === "verify") { setStage("verify"); return; }
      const setup = await post("/api/admin/2fa/setup", { ticket: data.ticket });
      setQr(setup.qr); setSecret(setup.secret); setStage("enrol");
    } catch (err) { setError(err instanceof Error ? err.message : "Connection error"); }
    finally { setLoading(false); }
  }

  async function passkeyLogin() {
    setLoading(true); setError(null);
    try {
      const optionsJSON = await post("/api/admin/login/passkey/options", {});
      const response = await startAuthentication({ optionsJSON });
      await post("/api/admin/login/passkey/verify", { response });
      enter();
    } catch (err) {
      // A dismissed prompt and "this device has no passkey for us" arrive as the
      // same NotAllowedError — the browser will not say which, deliberately, so
      // a site cannot probe what you have. Treating it purely as "changed their
      // mind" made the button look dead to anyone who had not set one up yet,
      // which is everybody the first time. So say what to do instead.
      const name = err instanceof Error ? err.name : "";
      if (name === "NotAllowedError" || name === "AbortError") { setNoPasskey(true); return; }
      setError(err instanceof Error ? err.message : "Could not use a passkey");
    } finally { setLoading(false); }
  }

  async function requestReset(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true); setError(null);
    try {
      const d = await post("/api/admin/login/forgot", { identifier: forgotId });
      // Always the same answer, whether or not that account exists — so the
      // screen cannot be used to find out who has an account here either.
      setNotice(d.message); setStage("reset");
    } catch (err) { setError(err instanceof Error ? err.message : "Connection error"); }
    finally { setLoading(false); }
  }

  async function submitReset(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true); setError(null);
    try {
      const d = await post("/api/admin/login/forgot/verify", { identifier: forgotId, code, password: newPassword });
      setNotice(d.message); setStage("password");
      // Only prefill the sign-in field when they identified by email — the
      // username box does not take a phone number.
      setCode(""); setNewPassword(""); if (forgotId.includes("@")) setUser(forgotId); setPassword("");
    } catch (err) { setError(err instanceof Error ? err.message : "Connection error"); }
    finally { setLoading(false); }
  }

  async function submitLinkReset(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true); setError(null);
    try {
      const d = await post("/api/admin/login/forgot/link", { token: resetToken, password: newPassword });
      setNotice(d.message); setStage("password"); setNewPassword(""); setResetToken(""); setPassword("");
    } catch (err) { setError(err instanceof Error ? err.message : "Connection error"); }
    finally { setLoading(false); }
  }

  async function submitCode(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true); setError(null);
    try {
      if (stage === "verify") { await post("/api/admin/login/2fa", { ticket, code }); return enter(); }
      const data = await post("/api/admin/2fa/confirm", { ticket, code });
      setBackupCodes(data.backupCodes ?? []);
      setStage("codes");
    } catch (err) { setError(err instanceof Error ? err.message : "Connection error"); setCode(""); }
    finally { setLoading(false); }
  }

  async function copyCodes() {
    try { await navigator.clipboard.writeText(backupCodes.join("\n")); setCopied(true); } catch { /* clipboard blocked */ }
  }

  return (
    <main className="min-h-screen flex items-center justify-center px-4 bg-canvas">
      <div className="w-full max-w-sm bg-white rounded-card border border-line p-7 space-y-5">
        <div className="flex flex-col items-center text-center gap-3">
          {stage === "password" ? <BrandMark size={48} /> : (
            <div className="w-12 h-12 rounded-control bg-gradient-to-br from-brand-600 to-brand-900 flex items-center justify-center">
              <ShieldCheck className="w-6 h-6 text-white" />
            </div>
          )}
          <div>
            <h1 className="text-xl font-bold text-ink-900">Mindbird</h1>
            <p className="text-sm text-ink-600">
              {stage === "password" && "Sign in to your WhatsApp platform"}
              {stage === "verify" && "Enter the code from your authenticator app"}
              {stage === "enrol" && "Set up two-factor authentication"}
              {stage === "codes" && "Save your backup codes"}
              {stage === "forgot" && "Reset your password"}
              {stage === "reset" && "Enter the code from WhatsApp"}
              {stage === "link" && "Choose a new password"}
            </p>
          </div>
        </div>

        {notice && <p className="text-xs text-ink-900 bg-canvas rounded-control px-3 py-2">{notice}</p>}

        {stage === "password" && canPasskey && (
          <div className="space-y-4">
            <button onClick={passkeyLogin} disabled={loading}
              className="w-full py-2.5 rounded-control bg-ink-950 hover:bg-ink-900 text-white font-semibold flex items-center justify-center gap-2 disabled:opacity-60 transition-colors">
              <KeyRound className="w-4 h-4" /> Sign in with a passkey
            </button>
            {noPasskey && (
              <p className="text-xs text-ink-600 bg-canvas rounded-control px-3 py-2">
                No passkey on this device yet. Sign in with your password below, then add one from
                <span className="text-ink-900 font-semibold"> Settings → Sign-in security</span> — after that this button works.
              </p>
            )}
            <div className="flex items-center gap-3">
              <span className="h-px flex-1 bg-line" />
              <span className="text-[11px] uppercase font-bold text-ink-600">or</span>
              <span className="h-px flex-1 bg-line" />
            </div>
          </div>
        )}

        {stage === "password" && (
          <form onSubmit={submitPassword} className="space-y-5">
            <input className="w-full border border-line rounded-control px-3 py-2.5 text-sm bg-white text-ink-900 placeholder:text-ink-500" placeholder="Username" aria-label="Username" autoComplete="username" value={user} onChange={e => setUser(e.target.value)} autoFocus />
            <input type="password" className="w-full border border-line rounded-control px-3 py-2.5 text-sm bg-white text-ink-900 placeholder:text-ink-500" placeholder="Password" aria-label="Password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} />
            {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
            <button disabled={loading} className="w-full py-2.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white font-semibold flex items-center justify-center gap-2 disabled:opacity-60 transition-colors">
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Sign in
            </button>
            <button type="button" onClick={() => { setStage("forgot"); setError(null); setNotice(null); setForgotId(user); }}
              className="w-full text-xs text-ink-600 hover:text-ink-900">Forgot your password?</button>
            {/* Offered only when signup is actually open. Asked of the server
                rather than read from a NEXT_PUBLIC_ variable, so the link and
                the endpoint cannot disagree and send somebody to a form that
                will refuse them. */}
            {signupOpen && (
              <p className="text-center text-xs text-ink-600">
                New here? <a href="/signup" className="text-brand-700 font-semibold">Create a workspace</a>
              </p>
            )}
          </form>
        )}

        {stage === "forgot" && (
          <form onSubmit={requestReset} className="space-y-5">
            <p className="text-sm text-ink-600">We will send a one-time code to the WhatsApp number on your account. No number on your account? We email you a reset link instead.</p>
            <input className="w-full border border-line rounded-control px-3 py-2.5 text-sm bg-white text-ink-900 placeholder:text-ink-500"
              placeholder="Your email or WhatsApp number" aria-label="Your email or WhatsApp number" value={forgotId} onChange={e => setForgotId(e.target.value)} autoFocus />
            {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
            <button disabled={loading} className="w-full py-2.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white font-semibold flex items-center justify-center gap-2 disabled:opacity-60 transition-colors">
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Send me a code
            </button>
            <button type="button" onClick={() => { setStage("password"); setError(null); setNotice(null); }}
              className="w-full text-xs text-ink-600 hover:text-ink-900">Back to sign in</button>
          </form>
        )}

        {stage === "reset" && (
          <form onSubmit={submitReset} className="space-y-5">
            <input className="w-full border border-line rounded-control px-3 py-2.5 text-center text-lg tracking-[0.3em] bg-white text-ink-900 placeholder:text-ink-500 placeholder:tracking-normal placeholder:text-sm"
              placeholder="Code" aria-label="Code" value={code} onChange={e => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={8} autoFocus />
            <input type="password" className="w-full border border-line rounded-control px-3 py-2.5 text-sm bg-white text-ink-900 placeholder:text-ink-500"
              placeholder="New password (10+ characters)" aria-label="New password (10+ characters)" value={newPassword} onChange={e => setNewPassword(e.target.value)} />
            <p className="text-xs text-ink-600 -mt-2">You will still be asked for your authenticator code or passkey when you sign in.</p>
            <p className="text-xs text-ink-600 -mt-2">No WhatsApp code? If your account has no recovery number, open the reset link we emailed you instead.</p>
            {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
            <button disabled={loading} className="w-full py-2.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white font-semibold flex items-center justify-center gap-2 disabled:opacity-60 transition-colors">
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Change my password
            </button>
            <button type="button" onClick={() => { setStage("password"); setError(null); setNotice(null); }}
              className="w-full text-xs text-ink-600 hover:text-ink-900">Back to sign in</button>
          </form>
        )}

        {stage === "link" && (
          <form onSubmit={submitLinkReset} className="space-y-5">
            <input type="password" className="w-full border border-line rounded-control px-3 py-2.5 text-sm bg-white text-ink-900 placeholder:text-ink-500"
              placeholder="New password (10+ characters)" aria-label="New password (10+ characters)" value={newPassword} onChange={e => setNewPassword(e.target.value)} autoComplete="new-password" autoFocus />
            <p className="text-xs text-ink-600 -mt-2">You will still be asked for your authenticator code or passkey when you sign in.</p>
            {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
            <button disabled={loading} className="w-full py-2.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white font-semibold flex items-center justify-center gap-2 disabled:opacity-60 transition-colors">
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Change my password
            </button>
            <button type="button" onClick={() => { setStage("password"); setError(null); setNotice(null); setResetToken(""); }}
              className="w-full text-xs text-ink-600 hover:text-ink-900">Back to sign in</button>
          </form>
        )}

        {stage === "enrol" && (
          <div className="space-y-4">
            <p className="text-sm text-ink-600">
              Scan this with Google Authenticator, Authy or 1Password, then enter the 6-digit code it shows.
            </p>
            {qr && <img src={qr} alt="Two-factor setup QR code" className="mx-auto rounded-control border border-line" width={200} height={200} />}
            <details className="text-sm">
              <summary className="cursor-pointer text-ink-600">Can&apos;t scan it?</summary>
              <p className="mt-2 text-ink-600">Enter this key by hand:</p>
              <code className="mt-1 block break-all rounded-control bg-canvas border border-line px-3 py-2 text-xs text-ink-900">{secret}</code>
            </details>
          </div>
        )}

        {(stage === "verify" || stage === "enrol") && (
          <form onSubmit={submitCode} className="space-y-5">
            <input
              className="w-full border border-line rounded-control px-3 py-2.5 text-center text-lg tracking-[0.3em] bg-white text-ink-900 placeholder:text-ink-500 placeholder:tracking-normal placeholder:text-sm"
              placeholder="000000" aria-label="000000" value={code} onChange={e => setCode(e.target.value)}
              inputMode="numeric" autoComplete="one-time-code" maxLength={9} autoFocus
            />
            {stage === "verify" && <p className="text-xs text-ink-600 -mt-2">Lost your phone? Enter one of your backup codes instead.</p>}
            {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
            <button disabled={loading} className="w-full py-2.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white font-semibold flex items-center justify-center gap-2 disabled:opacity-60 transition-colors">
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null} {stage === "enrol" ? "Turn on 2FA" : "Verify"}
            </button>
          </form>
        )}

        {stage === "codes" && (
          <div className="space-y-4">
            <p className="text-sm text-ink-600">
              Each of these works <strong className="text-ink-900">once</strong>, if you ever lose your phone.
              This is the only time they are shown — store them somewhere safe now.
            </p>
            <div className="grid grid-cols-2 gap-2 rounded-control bg-canvas border border-line p-3">
              {backupCodes.map(c => <code key={c} className="text-sm text-ink-900 text-center tracking-wider">{c}</code>)}
            </div>
            <button onClick={copyCodes} className="w-full py-2 rounded-control border border-line text-sm text-ink-900 flex items-center justify-center gap-2 hover:bg-canvas transition-colors">
              {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />} {copied ? "Copied" : "Copy codes"}
            </button>
            <button onClick={enter} className="w-full py-2.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white font-semibold transition-colors">
              I&apos;ve saved them — continue
            </button>
          </div>
        )}

        {/* Reachable without signing in, on purpose: Meta's App Review checks
            the privacy policy URL, and somebody who wants their data deleted
            has no account to log into. */}
        <footer className="mt-8 flex justify-center gap-4 text-[11px] text-ink-600">
          <a href="/legal/privacy" className="hover:text-ink-900">Privacy</a>
          <a href="/legal/terms" className="hover:text-ink-900">Terms</a>
          <a href="/legal/data-deletion" className="hover:text-ink-900">Delete my data</a>
        </footer>
      </div>
    </main>
  );
}
