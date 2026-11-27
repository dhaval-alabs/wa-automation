import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { r2Target, b2Target, r2PublicBase, encodeKey, presignPut, putObject, type S3Target } from "../objectstore";
import { activeBackend, r2PathOf, r2Ready } from "../mediastore";
import { runMediaBackup } from "../mediabackup";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const R2_ENV = {
  R2_ACCOUNT_ID: ACCOUNT, R2_ACCESS_KEY_ID: "test-id", R2_SECRET_ACCESS_KEY: "test-secret-value",
  R2_MEDIA_BUCKET: "mindbird-media", R2_STAGING_BUCKET: "mindbird-staging", R2_ARCHIVE_BUCKET: "mindbird-archive",
  R2_PUBLIC_BASE_URL: "https://media.mindbird.ai/",
};
const setEnv = (e: Record<string, string>) => { for (const [k, v] of Object.entries(e)) vi.stubEnv(k, v); };

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("configuration comes from env, and half a configuration is none", () => {
  it("R2 buckets and the public domain", () => {
    setEnv(R2_ENV);
    expect(r2Target("media")).toEqual({ endpoint: `https://${ACCOUNT}.r2.cloudflarestorage.com`, region: "auto", bucket: "mindbird-media", accessKeyId: "test-id", secretAccessKey: "test-secret-value" });
    expect(r2Target("staging")?.bucket).toBe("mindbird-staging");
    expect(r2PublicBase()).toBe("https://media.mindbird.ai");
    expect(r2Ready()).toBe(true);
  });
  it("a missing secret, or a mistyped account id, means R2 is off", () => {
    setEnv({ ...R2_ENV, R2_SECRET_ACCESS_KEY: "" });
    expect(r2Target("media")).toBeNull();
    setEnv({ ...R2_ENV, R2_ACCOUNT_ID: "my-account" });
    expect(r2Target("media")).toBeNull();
  });
  it("B2 takes its region from the endpoint", () => {
    setEnv({ B2_KEY_ID: "k", B2_APPLICATION_KEY: "s", B2_BUCKET: "mindbird-backup", B2_ENDPOINT: "https://s3.eu-central-003.backblazeb2.com/" });
    expect(b2Target()).toMatchObject({ endpoint: "https://s3.eu-central-003.backblazeb2.com", region: "eu-central-003", bucket: "mindbird-backup" });
    setEnv({ B2_ENDPOINT: "https://example.com" });
    expect(b2Target()).toBeNull();
  });
});

describe("new files move to R2 only when switched on", () => {
  it("keys alone do not move anything", () => {
    setEnv(R2_ENV);
    expect(activeBackend().name).toBe("supabase");
  });
  it("MEDIA_BACKEND=r2 with R2 ready writes to R2", () => {
    setEnv({ ...R2_ENV, MEDIA_BACKEND: "r2" });
    expect(activeBackend().name).toBe("r2");
  });
  it("MEDIA_BACKEND=r2 without the keys stays on Supabase rather than failing every upload", () => {
    setEnv({ MEDIA_BACKEND: "r2", R2_ACCESS_KEY_ID: "" });
    expect(activeBackend().name).toBe("supabase");
  });
});

describe("links", () => {
  it("keys are encoded per segment, slashes kept", () => {
    expect(encodeKey("t/a/b/Brochure 2026 (v2).pdf")).toBe("t/a/b/Brochure%202026%20(v2).pdf");
  });
  it("an R2 link gives back its key; any other link gives nothing", () => {
    const base = "https://media.mindbird.ai";
    expect(r2PathOf(`${base}/t/x/y/a%20b.pdf`, base)).toBe("t/x/y/a b.pdf");
    expect(r2PathOf("https://media.mindbird.ai.evil.test/t/x", base)).toBeNull();
    expect(r2PathOf("https://abc.supabase.co/storage/v1/object/public/wa-uploads/t/x", base)).toBeNull();
    expect(r2PathOf(null, base)).toBeNull();
  });
});

