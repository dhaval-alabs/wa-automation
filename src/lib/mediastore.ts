// Where every chat file is stored: once per business, named by its content.
//
// ── Why ─────────────────────────────────────────────────────────────────────
// On 18 Nov 2026 the bucket held 4,424 files (7.8 GB) and only 450 MB of it was
// unique. A brochure sent from the WhatsApp Business app comes back to us as a
// coexistence echo; we download it from Meta and, until now, saved it under a
// new random name on every send. One 3 MB PDF was stored 755 times. Meta gives
// each send a new media id, so the id cannot tell us it is the same file. The
// bytes can.
//
// ── How ─────────────────────────────────────────────────────────────────────
// A file is stored at  t/<business>/<sha256>/<readable-name>.  Before storing,
// the ledger (wa_media_files, 0123) is asked whether this business already has
// these bytes; if so the earlier copy is reused and nothing is written. Without
// the ledger (migration not yet run, or a read error) the path alone still
// de-duplicates: the same bytes and name land on the same object, and storage
// answers "already exists".
//
// ── Rules ───────────────────────────────────────────────────────────────────
// - Two businesses never share a stored file, even for identical bytes: the
//   business is part of the path and of the ledger key.
// - The business is never taken from a request body. It is the channel the
//   message arrived on (webhooks pass it) or the signed-in caller (scoped()).
//   If neither is known the file goes under t/unassigned/ and no ledger row is
//   written for anybody: unknown ownership is not guessed as the company's.
// - A content-named file never changes, so it is served with a one-year cache.
//
// Server only: imports the tenant context (node:async_hooks). supabase.ts is
// reached from client bundles and must not import this.

import { createHash } from "node:crypto";
import { serviceDb } from "./supabase";
import { callerTenantId } from "./tenantstore";
import { uploadProblem, storageBaseName, storedContentType, inertContentType } from "./uploadguard";

export const MEDIA_BUCKET = "wa-uploads";
export const UNASSIGNED = "unassigned";
/** Seconds. Content-named objects are immutable, so a year is safe. */
export const IMMUTABLE_CACHE_SECONDS = 365 * 24 * 3600;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Throws from uploadPublic when the file is not one we store. The bucket is
// public, so uploadguard is the only place that decides what becomes world-readable.
export class UploadRefused extends Error {}

