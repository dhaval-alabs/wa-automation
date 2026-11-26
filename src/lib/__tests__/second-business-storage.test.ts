// A second business must not be able to destroy, overfill or bypass the
// company's (or its own plan's) storage.
//
//   1. purgeTenant deleted files, the archive and backups BEFORE the SQL guard
//      checked the tenant was marked and due — a premature purge wiped a live
//      business's files and only then was refused.
//   2. deleteTenantFiles trusted any unprefixed path in a chat/campaign link, so
//      a business could plant a link to the company's older file and its own
//      purge deleted that file and its backup.
//   3. R2 browser uploads: the presigned URL bound neither size nor type, and
//      finishUpload read the whole staged object before checking its size.
//   4. storageUsedBytes answered 0 on a ledger error, so the storage allowance
//      failed open.
//   5. 0132: RLS on the last three tables; server-only SQL functions taken away
//      from anon/authenticated; confined-client functions keep authenticated.
//
// The fake database is unconfined (like the service client): it applies only
// the filters the code asks for. Each refusal is paired with a positive control.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const ACME = "22222222-2222-4222-8222-222222222222";
const ORIGIN = "https://proj.supabase.co";
const R2_BASE = "https://media.mindbird.ai";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const SB = (p: string) => `${ORIGIN}/storage/v1/object/public/wa-uploads/${p}`;

type Row = Record<string, unknown>;
type Res = { data: unknown; error: { message: string } | null };

const H = vi.hoisted(() => ({
  tables: new Map<string, Record<string, unknown>[]>(),
  tableError: new Set<string>(),
  rpc: {} as Record<string, (args: Record<string, unknown>) => { data: unknown; error: { message: string } | null }>,
  rpcCalls: [] as { fn: string; args: Record<string, unknown> }[],
  // storage (Supabase)
  removed: [] as string[],          // "bucket:path"
  uploaded: [] as string[],         // "bucket:path"
  lists: new Map<string, { name: string }[]>(),
  stagingInfo: new Map<string, number>(),
  downloads: [] as string[],
  // objectstore (R2 / B2)
  objDeletes: [] as { bucket: string; keys: string[] }[],
  r2Keys: [] as { bucket: string; key: string }[],
  heads: new Map<string, number>(),     // "bucket:key" -> size
  objects: new Map<string, Uint8Array>(),
  gets: [] as { bucket: string; key: string; maxBytes?: number }[],
  puts: [] as { bucket: string; key: string }[],
  audits: [] as { action: string; tenantId: string | null }[],
}));

vi.mock("../supabase", () => {
  const rows = (t: string) => { if (!H.tables.has(t)) H.tables.set(t, []); return H.tables.get(t)!; };
  function from(table: string) {
    const preds: ((r: Row) => boolean)[] = [];
    let range: [number, number] | null = null;
    const result = (): Res => {
      if (H.tableError.has(table)) return { data: null, error: { message: `${table} unreachable` } };
      let out = rows(table).filter(r => preds.every(p => p(r)));
      if (range) out = out.slice(range[0], range[1] + 1);
      return { data: out, error: null };
    };
    const b: Record<string, unknown> = {};
    Object.assign(b, {
      select: () => b,
      eq: (c: string, v: unknown) => { preds.push(r => r[c] === v); return b; },
      is: (c: string, v: unknown) => { preds.push(r => (r[c] ?? null) === v); return b; },
      not: (c: string) => { preds.push(r => r[c] !== null && r[c] !== undefined); return b; },
      order: () => b,
      range: (a: number, z: number) => { range = [a, z]; return b; },
      maybeSingle: async () => {
        const r = result();
        return r.error ? r : { data: (r.data as Row[])[0] ?? null, error: null };
      },
      then: (res: (v: Res) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej),
    });
    return b;
  }
  const storage = {
    getBucket: async () => ({ data: { id: "x" }, error: null }),
    createBucket: async () => ({ data: null, error: null }),
    from: (bucket: string) => ({
      upload: async (path: string) => { H.uploaded.push(`${bucket}:${path}`); return { error: null }; },
      getPublicUrl: (path: string) => ({ data: { publicUrl: `${ORIGIN}/storage/v1/object/public/${bucket}/${path}` } }),
      list: async (prefix: string) => ({ data: H.lists.get(prefix) ?? [], error: null }),
      remove: async (paths: string[]) => { H.removed.push(...paths.map(p => `${bucket}:${p}`)); return { data: [], error: null }; },
      info: async (path: string) => H.stagingInfo.has(path)
        ? { data: { size: H.stagingInfo.get(path) }, error: null }
        : { data: null, error: { message: "not found" } },
      download: async (path: string) => {
        H.downloads.push(path);
        const n = H.stagingInfo.get(path);
        return n === undefined ? { data: null, error: { message: "not found" } } : { data: new Blob([new Uint8Array(n)]), error: null };
      },
    }),
  };
  const client = {
    from,
    storage,
    rpc: async (fn: string, args: Record<string, unknown>) => {
      H.rpcCalls.push({ fn, args });
      const f = H.rpc[fn];
      return f ? f(args) : { data: null, error: { message: `function ${fn} does not exist` } };
    },
  };
  return { serviceDb: () => client, db: () => client };
});