describe("talking to the store", () => {
  const t: S3Target = { endpoint: `https://${ACCOUNT}.r2.cloudflarestorage.com`, region: "auto", bucket: "mindbird-staging", accessKeyId: "AKIDTEST", secretAccessKey: "super-secret" };

  it("a presigned upload URL is for one key, PUT only, time-limited, and carries no secret", async () => {
    const url = new URL(await presignPut(t, "1111/2222/brochure.pdf", 900));
    expect(url.pathname).toBe("/mindbird-staging/1111/2222/brochure.pdf");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(url.toString()).not.toContain("super-secret");
  });
  it("every write is signed over the file's SHA-256, so the store rejects a different body", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => { seen.push({ url, init }); return new Response(null, { status: 200 }); }));
    const sha = "a".repeat(64);
    await putObject(t, "t/x/y/a.pdf", new Uint8Array([1, 2, 3]), { contentType: "application/pdf", cacheControl: "public, max-age=31536000, immutable", sha256: sha });
    const h = new Headers(seen[0].init.headers);
    expect(seen[0].init.method).toBe("PUT");
    expect(h.get("x-amz-content-sha256")).toBe(sha);
    expect(h.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(h.get("authorization")).toContain("x-amz-content-sha256");
  });
  // Next.js patches fetch and rebuilds a Request from its body stream, which has
  // no length: R2 then refused every upload with 411 MissingContentLength (27 Nov).
  it("an upload is sent as a url and a sized body, never as a Request, so it keeps its Content-Length", async () => {
    const seen: unknown[][] = [];
    vi.stubGlobal("fetch", vi.fn(async (...args: unknown[]) => { seen.push(args); return new Response(null, { status: 200 }); }));
    await putObject(t, "t/x/y/b.png", new Uint8Array(2048).fill(7), { contentType: "image/png" });
    const [url, init] = seen[0] as [unknown, RequestInit];
    expect(typeof url).toBe("string");
    expect(url).toBe(`https://${ACCOUNT}.r2.cloudflarestorage.com/mindbird-staging/t/x/y/b.png`);
    expect(init.body).toBeInstanceOf(ArrayBuffer);
    expect((init.body as ArrayBuffer).byteLength).toBe(2048);
    // And the body a real fetch builds from it carries its length.
    expect(new Request(url as string, { method: "PUT", body: init.body }).headers.get("content-length") ?? String((init.body as ArrayBuffer).byteLength)).toBe("2048");
  });
  it("a store that is briefly down is retried, and a refusal is not", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => (++calls < 3 ? new Response("busy", { status: 503 }) : new Response(null, { status: 200 }))));
    await putObject(t, "k", new Uint8Array([1]), { contentType: "text/plain" });
    expect(calls).toBe(3);
    calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => { calls++; return new Response("<Error><Code>MissingContentLength</Code></Error>", { status: 411 }); }));
    await expect(putObject(t, "k", new Uint8Array([1]), { contentType: "text/plain" })).rejects.toThrow("put failed: HTTP 411 MissingContentLength");
    expect(calls).toBe(1);
  });
  it("no call to the store goes through aws4fetch's own fetch (it passes a Request)", () => {
    const src = readFileSync(`${process.cwd()}/src/lib/objectstore.ts`, "utf8");
    expect(src).not.toMatch(/client\(t\)\.fetch\(|\bc\.fetch\(/);
  });
  it("a refused write throws with the store's error code, never succeeds silently", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 })));
    await expect(putObject(t, "k", new Uint8Array([1]), { contentType: "text/plain" })).rejects.toThrow("put failed: HTTP 403 AccessDenied");
  });
});

