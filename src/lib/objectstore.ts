// Talking to S3-compatible object storage: Cloudflare R2 (our files) and
// Backblaze B2 (the nightly backup copy). Both speak the Amazon S3 API, signed
// with AWS Signature V4; aws4fetch does the signing over plain fetch.
//
// ── Configuration (Vercel env, never in code) ───────────────────────────────
//   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY
//   R2_MEDIA_BUCKET, R2_STAGING_BUCKET, R2_ARCHIVE_BUCKET, R2_PUBLIC_BASE_URL
//   B2_KEY_ID, B2_APPLICATION_KEY, B2_BUCKET, B2_ENDPOINT
//
// ── Integrity ───────────────────────────────────────────────────────────────
// Every write carries the SHA-256 of its bytes in x-amz-content-sha256 and is
// signed over it, so the store itself rejects a body that arrives different
// from what we hashed. Our ledger keys files by the same SHA-256, which makes
// "the copy matches" a check the storage provider performs, not a hope.
//
// Server only. Secrets never leave this module except inside a time-limited
// presigned URL for one staging object.

import { AwsClient, AwsV4Signer } from "aws4fetch";
import { createHash } from "node:crypto";

export interface S3Target {
  endpoint: string;      // https://<account>.r2.cloudflarestorage.com, or https://s3.<region>.backblazeb2.com
  region: string;        // "auto" for R2; the B2 region (e.g. eu-central-003)
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const env = (k: string) => (process.env[k] ?? "").trim();

/** One R2 bucket, or null when R2 is not configured. */
export function r2Target(which: "media" | "staging" | "archive"): S3Target | null {
  const account = env("R2_ACCOUNT_ID"), id = env("R2_ACCESS_KEY_ID"), secret = env("R2_SECRET_ACCESS_KEY");
  const bucket = env(which === "media" ? "R2_MEDIA_BUCKET" : which === "staging" ? "R2_STAGING_BUCKET" : "R2_ARCHIVE_BUCKET");
  if (!account || !id || !secret || !bucket) return null;
  if (!/^[0-9a-f]{32}$/i.test(account)) return null;   // an account id is 32 hex characters; anything else is a paste error
  return { endpoint: `https://${account}.r2.cloudflarestorage.com`, region: "auto", bucket, accessKeyId: id, secretAccessKey: secret };
}

/** The B2 backup bucket, or null when B2 is not configured. */
export function b2Target(): S3Target | null {
  const id = env("B2_KEY_ID"), secret = env("B2_APPLICATION_KEY"), bucket = env("B2_BUCKET");
  const endpoint = env("B2_ENDPOINT").replace(/\/+$/, "");
  const region = /^https:\/\/s3\.([a-z0-9-]+)\.backblazeb2\.com$/i.exec(endpoint)?.[1];
  if (!id || !secret || !bucket || !region) return null;
  return { endpoint, region, bucket, accessKeyId: id, secretAccessKey: secret };
}

/** The public origin files are served from (e.g. https://media.mindbird.ai), no trailing slash. */
export function r2PublicBase(): string | null {
  const u = env("R2_PUBLIC_BASE_URL").replace(/\/+$/, "");
  return /^https:\/\/[a-z0-9.-]+$/i.test(u) ? u : null;
}

/** Each path segment percent-encoded, slashes kept. */
export function encodeKey(key: string): string {
  return key.split("/").map(s => encodeURIComponent(s)).join("/");
}

function client(t: S3Target): AwsClient {
  return new AwsClient({ accessKeyId: t.accessKeyId, secretAccessKey: t.secretAccessKey, service: "s3", region: t.region });
}

// Signed, then sent as a plain url + init, never as a Request object. Next.js
// patches fetch, and on a Request it rebuilds the request from request.body, a
// stream with no known length: the upload then goes out chunked with no
// Content-Length, and R2 refuses every PUT with 411 MissingContentLength
// (next/dist/server/lib/patch-fetch.js). An ArrayBuffer body passed directly
// keeps its length. Retries a 5xx/429 like aws4fetch's own fetch does.
const RETRIES = 3;
async function s3fetch(t: S3Target, url: string, init: { method: string; body?: ArrayBuffer; headers?: Record<string, string> }): Promise<Response> {
  for (let i = 0; ; i++) {
    const signed = await client(t).sign(url, init);
    const res = await fetch(signed.url, { method: init.method, headers: signed.headers, body: init.body });
    if ((res.status < 500 && res.status !== 429) || i >= RETRIES) return res;
    await res.body?.cancel().catch(() => undefined);
    await new Promise(r => setTimeout(r, Math.random() * 50 * 2 ** i));
  }
}

const objectUrl = (t: S3Target, key: string) => `${t.endpoint}/${t.bucket}/${encodeKey(key)}`;

export class ObjectStoreError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function fail(op: string, res: Response): Promise<never> {
  // The S3 error body is XML naming the code (NoSuchBucket, AccessDenied, …).
  // Only the code is kept: the body can echo the request, never a secret, but
  // there is no reason to log more than we need.
  const body = await res.text().catch(() => "");
  const code = /<Code>([^<]+)<\/Code>/.exec(body)?.[1] ?? "";
  throw new ObjectStoreError(res.status, `${op} failed: HTTP ${res.status}${code ? ` ${code}` : ""}`);
}

/** Does this object exist? */
export async function headObject(t: S3Target, key: string): Promise<{ size: number } | null> {
  const res = await s3fetch(t, objectUrl(t, key), { method: "HEAD" });
  if (res.status === 404) return null;
  if (!res.ok) await fail("head", res);
  return { size: Number(res.headers.get("content-length") ?? 0) };
}

/** Write an object. The store verifies the body against its SHA-256 (see the header comment). */
export async function putObject(t: S3Target, key: string, data: Uint8Array, opts: { contentType: string; cacheControl?: string; sha256?: string }): Promise<void> {
  const sha = opts.sha256 ?? createHash("sha256").update(data).digest("hex");
  const headers: Record<string, string> = {
    "content-type": opts.contentType || "application/octet-stream",
    "x-amz-content-sha256": sha,
  };
  if (opts.cacheControl) headers["cache-control"] = opts.cacheControl;
  // A fresh ArrayBuffer view: fetch's body type does not accept a Uint8Array over a SharedArrayBuffer.
  const body = data.buffer instanceof ArrayBuffer && data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
    ? data.buffer : data.slice().buffer as ArrayBuffer;
  const res = await s3fetch(t, objectUrl(t, key), { method: "PUT", body, headers });
  if (!res.ok) await fail("put", res);
}

/**
 * Read an object's bytes, or null if it is not there.
 *
 * `maxBytes` caps the read: a declared Content-Length over it is refused before
 * the body is touched, and a body that streams past it is cancelled, so an
 * oversized object is never loaded whole into memory.
 */
export async function getObject(t: S3Target, key: string, opts: { maxBytes?: number } = {}): Promise<Uint8Array | null> {
  const res = await s3fetch(t, objectUrl(t, key), { method: "GET" });
  if (res.status === 404) return null;
  if (!res.ok) await fail("get", res);
  const max = opts.maxBytes;
  if (max === undefined) return new Uint8Array(await res.arrayBuffer());
  const tooBig = () => new ObjectStoreError(413, `get refused: object is larger than ${max} bytes`);
  const declared = Number(res.headers.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => undefined);
    throw tooBig();
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw tooBig();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

/** Delete objects. A missing object counts as deleted (S3 answers 204 either way). */
export async function deleteObjects(t: S3Target, keys: string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += 8) {
    await Promise.all(keys.slice(i, i + 8).map(async key => {
      const res = await s3fetch(t, objectUrl(t, key), { method: "DELETE" });
      if (!res.ok && res.status !== 404) await fail("delete", res);
    }));
  }
}

/** Every key under a prefix (ListObjectsV2, paged). */
export async function listKeys(t: S3Target, prefix: string, max = 10_000): Promise<string[]> {
  const out: string[] = [];
  let token: string | null = null;
  const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  do {
    const q = new URLSearchParams({ "list-type": "2", prefix, "max-keys": "1000" });
    if (token) q.set("continuation-token", token);
    const res = await s3fetch(t, `${t.endpoint}/${t.bucket}?${q}`, { method: "GET" });
    if (!res.ok) await fail("list", res);
    const xml = await res.text();
    for (const m of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) out.push(unxml(m[1]));
    token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? unxml(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1] ?? "") || null : null;
  } while (token && out.length < max);
  return out;
}