vi.mock("../objectstore", async (orig) => {
  const real = await orig<typeof import("../objectstore")>();
  return {
    ...real,
    listKeys: async (t: { bucket: string }, prefix: string) =>
      H.r2Keys.filter(k => k.bucket === t.bucket && k.key.startsWith(prefix)).map(k => k.key),
    deleteObjects: async (t: { bucket: string }, keys: string[]) => { H.objDeletes.push({ bucket: t.bucket, keys: [...keys] }); },
    headObject: async (t: { bucket: string }, key: string) => {
      const n = H.heads.get(`${t.bucket}:${key}`);
      return n === undefined ? null : { size: n };
    },
    getObject: async (t: { bucket: string }, key: string, opts: { maxBytes?: number } = {}) => {
      H.gets.push({ bucket: t.bucket, key, maxBytes: opts.maxBytes });
      return H.objects.get(`${t.bucket}:${key}`) ?? null;
    },
    putObject: async (t: { bucket: string }, key: string) => { H.puts.push({ bucket: t.bucket, key }); },
  };
});

vi.mock("../tenantadmin", () => ({
  recordTenantAudit: async (_actor: string, action: string, tenantId: string | null) => { H.audits.push({ action, tenantId }); },
}));

const ENV = {
  NEXT_PUBLIC_SUPABASE_URL: ORIGIN,
  R2_ACCOUNT_ID: ACCOUNT, R2_ACCESS_KEY_ID: "test-id", R2_SECRET_ACCESS_KEY: "test-secret-value",
  R2_MEDIA_BUCKET: "m-media", R2_STAGING_BUCKET: "m-staging", R2_ARCHIVE_BUCKET: "m-archive",
  R2_PUBLIC_BASE_URL: R2_BASE,
  B2_KEY_ID: "k", B2_APPLICATION_KEY: "s", B2_BUCKET: "m-backup", B2_ENDPOINT: "https://s3.eu-central-003.backblazeb2.com",
};

/** The SQL guard of 0096, so the old code is refused too — after it has deleted. */
function sqlPurgeGuard(args: Record<string, unknown>) {
  const t = (H.tables.get("tenants") ?? []).find(r => r.id === args.p_tenant);
  if (args.p_tenant === COMPANY) return { data: null, error: { message: "refusing to purge the company tenant" } };
  if (!t) return { data: null, error: { message: "no such tenant" } };
  if (!t.deleted_at) return { data: null, error: { message: `tenant ${args.p_tenant} is not marked for deletion` } };
  const due = t.purge_after ? Date.parse(String(t.purge_after)) : NaN;
  if (!args.p_force && (!Number.isFinite(due) || due > Date.now())) return { data: null, error: { message: `tenant ${args.p_tenant} is not due for purge` } };
  return { data: [{ table_name: "wa_conv_messages", rows_deleted: 2 }], error: null };
}

