"use client";

// Your account in the top bar, and your profile (16 Dec 2026).
//
// The top bar carried a green "New broadcast" that people took for the button
// that sends, and a "Take a tour" that didn't need to be there. It now has the
// alerts bell and your photo: click it for Your profile, Sign-in security and
// Log out. Your profile is a side panel where you set your photo, name and job
// title (api/admin/profile, which checks every photo and only edits your own row).
// A picked photo opens the photo editor first (photo-cropper.tsx): zoom, move
// and turn it, and only the edited square is uploaded.
//
// UserAvatar is the one way a person's face is drawn: here, in Settings > Team
// and in Live Chat. The first letter of their name until they add a photo, and
// again if the photo can't be loaded.

import { useEffect, useRef, useState } from "react";
import { ChevronDown, LogOut, ShieldCheck, UserRound, Camera, Loader2, Trash2 } from "lucide-react";
import { usePresence } from "@/lib/use-presence";
import { uploadFile } from "@/lib/clientupload";
import { postJson, apiErrorText } from "@/lib/apicall";
import { PHOTO_TYPES, NAME_MAX } from "@/lib/profile";
import { photoProblem } from "@/lib/photocrop";
import { PhotoCropper } from "@/components/photo-cropper";

export type MyProfile = { email: string; name: string; title: string; avatarUrl: string | null; editable: boolean; note?: string };

const firstName = (s: string) => s.trim().split(/\s+/)[0] ?? "";

export function UserAvatar({ url, name, size = 28, className = "" }: { url?: string | null; name: string; size?: number; className?: string }) {
  // Remember which link failed, so a new photo is tried again.
  const [broken, setBroken] = useState<string | null>(null);
  const box = { width: size, height: size };
  if (url && broken !== url) {
    // eslint-disable-next-line @next/next/no-img-element -- a user's photo from our own storage, any size
    return <img src={url} alt="" style={box} onError={() => setBroken(url)} className={`rounded-full object-cover shrink-0 bg-canvas ${className}`} />;
  }
  return (
    <span aria-hidden="true" style={{ ...box, fontSize: Math.max(8, Math.round(size * 0.42)) }}
      className={`rounded-full bg-brand-50 text-brand-700 font-bold inline-flex items-center justify-center shrink-0 leading-none ${className}`}>
      {(name.trim().slice(0, 1) || "?").toUpperCase()}
    </span>
  );
}

type MenuProps = { profile: MyProfile | null; roleLabel: string; onProfile: () => void; onSecurity: () => void; onLogout: () => void };

const ITEM = "w-full flex items-center gap-2.5 px-2.5 h-9 rounded-lg text-[13px] font-medium text-ink-700 hover:bg-canvas hover:text-ink-900 transition-colors text-left";

/** The open menu: who you are, then the three things you can do. */
export function ProfileMenuPanel({ profile, roleLabel, onProfile, onSecurity, onLogout }: MenuProps) {
  const name = profile?.name || profile?.email || "";
  return (
    <>
      <div className="flex items-center gap-3 px-2.5 py-2.5 mb-1 border-b border-line">
        <UserAvatar url={profile?.avatarUrl} name={name} size={40} />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-ink-900 truncate">{name}</p>
          <p className="text-[11px] text-ink-400 truncate">{roleLabel}</p>
        </div>
      </div>
      <button role="menuitem" onClick={onProfile} className={ITEM}><UserRound className="w-4 h-4" aria-hidden="true" />Your profile</button>
      <button role="menuitem" onClick={onSecurity} className={ITEM}><ShieldCheck className="w-4 h-4" aria-hidden="true" />Sign-in security</button>
      <button role="menuitem" onClick={onLogout} className={`${ITEM} hover:!bg-red-50 hover:!text-red-600`}><LogOut className="w-4 h-4" aria-hidden="true" />Log out</button>
    </>
  );
}

export function ProfileMenu(props: MenuProps) {
  const [open, setOpen] = useState(false);
  const { mounted, shown } = usePresence(open, 140);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const onDown = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("pointerdown", onDown); };
  }, [open]);
  const name = props.profile?.name || props.profile?.email || "";
  const pick = (f: () => void) => () => { setOpen(false); f(); };
  return (
    <div ref={wrap} className="relative">
      <button onClick={() => setOpen(o => !o)} aria-expanded={open} aria-haspopup="menu" aria-label={`Your account: ${name}`}
        className="inline-flex items-center gap-2 h-9 pl-1 pr-2 rounded-full border border-line hover:bg-canvas transition-colors">
        <UserAvatar url={props.profile?.avatarUrl} name={name} size={28} />
        <span className="hidden sm:block text-[13px] font-semibold text-ink-900 max-w-[120px] truncate">{firstName(name)}</span>
        <ChevronDown className="w-3.5 h-3.5 text-ink-400" aria-hidden="true" />
      </button>
      {mounted && (
        <div role="menu" aria-label="Your account" {...(shown ? { "data-shown": "" } : {})}
          className="ov-pop absolute right-0 top-full mt-2 w-64 max-w-[calc(100vw-2rem)] bg-white rounded-card border border-line shadow-float z-30 p-1.5">
          <ProfileMenuPanel {...props} onProfile={pick(props.onProfile)} onSecurity={pick(props.onSecurity)} onLogout={pick(props.onLogout)} />
        </div>
      )}
    </div>
  );
}

