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
import { limitsFor, storageUsedBytes, effectiveLimits, uploadLimitProblem } from "./planlimits";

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
  /** Delete objects. Throws on failure, so callers never mark a file removed that is still there. */
  remove(paths: string[]): Promise<void>;
}

export interface LedgerHit { path: string; backend: BackendName }

export interface MediaLedger {
  /** The stored copy for these bytes in this business; null if none; "unavailable" if the ledger cannot answer. */
  find(tenantId: string, sha: string): Promise<LedgerHit | null | "unavailable">;
  /** Record a store (or bump the existing row). Returns the canonical copy, or null if the ledger is unavailable. */
  record(tenantId: string, sha: string, path: string, backend: BackendName, bytes: number, mime: string, source: FileSource): Promise<LedgerHit | null>;
}

/** chat = arrived in a conversation (retention applies); upload = a portal asset (never removed automatically). */
export type FileSource = "chat" | "upload";

export interface StoreInput {
  data: Uint8Array;
  contentType: string;   // what storage will serve it as
  mime: string;          // what it really is (for the ledger)
  name: string;          // readable name, last part of the path
  tenantId: string | null;
  source: FileSource;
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
        await deps.ledger.record(owner, sha, hit.path, hit.backend, input.data.byteLength, input.mime, input.source);
        return { url: where.publicUrl(hit.path), path: hit.path, reused: true };
      }
    }

    // 2. Not known: store at the content path. An existing object there is the same bytes.
    const path = contentPath(owner, sha, input.name);
    const put = await deps.backend.put(path, input.data, input.contentType);
    let canonical: LedgerHit = { path, backend: deps.backend.name };

    // 3. Record it. A concurrent store of the same bytes may have won; use that copy.
    if (owner) {
      const rec = await deps.ledger.record(owner, sha, path, deps.backend.name, input.data.byteLength, input.mime, input.source);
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
  async remove(paths) {
    if (!paths.length) return;
    const { error } = await serviceDb().storage.from(MEDIA_BUCKET).remove(paths);
    if (error) throw error;
  },
};