function seedAcmeFiles() {
  H.tables.set("wa_media_files", [
    { tenant_id: ACME, path: `t/${ACME}/aaa/ledger.pdf`, backend: "supabase" },
    // A ledger row of ACME's whose path is not in ACME's folder: never trusted.
    { tenant_id: ACME, path: "file/company-ledgerless.pdf", backend: "supabase" },
    { tenant_id: COMPANY, path: `t/${COMPANY}/ccc/company.pdf`, backend: "supabase" },
  ]);
  H.tables.set("wa_conv_messages", [
    { tenant_id: ACME, media_url: SB(`t/${ACME}/bbb/chat.pdf`) },
    // Planted: the company's older unprefixed file.
    { tenant_id: ACME, media_url: SB("file/1700000000_company-brochure.pdf") },
    // Planted: traversal out of ACME's folder through encoded slashes.
    { tenant_id: ACME, media_url: SB(`t/${ACME}/..%2F..%2Ffile%2Fcompany.pdf`) },
    // Planted: another host carrying our bucket's path.
    { tenant_id: ACME, media_url: `https://evil.test/storage/v1/object/public/wa-uploads/file/company-2.pdf` },
    // Planted: the company's R2 key.
    { tenant_id: ACME, media_url: `${R2_BASE}/t/${COMPANY}/ddd/company.pdf` },
    { tenant_id: COMPANY, media_url: SB("file/company-own.pdf") },
  ]);
  H.tables.set("wa_campaigns", [
    { tenant_id: ACME, header_image_url: SB("image/1700000000_company-header.jpg") },
    { tenant_id: ACME, header_image_url: `${R2_BASE}/t/${ACME}/eee/header.jpg` },
  ]);
  H.lists.set(`t/${ACME}`, [{ name: "fff" }]);
  H.lists.set(`t/${ACME}/fff`, [{ name: "listed.pdf" }]);
  H.r2Keys.push({ bucket: "m-media", key: `t/${ACME}/ggg/r2.pdf` }, { bucket: "m-archive", key: `a/${ACME}/2026-11.bin` });
}

const ACME_SUPABASE = [`t/${ACME}/aaa/ledger.pdf`, `t/${ACME}/bbb/chat.pdf`, `t/${ACME}/fff/listed.pdf`].sort();
const ACME_R2 = [`t/${ACME}/eee/header.jpg`, `t/${ACME}/ggg/r2.pdf`].sort();

const removedFromSupabase = () => H.removed.filter(r => r.startsWith("wa-uploads:")).map(r => r.slice("wa-uploads:".length)).sort();
const deletedIn = (bucket: string) => H.objDeletes.filter(d => d.bucket === bucket).flatMap(d => d.keys).sort();
const anythingDeleted = () => H.removed.length + H.objDeletes.reduce((n, d) => n + d.keys.length, 0);

