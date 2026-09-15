// Business-profile tamper detection.
//
// On 14 Sep 2026 the attacker who had subscribed their own app to WABA
// 107044055497182 also rewrote the business profile on +91 95552 19007 — the
// photo and the description. That is not vandalism, it is the point: a hijacked
// number is only useful for phishing if it LOOKS like whoever the phish claims
// to be. Changing the profile is usually the first move, and it happens hours
// before the blast that gets the number restricted.
//
// Nothing in the portal noticed. The profile is only ever read when somebody
// opens the Channels → Profile screen, so a change could sit there for weeks.
//
// So: keep a fingerprint of what the profile is SUPPOSED to be, re-read it on
// the health sweep, and fail loudly on any difference we did not make. Legit
// edits go through /api/admin/channels/profile, which calls adoptProfile() on
// success — so the baseline moves when WE move it, and only then.
//
// THE PHOTO URL TRAP: Meta returns profile_picture_url as a signed CDN link
// whose query string (`oh`, `oe`, `_nc_sid`, …) is regenerated on every single
// read. Comparing the raw URL would report a change every hour forever, and an
// alert that always fires is an alert nobody reads. The PATH carries the media
// id and changes only when the photo actually changes, so the fingerprint uses
// the path alone.

import { getSetting, setSetting } from "./store";
import type { BusinessProfile } from "./whatsapp";

const BASELINE_KEY = "waba_profile_baseline";

// Fields worth guarding: everything a phisher would rewrite to impersonate
// someone. `address` is included — it shows in the profile card too.
const GUARDED = ["about", "description", "email", "address", "vertical", "websites", "photo"] as const;
export type GuardedField = (typeof GUARDED)[number];

export type ProfileFingerprint = Record<GuardedField, string>;

// Strip the rotating signature off a Meta CDN URL, keeping the part that
// identifies the image. A non-URL (or empty) value is passed through as-is so
// an unexpected shape can still be compared rather than silently ignored.
export function photoIdentity(url: string | undefined | null): string {
  if (!url) return "";
  try { const u = new URL(url); return `${u.host}${u.pathname}`; } catch { return url; }
}

export function fingerprint(p: BusinessProfile | null | undefined): ProfileFingerprint {
  return {
    about: p?.about?.trim() ?? "",
    description: p?.description?.trim() ?? "",
    email: p?.email?.trim() ?? "",
    address: p?.address?.trim() ?? "",
    vertical: p?.vertical?.trim() ?? "",
    // Order is not meaningful to Meta, so sort — otherwise a harmless reorder
    // reads as tampering.
    websites: [...(p?.websites ?? [])].map(w => w.trim()).filter(Boolean).sort().join(" | "),
    photo: photoIdentity(p?.profilePictureUrl),
  };
}

export interface FieldChange { field: GuardedField; was: string; now: string }

export function diff(base: ProfileFingerprint, live: ProfileFingerprint): FieldChange[] {
  return GUARDED
    .filter(f => (base[f] ?? "") !== (live[f] ?? ""))
    .map(f => ({ field: f, was: base[f] ?? "", now: live[f] ?? "" }));
}

type Store = Record<string, ProfileFingerprint>;

// Record the current profile as the expected one. Called after a successful
// edit from the portal, and on first sight of a number.
export async function adoptProfile(phoneId: string, profile: BusinessProfile | null | undefined): Promise<void> {
  if (!phoneId) return;
  const all = await getSetting<Store>(BASELINE_KEY, {});
  await setSetting(BASELINE_KEY, { ...all, [phoneId]: fingerprint(profile) });
}

export async function forgetProfile(phoneId: string): Promise<void> {
  const all = await getSetting<Store>(BASELINE_KEY, {});
  if (!(phoneId in all)) return;
  delete all[phoneId];
  await setSetting(BASELINE_KEY, all);
}

export interface ProfileVerdict {
  /** No baseline yet — this run adopted one. Not a finding. */
  adopted: boolean;
  changes: FieldChange[];
}

// Compare a live profile against its baseline. First sight adopts silently:
// alerting on a number we have never fingerprinted would fire once for every
// existing channel the moment this ships, and that noise is how real alerts get
// muted.
export async function verifyProfile(phoneId: string, profile: BusinessProfile | null | undefined): Promise<ProfileVerdict> {
  const all = await getSetting<Store>(BASELINE_KEY, {});
  const base = all[phoneId];
  if (!base) { await adoptProfile(phoneId, profile); return { adopted: true, changes: [] }; }
  return { adopted: false, changes: diff(base, fingerprint(profile)) };
}

const short = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n)}…` : s);

// One line per changed field, readable in a WhatsApp alert.
export function describe(changes: FieldChange[]): string {
  return changes.map(c => {
    if (c.field === "photo") return "profile photo replaced";
    if (!c.was) return `${c.field} set to "${short(c.now)}"`;
    if (!c.now) return `${c.field} cleared (was "${short(c.was)}")`;
    return `${c.field}: "${short(c.was)}" → "${short(c.now)}"`;
  }).join("; ");
}
