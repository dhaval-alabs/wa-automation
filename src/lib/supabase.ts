import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { uploadProblem, safeStorageName, storedContentType, inertContentType } from "./uploadguard";

let cached: SupabaseClient | null = null;

// ── Why the tenant context is REGISTERED here rather than imported ───────────
//
// tenantcontext.ts uses node:async_hooks, which cannot be bundled for the
// browser. This module is reached transitively from client components (via
// teams.ts, among others), so importing it directly broke `next build`
// outright with "Reading from node:async_hooks is not handled".
//
// Chasing each import chain would have worked until the next one appeared. So
// the dependency points the other way: tenantcontext registers a resolver when
// it is loaded, which only ever happens on the server. When it has not been
// loaded — every client bundle, and any server path that never opens a context
// — the resolver is null and db() is the service client, exactly as before.
type Resolver = () => SupabaseClient | null;
let resolveTenantClient: Resolver | null = null;

export function setTenantClientResolver(fn: Resolver): void {
  resolveTenantClient = fn;
}

/**
 * The service-role client. Bypasses RLS and can read and write EVERY tenant.
 *
 * Use this only where cross-tenant access is the point — a cron sweep, the owner
 * board — or for the platform tables that have no tenant_id at all
 * (wa_webhook_dedup, wa_login_attempts, and the three credential tables). Those
 * have RLS enabled with no policy, so a tenant-confined client sees NOTHING in
 * them: webhook dedup would find no prior message and process every inbound
 * twice.
 *
 * Never import into client code.
 */
export function serviceDb(): SupabaseClient {
  if (cached) return cached;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("Supabase env not configured (NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_KEY)");
  cached = createClient(url, key, { auth: { persistSession: false } });
  return cached;
}

/**
 * The database, scoped to whoever the current work belongs to.
 *
 * Inside runAsTenant() this is a client the database confines to that tenant, so
 * a query with no `.eq("tenant_id", …)` is still safe. Outside one it is the
 * service client, exactly as it has always been — which is why adding this
 * changes nothing until entry points start opening a context.
 */
export function db(): SupabaseClient {
  return resolveTenantClient?.() ?? serviceDb();
}

const BUCKET = "wa-uploads";
let bucketEnsured = false;

export async function ensureBucket() {
  if (bucketEnsured) return;
  const supabase = db();
  const { data } = await supabase.storage.getBucket(BUCKET);
  if (!data) await supabase.storage.createBucket(BUCKET, { public: true });
  bucketEnsured = true;
}

// Throws UploadRefused when the file is not one we store. The bucket is
// public, so this is the only place that decides what becomes world-readable.
export class UploadRefused extends Error {}

export async function uploadPublic(file: File): Promise<string> {
  const problem = uploadProblem({ type: file.type, size: file.size, name: file.name });
  if (problem) throw new UploadRefused(problem);

  const supabase = db();
  await ensureBucket();
  const filename = safeStorageName(file.name, file.type);
  const { error } = await supabase.storage.from(BUCKET).upload(filename, file, {
    // Our type, not the client's. Storage serves what it is told, and what it
    // is told is one of the types we accepted — so a file whose declared type
    // was a lie is served as the harmless thing it claimed to be.
    contentType: storedContentType(file.type),
    upsert: false,
  });
  if (error) throw error;
  return supabase.storage.from(BUCKET).getPublicUrl(filename).data.publicUrl;
}

// Picks a sensible file extension for a stored audio clip. The extension is
// cosmetic (the browser plays by Content-Type), but a real one keeps URLs tidy.
const AUDIO_EXT: Record<string, string> = {
  ogg: "ogg", opus: "ogg", mpeg: "mp3", mp3: "mp3", mp4: "m4a", "x-m4a": "m4a",
  m4a: "m4a", aac: "aac", amr: "amr", wav: "wav", "x-wav": "wav", webm: "webm",
};

// Upload raw audio bytes (an inbound voice note) and return a public URL.
// Best-effort: returns null on any failure so the message path never breaks.
export async function uploadAudio(data: Buffer, mimeType: string): Promise<string | null> {
  try {
    const mime = (mimeType || "").split(";")[0].trim().toLowerCase() || "application/octet-stream";
    const sub = mime.split("/")[1] || "bin";
    const ext = AUDIO_EXT[sub] || sub;
    await ensureBucket();
    const supabase = db();
    const filename = `voice/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const { error } = await supabase.storage.from(BUCKET).upload(filename, data, { contentType: mime, upsert: false });
    if (error) return null;
    return supabase.storage.from(BUCKET).getPublicUrl(filename).data.publicUrl;
  } catch {
    return null;
  }
}

// Sensible file extension for any stored media (image/video/document/audio).
// Cosmetic only — the browser plays/shows by Content-Type — but keeps URLs tidy.
function mediaExt(type: string, sub: string): string {
  const SPECIAL: Record<string, string> = {
    jpeg: "jpg", "svg+xml": "svg", quicktime: "mov", "3gpp": "3gp", "x-msvideo": "avi",
    "x-matroska": "mkv", opus: "ogg", "x-m4a": "m4a", msword: "doc", plain: "txt",
    "vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx", "vnd.ms-excel": "xls",
    mpeg: type === "audio" ? "mp3" : "mpeg",      // audio/mpeg → mp3, video/mpeg → mpeg
    mp4: type === "audio" ? "m4a" : "mp4",        // audio/mp4 → m4a, video/mp4 → mp4
  };
  return SPECIAL[sub] || sub.split("+")[0] || "bin";
}

// Upload arbitrary inbound/outbound media (image, video, document, audio) and
// return a public URL. Best-effort: returns null on any failure.
export async function uploadMedia(data: Buffer, mimeType: string): Promise<string | null> {
  try {
    const mime = (mimeType || "").split(";")[0].trim().toLowerCase() || "application/octet-stream";
    const [type, sub = "bin"] = mime.split("/");
    const folder = type === "image" ? "img" : type === "video" ? "vid" : type === "audio" ? "voice" : "file";
    await ensureBucket();
    const supabase = db();
    const filename = `${folder}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${mediaExt(type, sub)}`;
    // inertContentType, not `mime`: a customer can send an .svg or .html as a
    // WhatsApp document, and this bucket is public. Stored with its real type
    // it runs script for whichever agent opens it from the inbox. Stored as
    // bytes it downloads instead, and nothing else in the path changes.
    const { error } = await supabase.storage.from(BUCKET).upload(filename, data, { contentType: inertContentType(mime), upsert: false });
    if (error) return null;
    return supabase.storage.from(BUCKET).getPublicUrl(filename).data.publicUrl;
  } catch {
    return null;
  }
}
