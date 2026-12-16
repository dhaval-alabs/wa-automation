// Your profile: the name, job title and photo each person sets for themselves
// (16 Dec 2026). Pure and client-safe: the profile drawer checks a photo with
// the same limits the route enforces.

export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
export const PHOTO_TYPES: readonly string[] = ["image/jpeg", "image/png", "image/webp"];
export const NAME_MAX = 60;

// Stored files live at t/<business id>/<sha256>/<name> (mediastore.ts contentPath).
const STORED = /\/t\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9a-f]{64})\/[^/]+$/i;

/**
 * The fingerprint of one of THIS business's stored files, read from its link,
 * or null for anything else: another business's file, a link from elsewhere, a
 * non-https link. The caller still looks the fingerprint up in the storage
 * record; this only decides which record to ask for.
 */
export function ownMediaSha(url: unknown, tenantId: string): string | null {
  if (typeof url !== "string" || !tenantId) return null;
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "https:") return null;
  let path: string;
  try { path = decodeURIComponent(u.pathname); } catch { return null; }
  const m = STORED.exec(path);
  if (!m || m[1].toLowerCase() !== tenantId.toLowerCase()) return null;
  return m[2].toLowerCase();
}

const CONTROL = /[\u0000-\u001f\u007f]/g;

type Cleaned = { ok: true; name?: string; title?: string } | { ok: false; error: string };

/** A name and job title ready to save, or the plain reason they can't be. Only what was sent is returned. */
export function cleanProfile(input: { name?: unknown; title?: unknown }): Cleaned {
  const out: { ok: true; name?: string; title?: string } = { ok: true };
  if (input.name !== undefined) {
    if (typeof input.name !== "string") return { ok: false, error: "Enter your name." };
    const name = input.name.replace(CONTROL, "").trim();
    if (!name) return { ok: false, error: "Enter your name." };
    if (name.length > NAME_MAX) return { ok: false, error: `Keep your name to ${NAME_MAX} characters.` };
    out.name = name;
  }
  if (input.title !== undefined) {
    if (typeof input.title !== "string") return { ok: false, error: "Enter your job title as text." };
    const title = input.title.replace(CONTROL, "").trim();
    if (title.length > NAME_MAX) return { ok: false, error: `Keep your job title to ${NAME_MAX} characters.` };
    out.title = title;
  }
  return out;
}