/**
 * A URL the browser can PUT one object to, valid for `seconds`. The method,
 * the bucket and the exact key are signed: the URL cannot read anything, list
 * anything, or write anywhere else.
 *
 * With `bind`, Content-Type and Content-Length are signed too (X-Amz-SignedHeaders),
 * so the store refuses a PUT of any other size or type than the one the server
 * checked. Without it, the URL accepted a body of any size.
 */
export async function presignPut(
  t: S3Target, key: string, seconds = 900,
  bind?: { contentType: string; contentLength: number },
): Promise<string> {
  const url = new URL(objectUrl(t, key));
  url.searchParams.set("X-Amz-Expires", String(Math.max(60, Math.min(seconds, 3600))));
  if (!bind) {
    const signed = await client(t).sign(url.toString(), { method: "PUT", aws: { signQuery: true } });
    return signed.url;
  }
  if (!Number.isSafeInteger(bind.contentLength) || bind.contentLength <= 0) {
    throw new Error("presignPut: contentLength must be a positive whole number of bytes");
  }
  // AwsV4Signer directly, with allHeaders: aws4fetch leaves content-type and
  // content-length out of the signature by default, which is the gap this closes.
  const signer = new AwsV4Signer({
    method: "PUT", url: url.toString(),
    headers: { "content-type": bind.contentType || "application/octet-stream", "content-length": String(bind.contentLength) },
    accessKeyId: t.accessKeyId, secretAccessKey: t.secretAccessKey,
    service: "s3", region: t.region, signQuery: true, allHeaders: true,
  });
  const signed = await signer.sign();
  return signed.url.toString();
}