beforeEach(() => {
  H.tables.clear(); H.tableError.clear(); H.rpc = {}; H.rpcCalls.length = 0;
  H.removed.length = 0; H.uploaded.length = 0; H.lists.clear(); H.stagingInfo.clear(); H.downloads.length = 0;
  H.objDeletes.length = 0; H.r2Keys.length = 0; H.heads.clear(); H.objects.clear(); H.gets.length = 0; H.puts.length = 0;
  H.audits.length = 0;
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  vi.stubEnv("MEDIA_BACKEND", "");
  H.rpc.mindbird_purge_tenant = sqlPurgeGuard;
  H.rpc.media_usage_bytes = () => ({ data: 0, error: null });
  H.rpc.media_record = (a) => ({ data: [{ out_path: a.p_path, out_backend: a.p_backend, existed: false }], error: null });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const iso = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString();
const tenantRow = (deleted_at: string | null, purge_after: string | null) => H.tables.set("tenants", [{ id: ACME, deleted_at, purge_after }]);

// ── 1. The purge checks BEFORE it deletes ─────────────────────────────────────

describe("a purge that SQL would refuse deletes nothing first", () => {
  it("a live business (never marked) keeps every file, forced or not", async () => {
    seedAcmeFiles(); tenantRow(null, null);
    const { purgeTenant } = await import("../tenantdelete");
    await expect(purgeTenant(ACME, "owner@x.com")).rejects.toThrow(/not marked for deletion/);
    await expect(purgeTenant(ACME, "owner@x.com", true)).rejects.toThrow(/not marked for deletion/);
    expect(anythingDeleted()).toBe(0);
    expect(H.rpcCalls.filter(c => c.fn === "mindbird_purge_tenant")).toHaveLength(0);
    expect(H.audits).toHaveLength(0);
  });

  it("a business still inside its window keeps every file unless forced", async () => {
    seedAcmeFiles(); tenantRow(iso(-86_400_000), iso(10 * 86_400_000));
    const { purgeTenant } = await import("../tenantdelete");
    await expect(purgeTenant(ACME, "owner@x.com")).rejects.toThrow(/not due for purge/);
    expect(anythingDeleted()).toBe(0);
  });

  it("an unknown business, or a tenants table that cannot be read, deletes nothing", async () => {
    seedAcmeFiles();
    const { purgeTenant } = await import("../tenantdelete");
    await expect(purgeTenant(ACME, "owner@x.com", true)).rejects.toThrow(/no such tenant/);
    tenantRow(iso(-1000), iso(-1000)); H.tableError.add("tenants");
    await expect(purgeTenant(ACME, "owner@x.com", true)).rejects.toThrow(/nothing was deleted/);
    expect(anythingDeleted()).toBe(0);
  });

  it("the company is refused before anything is read", async () => {
    const { purgeTenant } = await import("../tenantdelete");
    await expect(purgeTenant(COMPANY, "owner@x.com", true)).rejects.toThrow(/cannot be deleted/);
    expect(H.rpcCalls).toHaveLength(0);
  });

  it("positive control: a marked, due purge deletes everything of THAT business — files, R2, archive, backups", async () => {
    seedAcmeFiles(); tenantRow(iso(-40 * 86_400_000), iso(-1000));
    const { purgeTenant } = await import("../tenantdelete");
    const report = await purgeTenant(ACME, "owner@x.com");
    expect(report.totalRows).toBe(2);
    expect(removedFromSupabase()).toEqual(ACME_SUPABASE);
    expect(deletedIn("m-media")).toEqual(ACME_R2);
    expect(deletedIn("m-archive")).toEqual([`a/${ACME}/2026-11.bin`]);
    expect(deletedIn("m-backup")).toEqual([...ACME_SUPABASE, ...ACME_R2].sort());
    expect(H.rpcCalls.find(c => c.fn === "mindbird_purge_tenant")?.args).toEqual({ p_tenant: ACME, p_force: false });
  });

  it("positive control: force skips the window (and only the window)", async () => {
    seedAcmeFiles(); tenantRow(iso(-86_400_000), iso(10 * 86_400_000));
    const { purgeTenant } = await import("../tenantdelete");
    await purgeTenant(ACME, "owner@x.com", true);
    expect(removedFromSupabase()).toEqual(ACME_SUPABASE);
    expect(H.rpcCalls.find(c => c.fn === "mindbird_purge_tenant")?.args.p_force).toBe(true);
  });
});

// ── 2. A business's purge never reaches the company's files ───────────────────

describe("deleting a business's files touches only its own folder", () => {
  it("planted links to the company's files are ignored, in Supabase, R2 and the backup", async () => {
    seedAcmeFiles();
    const { deleteTenantFiles } = await import("../mediastore");
    const n = await deleteTenantFiles(ACME);
    const everything = [...H.removed, ...H.objDeletes.flatMap(d => d.keys)];
    expect(everything.some(p => /company/.test(p))).toBe(false);
    expect(everything.every(p => p.replace(/^wa-uploads:/, "").startsWith(`t/${ACME}/`) || p.startsWith(`a/${ACME}/`))).toBe(true);
    // Positive control: every one of ACME's own files still goes.
    expect(removedFromSupabase()).toEqual(ACME_SUPABASE);
    expect(deletedIn("m-media")).toEqual(ACME_R2);
    expect(n).toBe(ACME_SUPABASE.length + ACME_R2.length);
  });

  it("only this deployment's Supabase origin counts as our link", async () => {
    const { bucketPathOf } = await import("../mediastore");
    expect(bucketPathOf(SB("t/x/y/a.pdf"))).toBe("t/x/y/a.pdf");
    expect(bucketPathOf("https://evil.test/storage/v1/object/public/wa-uploads/file/a.pdf")).toBeNull();
    expect(bucketPathOf("https://proj.supabase.co.evil.test/storage/v1/object/public/wa-uploads/file/a.pdf")).toBeNull();
    expect(bucketPathOf(`${ORIGIN}/elsewhere/wa-uploads/file/a.pdf`)).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    expect(bucketPathOf(SB("t/x/y/a.pdf"))).toBeNull();
  });

  it("paths that climb, start at the root or carry '.' segments are refused", async () => {
    const { bucketPathOf, r2PathOf, safeObjectPath } = await import("../mediastore");
    expect(bucketPathOf(SB("t/A/..%2F..%2Ffile%2Fx.pdf"))).toBeNull();
    expect(bucketPathOf(SB("%2Ffile%2Fx.pdf"))).toBeNull();
    expect(r2PathOf(`${R2_BASE}/t/A/..%2Fx.pdf`, R2_BASE)).toBeNull();
    expect(r2PathOf(`${R2_BASE}/t/A/../x.pdf`, R2_BASE)).toBeNull();
    for (const bad of ["../x", "/t/a", "t/./a", "t//a", "t/a/..", "t\\a"]) expect(safeObjectPath(bad), bad).toBeNull();
    expect(safeObjectPath(`t/${ACME}/sha/a b.pdf`)).toBe(`t/${ACME}/sha/a b.pdf`);
  });
});

// ── 3. Browser uploads through R2 ─────────────────────────────────────────────

const STAGE_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const stagePath = `${ACME}/${STAGE_ID}/brochure.pdf`;

describe("the presigned R2 upload binds size and type", () => {
  const t = { endpoint: `https://${ACCOUNT}.r2.cloudflarestorage.com`, region: "auto", bucket: "m-staging", accessKeyId: "AKIDTEST", secretAccessKey: "super-secret" };

  it("signs content-length and content-type, so R2 refuses any other body", async () => {
    const { presignPut } = await import("../objectstore");
    const a = new URL(await presignPut(t, "k/x.pdf", 900, { contentType: "application/pdf", contentLength: 1234 }));
    expect(a.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host");
    expect(a.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(a.toString()).not.toContain("super-secret");
    // A different size or type is a different signature: the URL is for these bytes only.
    const b = new URL(await presignPut(t, "k/x.pdf", 900, { contentType: "application/pdf", contentLength: 1235 }));
    const c = new URL(await presignPut(t, "k/x.pdf", 900, { contentType: "text/html", contentLength: 1234 }));
    expect(new Set([a, b, c].map(u => u.searchParams.get("X-Amz-Signature"))).size).toBe(3);
  });

  it("prepareUpload hands the browser a URL bound to the declared size and type", async () => {
    vi.stubEnv("MEDIA_BACKEND", "r2");
    const { prepareUpload } = await import("../mediastore");
    const r = await prepareUpload({ name: "brochure.pdf", type: "application/pdf", size: 4321, sha256: "a".repeat(64) }, ACME);
    expect(r.kind).toBe("upload");
    if (r.kind !== "upload") return;
    const u = new URL(r.uploadUrl);
    expect(u.hostname).toBe(`${ACCOUNT}.r2.cloudflarestorage.com`);
    expect(u.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host");
    expect(r.uploadHeaders).toEqual({ "Content-Type": "application/pdf" });
  });
});

describe("finishing an upload checks the staged size before reading it", () => {
  it("an oversized staged object is refused without being downloaded", async () => {
    vi.stubEnv("MEDIA_BACKEND", "r2");
    H.heads.set(`m-staging:${stagePath}`, 40 * 1024 * 1024);   // over the 25 MB document limit
    const { finishUpload, UploadRefused } = await import("../mediastore");
    const p = finishUpload({ stagingPath: stagePath, name: "brochure.pdf", type: "application/pdf" }, ACME);
    await expect(p).rejects.toBeInstanceOf(UploadRefused);
    expect(H.gets).toHaveLength(0);
    expect(H.puts).toHaveLength(0);
    expect(deletedIn("m-staging")).toEqual([stagePath]);   // staged copy still cleared
  });

  it("over the plan's storage allowance is refused before the download too", async () => {
    vi.stubEnv("MEDIA_BACKEND", "r2");
    H.heads.set(`m-staging:${stagePath}`, 1000);
    H.rpc.media_usage_bytes = () => ({ data: 10 * 1024 ** 4, error: null });   // 10 TB used
    const { finishUpload } = await import("../mediastore");
    await expect(finishUpload({ stagingPath: stagePath, name: "brochure.pdf", type: "application/pdf" }, ACME)).rejects.toThrow(/storage is full/i);
    expect(H.gets).toHaveLength(0);
  });

  it("a body that differs from the checked size is refused", async () => {
    vi.stubEnv("MEDIA_BACKEND", "r2");
    H.heads.set(`m-staging:${stagePath}`, 3);
    H.objects.set(`m-staging:${stagePath}`, new Uint8Array([1, 2, 3, 4]));
    const { finishUpload } = await import("../mediastore");
    await expect(finishUpload({ stagingPath: stagePath, name: "brochure.pdf", type: "application/pdf" }, ACME)).rejects.toThrow(/changed during upload/);
    expect(H.puts).toHaveLength(0);
  });

  it("positive control: a normal upload reads exactly its size and is stored under the business's folder", async () => {
    vi.stubEnv("MEDIA_BACKEND", "r2");
    const bytes = new Uint8Array([37, 80, 68, 70]);
    H.heads.set(`m-staging:${stagePath}`, bytes.byteLength);
    H.objects.set(`m-staging:${stagePath}`, bytes);
    const { finishUpload, fingerprint } = await import("../mediastore");
    const url = await finishUpload({ stagingPath: stagePath, name: "brochure.pdf", type: "application/pdf", sha256: fingerprint(bytes) }, ACME);
    expect(H.gets).toEqual([{ bucket: "m-staging", key: stagePath, maxBytes: 4 }]);
    expect(url.startsWith(`${R2_BASE}/t/${ACME}/${fingerprint(bytes)}/`)).toBe(true);
    expect(H.puts.map(p => p.bucket)).toEqual(["m-media"]);
  });

  it("Supabase staging: size from info() first; oversized is never downloaded", async () => {
    H.stagingInfo.set(stagePath, 40 * 1024 * 1024);
    const { finishUpload } = await import("../mediastore");
    await expect(finishUpload({ stagingPath: stagePath, name: "brochure.pdf", type: "application/pdf" }, ACME)).rejects.toThrow(/limit/);
    expect(H.downloads).toHaveLength(0);
  });
});

describe("getObject caps what it reads", () => {
  const t = { endpoint: `https://${ACCOUNT}.r2.cloudflarestorage.com`, region: "auto", bucket: "b", accessKeyId: "a", secretAccessKey: "s" };
  it("refuses a declared size over the cap, and a stream that runs past it", async () => {
    const real = await vi.importActual<typeof import("../objectstore")>("../objectstore");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(10), { status: 200, headers: { "content-length": "10" } })));
    await expect(real.getObject(t, "k", { maxBytes: 5 })).rejects.toThrow(/larger than 5 bytes/);
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(4)); c.enqueue(new Uint8Array(4)); c.close(); } });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(stream, { status: 200 })));
    await expect(real.getObject(t, "k", { maxBytes: 5 })).rejects.toThrow(/larger than 5 bytes/);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })));
    expect(await real.getObject(t, "k", { maxBytes: 3 })).toEqual(new Uint8Array([1, 2, 3]));
  });
});

