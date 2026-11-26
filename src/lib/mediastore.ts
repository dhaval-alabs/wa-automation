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
import { limitsFor, storageUsedBytesStrict, effectiveLimits, uploadLimitProblem, type Limits } from "./planlimits";
import { r2Target, r2PublicBase, b2Target, encodeKey, headObject, putObject, getObject, deleteObjects, listKeys, presignPut } from "./objectstore";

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

// ── Cloudflare R2 backend ───────────────────────────────────────────────────
//
// Same contract as Supabase: a content path, a public link on our own domain
// (R2_PUBLIC_BASE_URL, e.g. https://media.mindbird.ai), a one-year cache.
// Available as soon as its keys exist, so files already moved there can be
// read and removed; NEW files go to it only when MEDIA_BACKEND=r2 (see
// activeBackend), which is switched on after a live check, not by the keys
// appearing.

export const r2Backend: MediaBackend = {
  name: "r2",
  async put(path, data, contentType) {
    const t = r2Target("media");
    if (!t) throw new Error("R2 is not configured");
    if (await headObject(t, path)) return "exists";
    await putObject(t, path, data, { contentType, cacheControl: `public, max-age=${IMMUTABLE_CACHE_SECONDS}, immutable` });
    return "stored";
  },
  publicUrl(path) {
    return `${r2PublicBase()}/${encodeKey(path)}`;
  },
  async remove(paths) {
    const t = r2Target("media");
    if (!t) throw new Error("R2 is not configured");
    await deleteObjects(t, paths);
  },
};

/** R2 can serve and remove files: keys, bucket and public domain all set. */
export function r2Ready(): boolean {
  return !!r2Target("media") && !!r2PublicBase();
}

/** The backend that holds a ledger row's file. */
export function backendFor(name: BackendName): MediaBackend | null {
  if (name === "supabase") return supabaseBackend;
  if (name === "r2") return r2Ready() ? r2Backend : null;
  return null;
}