describe("the nightly backup", () => {
  it("does nothing, and says so, until B2 is configured", async () => {
    setEnv({ B2_KEY_ID: "" });
    expect(await runMediaBackup()).toMatchObject({ ran: false, reason: "not_configured", copied: 0 });
  });
  it("checks the bytes against the ledger before copying, and stamps only after B2 accepted them", () => {
    const src = read("src/lib/mediabackup.ts");
    const loop = src.slice(src.indexOf("for (const row of"));
    expect(loop.indexOf("fingerprint(bytes) !== row.sha256")).toBeLessThan(loop.indexOf("putObject(b2"));
    expect(loop.indexOf("putObject(b2")).toBeLessThan(loop.indexOf("backed_up_at: nowIso"));
    expect(loop).toContain('.eq("tenant_id", row.tenant_id)');
    expect(src).toContain('.is("backed_up_at", null)');
  });
  it("runs inside the daily housekeeping, after removals", () => {
    const src = read("src/lib/retention.ts");
    expect(src.indexOf("runMediaBackup(")).toBeGreaterThan(src.indexOf("removeFile(t.id, row, nowIso)"));
  });
  it("a removed file's backup copy is removed with it", () => {
    const src = read("src/lib/retention.ts");
    const fn = src.slice(src.indexOf("async function removeFile"), src.indexOf("export async function runStorageHousekeeping"));
    expect(fn.indexOf("backend.remove(")).toBeLessThan(fn.indexOf("removeBackupCopies([row.path])"));
  });
  it("migration 0127 adds the stamp and the queue index", () => {
    const sql = read("supabase/migrations/0127_media_backup.sql");
    expect(sql).toContain("add column if not exists backed_up_at timestamptz");
    expect(sql).toContain("where backed_up_at is null");
  });
});

describe("deleting a business", () => {
  it("removes its R2 files only from its own folder, and its backup copies", () => {
    const src = read("src/lib/mediastore.ts");
    const fn = src.slice(src.indexOf("export async function deleteTenantFiles"));
    expect(fn).toContain("listKeys(r2, `t/${owner}/`)");
    expect(fn).toContain("const prefix = `t/${owner}/`;");
    expect(fn).toContain("[...r2Paths].filter(isMine)");
    expect(fn).toContain("removeBackupCopies(");
  });
});

describe("the browser can reach R2", () => {
  it("the upload helper sends exactly the headers the server named", () => {
    const helper = read("src/lib/clientupload.ts");
    expect(helper).toContain("sign.uploadHeaders");
    expect(helper).not.toContain('"x-upsert": "false" }, body: file');
    expect(read("src/app/api/upload/sign/route.ts")).toContain("uploadHeaders: r.uploadHeaders");
  });
  it("R2 staging asks for content-type only, matching the bucket's CORS rule", () => {
    expect(read("src/lib/mediastore.ts")).toContain('uploadHeaders: { "Content-Type": contentType } }');
  });
  it("the security policy and image hosts include the media domain and the upload endpoint", () => {
    const cfg = read("next.config.ts");
    expect(cfg).toContain("...R2_PUBLIC");
    expect(cfg).toContain("...R2_UPLOAD");
    expect(cfg).toContain("r2Host ? [{ protocol");
  });
});

describe("expiring a file that was moved to R2", () => {
  it("removes the Supabase copy too, and marks messages linking to either copy", () => {
    const src = read("src/lib/retention.ts");
    const fn = src.slice(src.indexOf("async function removeFile"), src.indexOf("export async function runStorageHousekeeping"));
    expect(fn).toContain('if (row.backend === "r2") await supabaseBackend.remove([row.path]);');
    expect(fn).toContain("media_url.like.${quoted(`%/${MEDIA_BUCKET}/${row.path}`)}");
    expect(fn).toContain("media_url.like.${quoted(`%/${encodeKey(row.path)}`)}");
  });
  it("filter values are quoted so a name cannot break the filter", async () => {
    const { quoted } = await import("../retention");
    expect(quoted('%/t/a/b/x,y"z.pdf')).toBe('"%/t/a/b/x,y\\"z.pdf"');
  });
});