// ── 4. The storage allowance fails closed ────────────────────────────────────

const pdf = () => new File([new Uint8Array([37, 80, 68, 70, 45])], "brochure.pdf", { type: "application/pdf" });

describe("an unreadable storage ledger refuses uploads instead of allowing them", () => {
  it("portal upload is refused with a retryable message, and nothing is stored", async () => {
    H.rpc.media_usage_bytes = () => ({ data: null, error: { message: "timeout" } });
    const { uploadPublic, STORAGE_CHECK_UNAVAILABLE } = await import("../mediastore");
    await expect(uploadPublic(pdf(), ACME)).rejects.toThrow(STORAGE_CHECK_UNAVAILABLE);
    expect(STORAGE_CHECK_UNAVAILABLE).toMatch(/try again/i);
    expect(H.uploaded).toHaveLength(0);
  });

  it("browser upload (sign step) is refused the same way", async () => {
    H.rpc.media_usage_bytes = () => ({ data: null, error: { message: "timeout" } });
    const { prepareUpload, STORAGE_CHECK_UNAVAILABLE } = await import("../mediastore");
    await expect(prepareUpload({ name: "b.pdf", type: "application/pdf", size: 5, sha256: "a".repeat(64) }, ACME)).rejects.toThrow(STORAGE_CHECK_UNAVAILABLE);
  });

  it("the strict reader throws; the display reader still shows 0", async () => {
    H.rpc.media_usage_bytes = () => ({ data: null, error: { message: "timeout" } });
    const { storageUsedBytes, storageUsedBytesStrict, StorageUsageUnavailable } = await import("../planlimits");
    await expect(storageUsedBytesStrict(ACME)).rejects.toBeInstanceOf(StorageUsageUnavailable);
    expect(await storageUsedBytes(ACME)).toBe(0);
  });

  it("positive control: with the ledger readable, a normal upload is stored in the business's folder", async () => {
    const { uploadPublic } = await import("../mediastore");
    const url = await uploadPublic(pdf(), ACME);
    expect(url.startsWith(SB(`t/${ACME}/`))).toBe(true);
    expect(H.uploaded).toHaveLength(1);
  });

  it("positive control: the company (no allowance) uploads without the ledger being read", async () => {
    H.rpc.media_usage_bytes = () => ({ data: null, error: { message: "timeout" } });
    const { uploadPublic } = await import("../mediastore");
    await expect(uploadPublic(pdf(), COMPANY)).resolves.toContain(`t/${COMPANY}/`);
    expect(H.rpcCalls.filter(c => c.fn === "media_usage_bytes")).toHaveLength(0);
  });
});