/** Where NEW files are written. Supabase until MEDIA_BACKEND=r2 and R2 is ready. */
export function activeBackend(): MediaBackend {
  return (process.env.MEDIA_BACKEND ?? "").trim() === "r2" && r2Ready() ? r2Backend : supabaseBackend;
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

// Built per call: the write target can change (MEDIA_BACKEND) without a cold
// start, and a file already in either backend is always reusable.
const storeDefault = (input: StoreInput) => {
  const others = [supabaseBackend, ...(r2Ready() ? [r2Backend] : [])];
  return createMediaStore({ backend: activeBackend(), ledger: supabaseLedger, others })(input);
};

function resolveOwner(explicit?: string | null): string | null {
  return ownerOf(explicit ?? callerTenantId());
}

/** Told to the person when the storage allowance cannot be checked. Retryable, so it says so. */
export const STORAGE_CHECK_UNAVAILABLE = "We could not check your storage space just now. Please try again in a minute.";

/**
 * Bytes this business already stores, for an upload check. Fails CLOSED: when
 * the plan has a storage allowance and the ledger cannot be read, the upload is
 * refused with a retryable message rather than treated as "nothing stored".
 * A plan with no allowance (null) never needs the number, so it never fails here.
 */
export async function usedBytesForUpload(owner: string | null, limits: Limits): Promise<number> {
  if (!owner || limits.storageBytes === null) return 0;
  try {
    return await storageUsedBytesStrict(owner);
  } catch {
    throw new UploadRefused(STORAGE_CHECK_UNAVAILABLE);
  }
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
  const used = await usedBytesForUpload(owner, limits);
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
  /** uploadHeaders: exactly what the browser must send with its PUT (each store wants different ones). */
  | { kind: "upload"; uploadUrl: string; stagingPath: string; uploadHeaders: Record<string, string> };

/** Staging lives with the active backend: R2's private staging bucket once files go to R2. */
function r2Staging() {
  return activeBackend().name === "r2" ? r2Target("staging") : null;
}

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
  const overLimit = uploadLimitProblem(limits, file, await usedBytesForUpload(owner, limits));
  if (overLimit) throw new UploadRefused(overLimit);
  const sha = (file.sha256 || "").toLowerCase();
  if (!SHA_RE.test(sha)) throw new UploadRefused("The file could not be read. Try again.");

  if (owner) {
    const hit = await supabaseLedger.find(owner, sha);
    const where = hit && hit !== "unavailable" ? backendFor(hit.backend) : null;
    if (hit && hit !== "unavailable" && where) return { kind: "exists", url: where.publicUrl(hit.path) };
  }

  const stagingPath = `${owner ?? UNASSIGNED}/${crypto.randomUUID()}/${storageBaseName(file.name, file.type)}`;
  const contentType = file.type || "application/octet-stream";
  const r2 = r2Staging();
  if (r2) {
    // The bucket's CORS rule allows PUT with content-type only, from the portal's own origins.
    // Content-Type and Content-Length are SIGNED into the URL, so R2 itself
    // refuses a body of another size or type than the one checked above. The
    // browser sets Content-Length from the file; it is not a header it sends by name.
    const uploadUrl = await presignPut(r2, stagingPath, 900, { contentType, contentLength: file.size });
    return { kind: "upload", uploadUrl, stagingPath, uploadHeaders: { "Content-Type": contentType } };
  }
  await ensureStaging();
  const { data, error } = await serviceDb().storage.from(STAGING_BUCKET).createSignedUploadUrl(stagingPath);
  if (error || !data?.signedUrl) throw new Error(`signed upload url: ${error?.message ?? "none"}`);
  return { kind: "upload", uploadUrl: data.signedUrl, stagingPath, uploadHeaders: { "Content-Type": contentType, "x-upsert": "false" } };
}

/**
 * The staged upload, from whichever staging store holds it. R2 first when it
 * is active; Supabase as well, so an upload started just before a switch-over
 * still finishes.
 *
 * Only the SIZE is known here. The bytes are read by `read`, after the caller
 * has checked that size against every limit, and the read is capped at it, so
 * an oversized staged object is refused without ever being loaded into memory.
 */
interface StagedUpload {
  size: number;
  read: (maxBytes: number) => Promise<Uint8Array | null>;
  remove: () => Promise<void>;
}

async function locateStaged(stagingPath: string): Promise<StagedUpload | null> {
  const r2 = r2Staging();
  if (r2) {
    const head = await headObject(r2, stagingPath).catch(() => null);
    if (head) {
      return {
        size: head.size,
        read: (maxBytes: number) => getObject(r2, stagingPath, { maxBytes }),
        remove: () => deleteObjects(r2, [stagingPath]),
      };
    }
  }
  const staging = serviceDb().storage.from(STAGING_BUCKET);
  const { data: info, error: infoErr } = await staging.info(stagingPath).catch(() => ({ data: null, error: true }));
  const size = Number((info as { size?: number | null } | null)?.size);
  if (infoErr || !info || !Number.isFinite(size) || size < 0) return null;
  return {
    size,
    // The staging bucket has a 30 MB object limit and a signed upload URL
    // cannot overwrite (x-upsert false), so the object read is the one sized above.
    read: async (maxBytes: number) => {
      const { data: blob, error } = await staging.download(stagingPath);
      if (error || !blob || blob.size > maxBytes) return null;
      return new Uint8Array(await blob.arrayBuffer());
    },
    remove: async () => { await staging.remove([stagingPath]); },
  };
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
  const staged = await locateStaged(input.stagingPath);
  if (!staged) throw new UploadRefused("The upload did not arrive. Try again.");
  try {
    // Every limit is checked against the staged object's SIZE before a byte is read.
    const sizeProblem = uploadProblem({ type: input.type, size: staged.size, name: input.name });
    if (sizeProblem) throw new UploadRefused(sizeProblem);
    const limits = owner ? await limitsFor(owner) : effectiveLimits({ tenantId: "", plan: null });
    const used = await usedBytesForUpload(owner, limits);
    const sizeOverLimit = uploadLimitProblem(limits, { type: input.type, size: staged.size }, used);
    if (sizeOverLimit) throw new UploadRefused(sizeOverLimit);

    // Read at most what was checked. A different body (replaced between the
    // size check and the read) is refused, not stored.
    const data = await staged.read(staged.size).catch(() => null);
    if (!data || data.byteLength !== staged.size) throw new UploadRefused("The file changed during upload. Try again.");
    const problem = uploadProblem({ type: input.type, size: data.byteLength, name: input.name });
    if (problem) throw new UploadRefused(problem);
    const overLimit = uploadLimitProblem(limits, { type: input.type, size: data.byteLength }, used);
    if (overLimit) throw new UploadRefused(overLimit);
    if (input.sha256 && fingerprint(data) !== input.sha256.toLowerCase()) throw new UploadRefused("The file changed during upload. Try again.");
    const { url } = await storeDefault({
      data, contentType: storedContentType(input.type), mime: input.type,
      name: storageBaseName(input.name, input.type), tenantId: owner, source: input.source ?? "upload",
    });
    return url;
  } finally {
    await staged.remove().then(undefined, () => undefined);
  }
}

// ── Deleting a business's files (tenant purge) ──────────────────────────────

/**
 * An object path we are willing to act on, or null. No traversal (`..`), no
 * `.` or empty segments, no leading slash, no backslashes or control
 * characters. A path from a link is data a business could have written; this
 * keeps it from naming anything outside the folder it claims.
 */
export function safeObjectPath(p: string | null | undefined): string | null {
  if (!p || p.length > 1024 || p.startsWith("/") || p.includes("\\") || /[\u0000-\u001f\u007f]/.test(p)) return null;
  if (p.split("/").some(seg => seg === "" || seg === "." || seg === "..")) return null;
  return p;
}

/** This deployment's Supabase origin (scheme://host[:port]), or null when unset. */
export function supabaseOrigin(): string | null {
  const raw = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch { return null; }
}

/**
 * The bucket path in one of OUR Supabase links, or null for any other link.
 * Only this deployment's Supabase origin and its public wa-uploads path count:
 * a link on another host that merely contains "/wa-uploads/" is not ours.
 */
export function bucketPathOf(url: string | null | undefined, origin: string | null = supabaseOrigin()): string | null {
  if (!url || !origin) return null;
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.origin !== origin) return null;
  const prefix = `/storage/v1/object/public/${MEDIA_BUCKET}/`;
  if (!u.pathname.startsWith(prefix)) return null;
  try { return safeObjectPath(decodeURIComponent(u.pathname.slice(prefix.length))); } catch { return null; }
}