/** SHA-256 of the bytes, lowercase hex. */
export function fingerprint(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** A business id we can put in a path, or null when it is missing or not a UUID. */
export function ownerOf(tenantId: string | null | undefined): string | null {
  return tenantId && UUID_RE.test(tenantId) ? tenantId.toLowerCase() : null;
}

/** Where these bytes live for this business. */
export function contentPath(tenantId: string | null, sha: string, name: string): string {
  return `t/${tenantId ?? UNASSIGNED}/${sha}/${name}`;
}

// Picks a sensible file extension for stored media. Cosmetic for display (the
// browser goes by Content-Type) but it is the end of the name a customer sees.
const AUDIO_EXT: Record<string, string> = {
  ogg: "ogg", opus: "ogg", mpeg: "mp3", mp3: "mp3", mp4: "m4a", "x-m4a": "m4a",
  m4a: "m4a", aac: "aac", amr: "amr", wav: "wav", "x-wav": "wav", webm: "webm",
};

export function mediaExt(type: string, sub: string): string {
  if (type === "audio" && AUDIO_EXT[sub]) return AUDIO_EXT[sub];
  const SPECIAL: Record<string, string> = {
    jpeg: "jpg", "svg+xml": "svg", quicktime: "mov", "3gpp": "3gp", "x-msvideo": "avi",
    "x-matroska": "mkv", opus: "ogg", "x-m4a": "m4a", msword: "doc", plain: "txt", "octet-stream": "bin",
    "vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx", "vnd.ms-excel": "xls",
    mpeg: type === "audio" ? "mp3" : "mpeg",
    mp4: type === "audio" ? "m4a" : "mp4",
  };
  return SPECIAL[sub] || sub.split("+")[0] || "bin";
}

function cleanMime(mimeType: string): { mime: string; type: string; sub: string } {
  const mime = (mimeType || "").split(";")[0].trim().toLowerCase() || "application/octet-stream";
  const [type, sub = "bin"] = mime.split("/");
  return { mime, type, sub };
}

/**
 * The readable name for a file that came from Meta (inbound, or a phone-app echo).
 * Uses the sender's filename when Meta gave one (documents do), else the kind.
 */
export function inboundName(mimeType: string, filename?: string | null): string {
  const { type, sub } = cleanMime(mimeType);
  const ext = mediaExt(type, sub);
  const base = (filename || "")
    .replace(/\\/g, "/").split("/").pop()!
    .replace(/\.[^.]*$/, "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^[._]+/, "")
    .slice(0, 80);
  const kind = type === "image" ? "image" : type === "video" ? "video" : type === "audio" ? "voice" : "file";
  return `${base || kind}.${ext}`;
}

// ── Backend and ledger (injectable, so the de-duplication logic is testable) ─

export type BackendName = "supabase" | "r2";

export interface MediaBackend {
  name: BackendName;
  /** "stored" when written now, "exists" when the object was already there. Throws on any other failure. */
  put(path: string, data: Uint8Array, contentType: string): Promise<"stored" | "exists">;
  publicUrl(path: string): string;
}

export interface LedgerHit { path: string; backend: BackendName }

export interface MediaLedger {
  /** The stored copy for these bytes in this business; null if none; "unavailable" if the ledger cannot answer. */
  find(tenantId: string, sha: string): Promise<LedgerHit | null | "unavailable">;
  /** Record a store (or bump the existing row). Returns the canonical copy, or null if the ledger is unavailable. */
  record(tenantId: string, sha: string, path: string, backend: BackendName, bytes: number, mime: string): Promise<LedgerHit | null>;
}

export interface StoreInput {
  data: Uint8Array;
  contentType: string;   // what storage will serve it as
  mime: string;          // what it really is (for the ledger)
  name: string;          // readable name, last part of the path
  tenantId: string | null;
}

export interface Stored { url: string; path: string; reused: boolean }

export function createMediaStore(deps: { backend: MediaBackend; ledger: MediaLedger; others?: MediaBackend[] }) {
  const byName = new Map<BackendName, MediaBackend>([[deps.backend.name, deps.backend]]);
  for (const b of deps.others ?? []) if (!byName.has(b.name)) byName.set(b.name, b);

  return async function store(input: StoreInput): Promise<Stored> {
    const sha = fingerprint(input.data);
    const owner = ownerOf(input.tenantId);

    // 1. Already stored for this business? Reuse it; write nothing.
    if (owner) {
      const hit = await deps.ledger.find(owner, sha);
      const where = hit && hit !== "unavailable" ? byName.get(hit.backend) : undefined;
      if (hit && hit !== "unavailable" && where) {
        await deps.ledger.record(owner, sha, hit.path, hit.backend, input.data.byteLength, input.mime);
        return { url: where.publicUrl(hit.path), path: hit.path, reused: true };
      }
    }

    // 2. Not known: store at the content path. An existing object there is the same bytes.
    const path = contentPath(owner, sha, input.name);
    const put = await deps.backend.put(path, input.data, input.contentType);
    let canonical: LedgerHit = { path, backend: deps.backend.name };

    // 3. Record it. A concurrent store of the same bytes may have won; use that copy.
    if (owner) {
      const rec = await deps.ledger.record(owner, sha, path, deps.backend.name, input.data.byteLength, input.mime);
      if (rec && byName.has(rec.backend)) canonical = rec;
    }
    const where = byName.get(canonical.backend) ?? deps.backend;
    return { url: where.publicUrl(canonical.path), path: canonical.path, reused: put === "exists" || canonical.path !== path };
  };
}

// ── Supabase Storage backend and ledger (the defaults today) ────────────────

let bucketEnsured = false;
async function ensureBucket(): Promise<void> {
  if (bucketEnsured) return;
  const supabase = serviceDb();
  const { data } = await supabase.storage.getBucket(MEDIA_BUCKET);
  if (!data) await supabase.storage.createBucket(MEDIA_BUCKET, { public: true });
  bucketEnsured = true;
}

/** True when storage refused because the object already exists. */
export function isAlreadyExists(error: unknown): boolean {
  const e = error as { status?: number | string; statusCode?: number | string; message?: string } | null;
  if (!e) return false;
  if (String(e.status ?? "") === "409" || String(e.statusCode ?? "") === "409") return true;
  return /already exists|duplicate/i.test(e.message ?? "");
}

export const supabaseBackend: MediaBackend = {
  name: "supabase",
  async put(path, data, contentType) {
    await ensureBucket();
    const { error } = await serviceDb().storage.from(MEDIA_BUCKET).upload(path, data, {
      contentType, upsert: false, cacheControl: String(IMMUTABLE_CACHE_SECONDS),
    });
    if (!error) return "stored";
    if (isAlreadyExists(error)) return "exists";
    throw error;
  },
  publicUrl(path) {
    return serviceDb().storage.from(MEDIA_BUCKET).getPublicUrl(path).data.publicUrl;
  },
};

// The ledger is read and written with the service client and an explicit
// business id that this module resolved itself (see ownerOf / the callers).
export const supabaseLedger: MediaLedger = {
  async find(tenantId, sha) {
    try {
      const { data, error } = await serviceDb().from("wa_media_files")
        .select("path, backend").eq("tenant_id", tenantId).eq("sha256", sha).maybeSingle();
      if (error) return "unavailable";
      return data ? { path: data.path as string, backend: data.backend as BackendName } : null;
    } catch { return "unavailable"; }
  },
  async record(tenantId, sha, path, backend, bytes, mime) {
    try {
      const { data, error } = await serviceDb().rpc("media_record", {
        p_tenant: tenantId, p_sha: sha, p_path: path, p_backend: backend, p_bytes: bytes, p_mime: mime,
      });
      if (error) return null;
      const row = (Array.isArray(data) ? data[0] : data) as { out_path?: string; out_backend?: BackendName } | undefined;
      return row?.out_path ? { path: row.out_path, backend: row.out_backend ?? backend } : null;
    } catch { return null; }
  },
};

const storeDefault = createMediaStore({ backend: supabaseBackend, ledger: supabaseLedger });

function resolveOwner(explicit?: string | null): string | null {
  return ownerOf(explicit ?? callerTenantId());
}

// ── The three entry points the routes use ───────────────────────────────────

/**
 * A file picked in the portal. Validated by uploadguard; throws UploadRefused
 * for a file we do not store, and rethrows storage errors (the route reports them).
 */
export async function uploadPublic(file: File, tenantId?: string | null): Promise<string> {
  const problem = uploadProblem({ type: file.type, size: file.size, name: file.name });
  if (problem) throw new UploadRefused(problem);
  const data = new Uint8Array(await file.arrayBuffer());
  const { url } = await storeDefault({
    data, contentType: storedContentType(file.type), mime: file.type,
    name: storageBaseName(file.name, file.type), tenantId: resolveOwner(tenantId),
  });
  return url;
}

/**
 * Media from Meta (an inbound message or a phone-app echo). Best-effort: returns
 * null on any failure so the message path never breaks.
 *
 * Served as inertContentType: a customer can send an .svg or .html as a WhatsApp
 * document and the bucket is public, so it is stored as bytes that download.
 */
export async function uploadMedia(data: Buffer | Uint8Array, mimeType: string, opts: { tenantId?: string | null; filename?: string | null } = {}): Promise<string | null> {
  try {
    const { mime } = cleanMime(mimeType);
    const { url } = await storeDefault({
      data, contentType: inertContentType(mime), mime,
      name: inboundName(mime, opts.filename), tenantId: resolveOwner(opts.tenantId),
    });
    return url;
  } catch { return null; }
}

/** An inbound voice note. Best-effort like uploadMedia; served with its real audio type so it plays. */
export async function uploadAudio(data: Buffer | Uint8Array, mimeType: string, opts: { tenantId?: string | null } = {}): Promise<string | null> {
  try {
    const { mime } = cleanMime(mimeType);
    const { url } = await storeDefault({
      data, contentType: mime, mime, name: inboundName(mime), tenantId: resolveOwner(opts.tenantId),
    });
    return url;
  } catch { return null; }
}