// ── 5. Migration 0132 ────────────────────────────────────────────────────────

describe("0132 closes RLS and function grants without breaking the confined client", () => {
  const root = process.cwd();
  const sql = () => readFileSync(join(root, "supabase/migrations/0132_rls_and_grants.sql"), "utf8");
  const code = () => sql().split("\n").filter(l => !l.trim().startsWith("--")).join("\n");
  const list = (name: string) => {
    const m = new RegExp(`${name} text\\[\\] := array\\[([\\s\\S]*?)\\];`).exec(code());
    return [...(m?.[1] ?? "").matchAll(/'([a-z_0-9]+)'/g)].map(x => x[1]);
  };

  it("enables RLS on the three tables that had none", () => {
    for (const t of ["wa_user_2fa", "wa_rate_limits", "wa_addons"]) {
      expect(code()).toMatch(new RegExp(`alter table if exists public\\.${t}\\s+enable row level security;`));
    }
  });

  it("takes the server-only functions away from public, anon AND authenticated", () => {
    const server = list("server_only");
    for (const f of ["rate_limit_hit", "ai_usage_hit", "mindbird_purge_tenant", "mindbird_tenant_id_gaps"]) expect(server).toContain(f);
    const loop = code().slice(code().indexOf("any(server_only)"), code().indexOf("any(confined)"));
    expect(loop).toContain("revoke all on function %s from public");
    expect(loop).toContain("revoke all on function %s from anon");
    expect(loop).toContain("revoke all on function %s from authenticated");
    expect(loop).toContain("grant execute on function %s to service_role");
  });

  it("every function the confined client (db()) calls keeps authenticated, and only anon/public lose it", () => {
    // Read the callers from the source, so a new db().rpc(...) is caught here.
    const src = (p: string) => readFileSync(join(root, p), "utf8");
    const viaDb = new Set<string>();
    const walk = (dir: string) => {
      for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) { if (e.name !== "__tests__" && e.name !== "node_modules") walk(rel); continue; }
        if (!/\.tsx?$/.test(e.name)) continue;
        const s = src(rel);
        for (const m of s.matchAll(/\bdb\(\)\.rpc\(\s*"([a-z_0-9]+)"/g)) viaDb.add(m[1]);
        for (const m of s.matchAll(/otpRpc\(\s*db\(\),\s*"([a-z_0-9]+)"/g)) viaDb.add(m[1]);
        if (/\bdb\(\)\.rpc\(o\.rpc/.test(s)) for (const m of s.matchAll(/\b(?:rpc|legacyRpc): "([a-z_0-9]+)"/g)) viaDb.add(m[1]);
      }
    };
    walk("src");
    expect(viaDb.size).toBeGreaterThan(8);
    const confined = list("confined"), server = list("server_only");
    for (const f of viaDb) {
      expect(confined, `${f} is called through db() but is not kept for authenticated`).toContain(f);
      expect(server, `${f} is called through db() but would lose authenticated`).not.toContain(f);
    }
    const loop = code().slice(code().indexOf("any(confined)"));
    expect(loop).toContain("revoke all on function %s from anon");
    expect(loop).toContain("grant execute on function %s to authenticated");
    expect(loop).not.toContain("from authenticated");
  });

  it("covers every overload by name (0059 and 0131 otp_* signatures) and changes no data", () => {
    expect(code()).toContain("p.proname = any(server_only)");
    expect(code()).toContain("p.proname = any(confined)");
    expect(code()).toMatch(/oid::regprocedure/);
    expect(code()).not.toMatch(/\b(insert into|update \w+ set|delete from|truncate|drop table|drop function)\b/i);
  });
});
