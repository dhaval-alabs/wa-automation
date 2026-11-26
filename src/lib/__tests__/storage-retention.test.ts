import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { cutoffsFor, monthsAgo } from "../retention";
import { effectiveLimits } from "../planlimits";
import { stagingPathBelongs, bucketPathOf, UNASSIGNED } from "../mediastore";
import { COMPANY_TENANT_ID } from "../tenant";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const T = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-11-19T00:00:00Z");
const plan = { tier: "inbox", storage_gb: 5, max_photo_mb: 5, max_file_mb: 5, file_retention_months: 12, fast_search_months: 12, voice_retention_days: 90 };

describe("retention cut-offs", () => {
  it("12 months is calendar months, not 360 days", () => {
    expect(monthsAgo(NOW, 12).toISOString()).toBe("2025-11-19T00:00:00.000Z");
  });
  it("files after 12 months, voice notes after 90 days", () => {
    const c = cutoffsFor(effectiveLimits({ tenantId: T, plan }), NOW)!;
    expect(c.files!.toISOString()).toBe("2025-11-19T00:00:00.000Z");
    expect(c.voice!.toISOString()).toBe(new Date(NOW - 90 * 86_400_000).toISOString());
  });
  it("Extended history moves the file cut-off to 24 months; voice still follows its own days", () => {
    const l = effectiveLimits({ tenantId: T, plan, addons: [{ kind: "history", storage_gb: null, history_months: 12, plan_tier: "inbox", quantity: 1, starts_at: null, ends_at: null }] });
    const c = cutoffsFor(l, NOW)!;
    expect(c.files!.toISOString()).toBe("2024-11-19T00:00:00.000Z");
    expect(c.voice!.getTime()).toBe(NOW - 90 * 86_400_000);
  });
  it("a voice note never outlives the file retention", () => {
    const c = cutoffsFor(effectiveLimits({ tenantId: T, plan: { ...plan, voice_retention_days: 900 } }), NOW)!;
    expect(c.voice!.toISOString()).toBe(c.files!.toISOString());
  });
  it("our own company account: nothing expires", () => {
    expect(cutoffsFor(effectiveLimits({ tenantId: COMPANY_TENANT_ID, plan: null }), NOW)).toBeNull();
  });
});