/** The object key in one of our R2 links (R2_PUBLIC_BASE_URL/...), or null for any other link. */
export function r2PathOf(url: string | null | undefined, base: string | null = r2PublicBase()): string | null {
  if (!base || !url || !url.startsWith(`${base}/`)) return null;
  try { return safeObjectPath(decodeURIComponent(url.slice(base.length + 1).split(/[?#]/)[0])); } catch { return null; }
}

/** Remove the backup copies of these paths (best-effort: a backup must never block a delete). */
export async function removeBackupCopies(paths: string[]): Promise<void> {
  const b2 = b2Target();
  if (b2 && paths.length) await deleteObjects(b2, paths).catch(() => undefined);
}

/**
 * Every stored file of one business, deleted. Called by purgeTenant BEFORE the
 * rows go. Throws on a storage error so the purge stops and can be retried
 * with the links still in place.
 *
 * Only ever paths under t/<this business>/, in Supabase, R2 and the backup.
 * A chat media_url or a campaign header_image_url is a link the business could
 * have written itself, so it is never trusted to name a file: it used to be,
 * for any path outside t/, and a business could point one at the company's
 * older unprefixed file and have its own purge delete that file and its backup.
 * Older unprefixed files of the purged business are therefore left in place
 * and counted in the log line ("skipped"), for a person to review.
 */
export async function deleteTenantFiles(tenantId: string): Promise<number> {
  const owner = ownerOf(tenantId);
  if (!owner) return 0;
  const db = serviceDb();
  const paths = new Set<string>();     // Supabase
  const r2Paths = new Set<string>();   // Cloudflare R2
  const r2 = r2Ready() ? r2Target("media") : null;

  const page = async (table: string, col: string, filter: (q: ReturnType<ReturnType<typeof db.from>["select"]>) => typeof q) => {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await filter(db.from(table).select(col)).range(from, from + 999);
      if (error) throw new Error(`${table}: ${error.message}`);
      for (const r of (data ?? []) as unknown as Record<string, string | null>[]) {
        if (col === "path,backend") {
          const p = r.path, where = r.backend;
          if (p) (where === "r2" ? r2Paths : paths).add(p);
          continue;
        }
        const v = r[col];
        const sp = bucketPathOf(v);
        if (sp) paths.add(sp);
        const rp = r2PathOf(v);
        if (rp) r2Paths.add(rp);
      }
      if (!data || data.length < 1000) break;
    }
  };
  await page("wa_media_files", "path,backend", q => q.eq("tenant_id", owner));
  await page("wa_conv_messages", "media_url", q => q.eq("tenant_id", owner).not("media_url", "is", null));
  await page("wa_campaigns", "header_image_url", q => q.eq("tenant_id", owner).not("header_image_url", "is", null));

  // Anything left in the business's own folder.
  const bucket = db.storage.from(MEDIA_BUCKET);
  const top = await bucket.list(`t/${owner}`, { limit: 1000 });
  for (const folder of top.data ?? []) {
    const files = await bucket.list(`t/${owner}/${folder.name}`, { limit: 100 });
    for (const f of files.data ?? []) paths.add(`t/${owner}/${folder.name}/${f.name}`);
  }
  if (r2) for (const k of await listKeys(r2, `t/${owner}/`)) r2Paths.add(k);

  // Never anything outside this business's own folder, whatever a link or a row says.
  const prefix = `t/${owner}/`;
  const isMine = (p: string) => p.startsWith(prefix) && safeObjectPath(p) === p;
  const mine = [...paths].filter(isMine);
  const skipped = paths.size - mine.length;
  for (let i = 0; i < mine.length; i += 100) {
    const { error } = await bucket.remove(mine.slice(i, i + 100));
    if (error) throw new Error(`storage: ${error.message}`);
  }
  // R2 objects are only ever written under t/<business>/, so a key outside
  // this business's folder is never deleted here, even if a link points at it.
  const mineR2 = [...r2Paths].filter(isMine);
  if (mineR2.length) {
    if (!r2) throw new Error("storage: R2 files exist for this business but R2 is not configured");
    await deleteObjects(r2, mineR2);
  }
  if (skipped || r2Paths.size - mineR2.length) {
    console.log(JSON.stringify({ tag: "tenant_files_purge", tenant: owner, skipped, skippedR2: r2Paths.size - mineR2.length }));
  }
  // The backup copies go too: a deleted business's customers' files must not live on in a backup.
  await removeBackupCopies([...new Set([...mine, ...mineR2])]);
  return mine.length + mineR2.length;
}