/** The backend that holds a ledger row's file. R2 joins here when its keys exist. */
export function backendFor(name: BackendName): MediaBackend | null {
  return name === "supabase" ? supabaseBackend : null;
}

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
  async record(tenantId, sha, path, backend, bytes, mime, source) {
    const base = { p_tenant: tenantId, p_sha: sha, p_path: path, p_backend: backend, p_bytes: bytes, p_mime: mime };
    const read = (data: unknown): LedgerHit | null => {
      const row = (Array.isArray(data) ? data[0] : data) as { out_path?: string; out_backend?: BackendName } | undefined;
      return row?.out_path ? { path: row.out_path, backend: row.out_backend ?? backend } : null;
    };
    try {
      const { data, error } = await serviceDb().rpc("media_record", { ...base, p_source: source });
      if (!error) return read(data);
      // Before migration 0125 the function has no p_source: record without it.
      const legacy = await serviceDb().rpc("media_record", base);
      return legacy.error ? null : read(legacy.data);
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
export async function uploadPublic(file: File, tenantId?: string | null, opts: { source?: FileSource } = {}): Promise<string> {
  const problem = uploadProblem({ type: file.type, size: file.size, name: file.name });
  if (problem) throw new UploadRefused(problem);
  const owner = resolveOwner(tenantId);
  // The plan's limits (planlimits.ts): file size and storage allowance. Only
  // portal uploads are checked; customer files are never refused. An unknown
  // business gets the strictest plan's limits, not none.
  const limits = owner ? await limitsFor(owner) : effectiveLimits({ tenantId: "", plan: null });
  const used = owner ? await storageUsedBytes(owner) : 0;
  const overLimit = uploadLimitProblem(limits, { type: file.type, size: file.size }, used);
  if (overLimit) throw new UploadRefused(overLimit);
  const data = new Uint8Array(await file.arrayBuffer());
  const { url } = await storeDefault({
    data, contentType: storedContentType(file.type), mime: file.type,
    name: storageBaseName(file.name, file.type), tenantId: owner, source: opts.source ?? "upload",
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
      name: inboundName(mime, opts.filename), tenantId: resolveOwner(opts.tenantId), source: "chat",
    });
    return url;
  } catch { return null; }
}

/** An inbound voice note. Best-effort like uploadMedia; served with its real audio type so it plays. */
export async function uploadAudio(data: Buffer | Uint8Array, mimeType: string, opts: { tenantId?: string | null } = {}): Promise<string | null> {
  try {
    const { mime } = cleanMime(mimeType);
    const { url } = await storeDefault({
      data, contentType: mime, mime, name: inboundName(mime), tenantId: resolveOwner(opts.tenantId), source: "chat",
    });
    return url;
  } catch { return null; }
}

// ── Uploads straight from the browser (no 4.5 MB request limit) ─────────────
//
// The browser cannot write to the public bucket: a signed-in user could put a
// web page there that never passed uploadguard. It writes to a PRIVATE staging
// bucket instead; finishUpload downloads it, runs every check on the real bytes
// and size, stores it through the normal path, and deletes the staged copy.
// Unfinished staged files are private and cleared daily (retention.ts).

export const STAGING_BUCKET = "wa-upload-staging";
const SHA_RE = /^[0-9a-f]{64}$/;

let stagingEnsured = false;
async function ensureStaging(): Promise<void> {
  if (stagingEnsured) return;
  const supabase = serviceDb();
  const { data } = await supabase.storage.getBucket(STAGING_BUCKET);
  if (!data) await supabase.storage.createBucket(STAGING_BUCKET, { public: false, fileSizeLimit: 30 * 1024 * 1024 });
  stagingEnsured = true;
}

export type Prepared =
  | { kind: "exists"; url: string }
  | { kind: "upload"; uploadUrl: string; stagingPath: string };

/**
 * Check a file the browser is about to upload, before any bytes move. If this
 * business already stores the same bytes, returns its link and nothing is uploaded.
 * The declared size and fingerprint are re-checked against the real bytes later.
 */
export async function prepareUpload(file: { name: string; type: string; size: number; sha256: string }, tenantId?: string | null): Promise<Prepared> {
  const problem = uploadProblem({ type: file.type, size: file.size, name: file.name });
  if (problem) throw new UploadRefused(problem);
  const owner = resolveOwner(tenantId);
  const limits = owner ? await limitsFor(owner) : effectiveLimits({ tenantId: "", plan: null });
  const overLimit = uploadLimitProblem(limits, file, owner ? await storageUsedBytes(owner) : 0);
  if (overLimit) throw new UploadRefused(overLimit);
  const sha = (file.sha256 || "").toLowerCase();
  if (!SHA_RE.test(sha)) throw new UploadRefused("The file could not be read. Try again.");

  if (owner) {
    const hit = await supabaseLedger.find(owner, sha);
    const where = hit && hit !== "unavailable" ? backendFor(hit.backend) : null;
    if (hit && hit !== "unavailable" && where) return { kind: "exists", url: where.publicUrl(hit.path) };
  }

  await ensureStaging();
  const stagingPath = `${owner ?? UNASSIGNED}/${crypto.randomUUID()}/${storageBaseName(file.name, file.type)}`;
  const { data, error } = await serviceDb().storage.from(STAGING_BUCKET).createSignedUploadUrl(stagingPath);
  if (error || !data?.signedUrl) throw new Error(`signed upload url: ${error?.message ?? "none"}`);
  return { kind: "upload", uploadUrl: data.signedUrl, stagingPath };
}

/** Is this staged path one this business was given? Stops a caller finishing another business's upload. */
export function stagingPathBelongs(stagingPath: string, owner: string | null): boolean {
  const parts = (stagingPath || "").split("/");
  return parts.length === 3 && parts[0] === (owner ?? UNASSIGNED)
    && /^[0-9a-f-]{36}$/.test(parts[1]) && !!parts[2] && !parts.some(p => p === ".." || p === "");
}

/** Verify the staged bytes and store them for real. Returns the public link. */
export async function finishUpload(input: { stagingPath: string; name: string; type: string; sha256?: string; source?: FileSource }, tenantId?: string | null): Promise<string> {
  const owner = resolveOwner(tenantId);
  if (!stagingPathBelongs(input.stagingPath, owner)) throw new UploadRefused("That upload is not yours. Try again.");
  const staging = serviceDb().storage.from(STAGING_BUCKET);
  const { data: blob, error } = await staging.download(input.stagingPath);
  if (error || !blob) throw new UploadRefused("The upload did not arrive. Try again.");
  try {
    const data = new Uint8Array(await blob.arrayBuffer());
    const problem = uploadProblem({ type: input.type, size: data.byteLength, name: input.name });
    if (problem) throw new UploadRefused(problem);
    const limits = owner ? await limitsFor(owner) : effectiveLimits({ tenantId: "", plan: null });
    const overLimit = uploadLimitProblem(limits, { type: input.type, size: data.byteLength }, owner ? await storageUsedBytes(owner) : 0);
    if (overLimit) throw new UploadRefused(overLimit);
    if (input.sha256 && fingerprint(data) !== input.sha256.toLowerCase()) throw new UploadRefused("The file changed during upload. Try again.");
    const { url } = await storeDefault({
      data, contentType: storedContentType(input.type), mime: input.type,
      name: storageBaseName(input.name, input.type), tenantId: owner, source: input.source ?? "upload",
    });
    return url;
  } finally {
    await staging.remove([input.stagingPath]).then(undefined, () => undefined);
  }
}

// ── Deleting a business's files (tenant purge) ──────────────────────────────

/** The bucket path in one of our public links, or null for any other link. */
export function bucketPathOf(url: string | null | undefined): string | null {
  const marker = `/${MEDIA_BUCKET}/`;
  const i = (url || "").indexOf(marker);
  if (i < 0) return null;
  try { return decodeURIComponent(url!.slice(i + marker.length).split("?")[0]) || null; } catch { return null; }
}

/**
 * Every stored file of one business, deleted. Called by purgeTenant BEFORE the
 * rows go, because older files (stored before the ledger) are only findable
 * through the messages and campaigns that link to them. Throws on a storage
 * error so the purge stops and can be retried with the links still in place.
 */
export async function deleteTenantFiles(tenantId: string): Promise<number> {
  const owner = ownerOf(tenantId);
  if (!owner) return 0;
  const db = serviceDb();
  const paths = new Set<string>();

  const page = async (table: string, col: string, filter: (q: ReturnType<ReturnType<typeof db.from>["select"]>) => typeof q) => {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await filter(db.from(table).select(col)).range(from, from + 999);
      if (error) throw new Error(`${table}: ${error.message}`);
      for (const r of (data ?? []) as unknown as Record<string, string | null>[]) {
        const v = r[col];
        const p = col === "path" ? v : bucketPathOf(v);
        if (p) paths.add(p);
      }
      if (!data || data.length < 1000) break;
    }
  };
  await page("wa_media_files", "path", q => q.eq("tenant_id", owner));
  await page("wa_conv_messages", "media_url", q => q.eq("tenant_id", owner).not("media_url", "is", null));
  await page("wa_campaigns", "header_image_url", q => q.eq("tenant_id", owner).not("header_image_url", "is", null));

  // Anything left in the business's own folder.
  const bucket = db.storage.from(MEDIA_BUCKET);
  const top = await bucket.list(`t/${owner}`, { limit: 1000 });
  for (const folder of top.data ?? []) {
    const files = await bucket.list(`t/${owner}/${folder.name}`, { limit: 100 });
    for (const f of files.data ?? []) paths.add(`t/${owner}/${folder.name}/${f.name}`);
  }

  // Never another business's folder, whatever a link says.
  const mine = [...paths].filter(p => !p.startsWith("t/") || p.startsWith(`t/${owner}/`));
  for (let i = 0; i < mine.length; i += 100) {
    const { error } = await bucket.remove(mine.slice(i, i + 100));
    if (error) throw new Error(`storage: ${error.message}`);
  }
  return mine.length;
}