const FIELD = "w-full border border-line rounded-control px-3 py-2 text-sm focus:outline-none focus:border-brand-500 disabled:bg-canvas disabled:text-ink-400";

/** Inside the "Your profile" side panel. */
export function ProfileForm({ profile, onSaved }: { profile: MyProfile; onSaved: (p: MyProfile) => void }) {
  const [name, setName] = useState(profile.name);
  const [title, setTitle] = useState(profile.title);
  const [busy, setBusy] = useState<null | "photo" | "save">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [cropFile, setCropFile] = useState<File | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const locked = !profile.editable || busy !== null;

  async function send(body: Record<string, unknown>): Promise<{ avatarUrl?: string | null } | null> {
    try { return await postJson<{ avatarUrl?: string | null }>("/api/admin/profile", body, { method: "PATCH" }); }
    catch (e) { setMsg({ ok: false, text: apiErrorText(e) }); return null; }
  }

  // Picking only opens the editor; nothing is uploaded until "Use this photo".
  function pickPhoto(f: File | undefined) {
    if (!f) return;
    const problem = photoProblem(f);
    if (problem) { setMsg({ ok: false, text: problem }); return; }
    setMsg(null);
    setCropFile(f);
  }

  async function savePhoto(edited: File) {
    setMsg(null); setBusy("photo");
    const up = await uploadFile(edited, "asset");
    if (!up.url) { setMsg({ ok: false, text: up.error ?? "Upload failed. Try again." }); setBusy(null); return; }
    const r = await send({ avatarUrl: up.url });
    if (r) { onSaved({ ...profile, avatarUrl: r.avatarUrl ?? up.url }); setCropFile(null); setMsg({ ok: true, text: "Photo saved." }); }
    setBusy(null);
  }

  async function removePhoto() {
    setMsg(null); setBusy("photo");
    if (await send({ avatarUrl: null })) { onSaved({ ...profile, avatarUrl: null }); setMsg({ ok: true, text: "Photo removed." }); }
    setBusy(null);
  }

  async function save() {
    setMsg(null); setBusy("save");
    if (await send({ name, title })) { onSaved({ ...profile, name: name.trim(), title: title.trim() }); setMsg({ ok: true, text: "Saved." }); }
    setBusy(null);
  }

  if (cropFile) {
    return <PhotoCropper file={cropFile} busy={busy === "photo"} note={msg}
      onCancel={() => { setCropFile(null); setMsg(null); }} onDone={savePhoto} />;
  }

  return (
    <div className="space-y-5">
      {profile.note && <p className="text-xs text-ink-700 bg-canvas border border-line rounded-control px-3 py-2">{profile.note}</p>}
      <div className="flex items-center gap-4">
        <UserAvatar url={profile.avatarUrl} name={name || profile.email} size={72} />
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => file.current?.click()} disabled={locked}
              className="inline-flex items-center gap-1.5 px-3 h-8 rounded-control border border-line text-xs font-bold text-ink-700 hover:bg-canvas disabled:opacity-60">
              {busy === "photo" ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Camera className="w-3.5 h-3.5" aria-hidden="true" />}
              {profile.avatarUrl ? "Change photo" : "Upload photo"}
            </button>
            {profile.avatarUrl && (
              <button type="button" onClick={removePhoto} disabled={locked}
                className="inline-flex items-center gap-1.5 px-3 h-8 rounded-control text-xs font-bold text-ink-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-60">
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" /> Remove
              </button>
            )}
          </div>
          <p className="text-[11px] text-ink-400">JPG, PNG or WebP, up to 20 MB. After choosing it you can zoom, move and turn it. Your team sees it next to your name.</p>
          <input ref={file} type="file" accept={PHOTO_TYPES.join(",")} className="hidden" disabled={locked}
            onChange={e => { void pickPhoto(e.target.files?.[0]); e.target.value = ""; }} />
        </div>
      </div>

      <label className="block space-y-1">
        <span className="text-xs font-semibold text-ink-700">Name</span>
        <input className={FIELD} value={name} maxLength={NAME_MAX} disabled={locked} onChange={e => setName(e.target.value)} />
      </label>
      <label className="block space-y-1">
        <span className="text-xs font-semibold text-ink-700">Job title</span>
        <input className={FIELD} value={title} maxLength={NAME_MAX} disabled={locked} placeholder="For example: Sales lead" onChange={e => setTitle(e.target.value)} />
      </label>
      <div className="space-y-1">
        <p className="text-xs font-semibold text-ink-700">Email</p>
        <p className="text-sm text-ink-600">{profile.email}</p>
        <p className="text-[11px] text-ink-400">This is how you sign in, so it can&apos;t be changed here.</p>
      </div>

      {msg && <p role="status" className={`text-xs rounded-control px-3 py-2 ${msg.ok ? "text-brand-700 bg-brand-50" : "text-red-700 bg-red-50"}`}>{msg.text}</p>}
      <button type="button" onClick={save} disabled={locked || !name.trim()}
        className="px-4 py-2 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-[13px] font-semibold inline-flex items-center gap-2 disabled:opacity-60">
        {busy === "save" && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />} Save
      </button>
    </div>
  );
}