describe("the housekeeping job", () => {
  const src = read("src/lib/retention.ts");
  it("only removes chat files, never portal uploads", () => {
    expect(src.match(/\.eq\("source", "chat"\)/g)?.length).toBe(2);
  });
  it("deletes the file BEFORE marking messages, and marks nothing if the delete fails", () => {
    const fn = src.slice(src.indexOf("async function removeFile"), src.indexOf("export async function runStorageHousekeeping"));
    expect(fn.indexOf("backend.remove(")).toBeLessThan(fn.indexOf('from("wa_conv_messages")'));
    expect(fn).toContain("catch { return null; }");
    expect(fn).toContain("media_removed_at: nowIso");
    expect(fn).toContain('.eq("tenant_id", tenantId)');
  });
  it("runs once a day, stamped before the work, and is bounded", () => {
    expect(src).toMatch(/await setPlatformSetting\(LAST_RUN_KEY[\s\S]*report\.ran = true/);
    expect(src).toContain("const MAX_FILES_PER_RUN = 500;");
    expect(src).toContain("timeLeft()");
  });
  it("database rules: send records 180 days, AI cache 30, OTP 7 after last send, flow sessions 90", () => {
    expect(src).toContain("export const SEND_LOG_KEEP_DAYS = 180;");
    expect(src).toContain("export const AI_CACHE_KEEP_DAYS = 30;");
    expect(src).toContain("export const OTP_KEEP_DAYS = 7;");
    expect(src).toContain("export const FLOW_SESSION_KEEP_DAYS = 90;");
    expect(src).toContain('from("wa_otp_codes").delete().lt("last_sent_at"');
  });
  it("is wired into the cron once, outside the per-business passes", () => {
    const cron = read("src/app/api/cron/process-queue/route.ts");
    expect(cron.match(/runStorageHousekeeping\(/g)?.length).toBe(1);
    expect(cron.indexOf("runStorageHousekeeping(")).toBeGreaterThan(cron.indexOf("await pruneEphemeral()"));
  });
});

describe("migration 0125", () => {
  const sql = read("supabase/migrations/0125_retention.sql");
  it("rolls send records into daily totals with the same counting as analytics, in one statement", () => {
    expect(sql).toContain("delete from wa_send_log where sent_at < p_before");
    expect(sql).toContain("filter (where status in ('sent', 'delivered', 'read'))");
    expect(sql).toContain("filter (where status in ('delivered', 'read'))");
    expect(sql).toContain("(sent_at at time zone 'Asia/Kolkata')::date");
  });
  it("server-only functions, and one media_record signature", () => {
    expect(sql).toContain("drop function if exists media_record(uuid, text, text, text, bigint, text);");
    expect(sql).toContain("revoke all on function send_log_rollup(timestamptz) from public, anon, authenticated");
    expect(sql).toContain("revoke all on function media_record(uuid, text, text, text, bigint, text, text) from public, anon, authenticated");
  });
  it("old top-level uploads become assets, never auto-removed", () => {
    expect(sql).toContain("update wa_media_files set source = 'upload'");
  });
  it("a portal upload of chat bytes is promoted to an asset, never the reverse", () => {
    expect(sql).toContain("source = case when p_source = 'upload' then 'upload' else source end");
  });
  it("keeps the contacts index the audience filter needs, in its smaller form", () => {
    expect(sql).toContain("using gin (attributes jsonb_path_ops)");
    expect(read("src/lib/audience.ts")).toContain('q.contains("attributes"');
  });
});

describe("browser uploads", () => {
  it("staged paths belong to one business and cannot climb out", () => {
    const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
    expect(stagingPathBelongs(`${T}/${id}/brochure.pdf`, T)).toBe(true);
    expect(stagingPathBelongs(`${T}/${id}/brochure.pdf`, "22222222-2222-4222-8222-222222222222")).toBe(false);
    expect(stagingPathBelongs(`${T}/../x/brochure.pdf`, T)).toBe(false);
    expect(stagingPathBelongs(`${T}/${id}/a/b.pdf`, T)).toBe(false);
    expect(stagingPathBelongs(`${UNASSIGNED}/${id}/x.pdf`, null)).toBe(true);
  });
  it("the browser writes only to PRIVATE staging; the server checks the real bytes before storing", () => {
    const src = read("src/lib/mediastore.ts");
    expect(src).toContain('createBucket(STAGING_BUCKET, { public: false');
    const fin = src.slice(src.indexOf("export async function finishUpload"));
    for (const s of ["stagingPathBelongs(", "uploadProblem({ type: input.type, size: data.byteLength", "uploadLimitProblem(", "fingerprint(data) !== input.sha256", "storedContentType(input.type)", "staged.remove("]) expect(fin).toContain(s);
  });
  it("routes are admin-only and take the business from the session", () => {
    for (const r of ["src/app/api/upload/sign/route.ts", "src/app/api/upload/complete/route.ts"]) {
      const src = read(r);
      expect(src).toContain("scoped(");
      expect(src).toContain("requireAdmin()");
      expect(src).not.toMatch(/tenantId|tenant_id/);
    }
  });
  it("the client helper imports nothing from the server and no portal screen posts files to a function any more", () => {
    const helper = read("src/lib/clientupload.ts");
    expect(helper).not.toMatch(/^import /m);
    expect(read("src/app/admin/page.tsx")).not.toContain('fetch("/api/upload", { method: "POST", body: fd }');
    expect(read("src/app/admin/flows/[id]/page.tsx")).not.toContain('fetch("/api/upload"');
    expect(read("src/app/admin/page.tsx")).toContain('uploadFile(file, "chat")');
  });
});

describe("deleting a business deletes its files", () => {
  it("finds paths in our links only", () => {
    const origin = "https://x.supabase.co";
    expect(bucketPathOf("https://x.supabase.co/storage/v1/object/public/wa-uploads/file/1_a.pdf", origin)).toBe("file/1_a.pdf");
    expect(bucketPathOf("https://elsewhere.test/a.pdf", origin)).toBeNull();
    // Another host carrying our bucket's path is not our link (0132-era fix).
    expect(bucketPathOf("https://elsewhere.test/storage/v1/object/public/wa-uploads/file/1_a.pdf", origin)).toBeNull();
    expect(bucketPathOf(null, origin)).toBeNull();
  });
  it("files go before the rows, and never another business's folder", () => {
    const del = read("src/lib/tenantdelete.ts");
    expect(del.indexOf("await deleteTenantFiles(tenantId)")).toBeLessThan(del.indexOf('rpc("mindbird_purge_tenant"'));
    expect(del.indexOf("guardCompany(tenantId)")).toBeLessThan(del.indexOf("await deleteTenantFiles(tenantId)"));
    const src = read("src/lib/mediastore.ts");
    // Only this business's own folder: an unprefixed path from a link is never deleted.
    expect(src).toContain("const isMine = (p: string) => p.startsWith(prefix) && safeObjectPath(p) === p;");
    expect(src).not.toContain('!p.startsWith("t/") || p.startsWith(`t/${owner}/`)');
  });
});

describe("what the business sees", () => {
  const page = read("src/app/admin/page.tsx");
  it("Settings has a Files and storage section for admins", () => {
    expect(page).toContain('{ key: "storage", label: "Files and storage", adminOnly: true }');
    expect(page).toContain('{section === "storage" && isAdmin && <StorageCard />}');
  });
  it("admins see a storage warning at 80% and when full, on every screen", () => {
    expect(page).toContain("{isAdmin && <StorageNotice />}");
    expect(page).toMatch(/if \(!s \|\| s\.level === "ok"\) return null;/);
  });
  it("Live Chat says when a file was removed instead of showing a dead link", () => {
    expect(page).toContain("under your plan&apos;s file retention.");
    expect(read("src/lib/store.ts")).toContain("media_removed_at");
  });
  it("analytics adds the daily totals for old dates", () => {
    const store = read("src/lib/store.ts");
    expect(store).toContain('from("wa_send_daily")');
    expect(store).toMatch(/for \(const d of dailyRows\)/);
  });
});

describe("owner board", () => {
  const route = read("src/app/api/owner/tenants/[id]/addons/route.ts");
  it("add-ons and Enterprise limits are owner-only and audited", () => {
    expect(route.match(/isPlatformOwner\(\)/g)?.length).toBe(2);
    for (const a of ["tenant.addon.grant", "tenant.addon.end", "tenant.limits.override"]) expect(route).toContain(a);
  });
  it("plan-priced add-ons (history, seats, numbers) only for the business's own plan", () => {
    expect(route).toContain("This add-on is for the");
  });
  it("ending an add-on is scoped to that business", () => {
    expect(route).toContain('.eq("id", grantId).eq("tenant_id", id)');
  });
});
