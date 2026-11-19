import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { effectiveLimits, uploadLimitProblem, storageState, INBOX_DEFAULTS, type PlanLimitRow, type AddonGrant } from "../planlimits";
import { COMPANY_TENANT_ID } from "../tenant";

const MB = 1024 * 1024, GB = 1024 * MB;
const T = "11111111-1111-4111-8111-111111111111";
const plan = (tier: string, storage_gb: number | null, max_file_mb: number | null, voice = 90): PlanLimitRow =>
  ({ tier, storage_gb, max_photo_mb: 5, max_file_mb, file_retention_months: 12, fast_search_months: 12, voice_retention_days: voice });
const INBOX = plan("inbox", 5, 5), GROWTH = plan("growth", 25, 16), SCALE = plan("scale", 100, 25, 365), ENT = plan("enterprise", null, null, 0);
const addon = (a: Partial<AddonGrant>): AddonGrant => ({ kind: "storage", storage_gb: null, history_months: null, plan_tier: null, quantity: 1, starts_at: null, ends_at: null, ...a });

describe("limits by plan (the final catalogue)", () => {
  it("Inbox / Growth / Scale: storage 5 / 25 / 100 GB, documents 5 / 16 / 25 MB, photos 5 MB, files 12 months", () => {
    for (const [p, gb, mb] of [[INBOX, 5, 5], [GROWTH, 25, 16], [SCALE, 100, 25]] as const) {
      const l = effectiveLimits({ tenantId: T, plan: p });
      expect(l.storageBytes).toBe(gb * GB);
      expect(l.maxFileBytes).toBe(mb * MB);
      expect(l.maxPhotoBytes).toBe(5 * MB);
      expect(l.fileRetentionMonths).toBe(12);
      expect(l.fastSearchMonths).toBe(12);
      expect(l.source).toBe("plan");
    }
  });
  it("a business with no plan gets the Inbox limits, never unlimited", () => {
    const l = effectiveLimits({ tenantId: T, plan: null });
    expect(l.source).toBe("default");
    expect(l.storageBytes).toBe(INBOX_DEFAULTS.storage_gb! * GB);
    expect(l.maxFileBytes).toBe(5 * MB);
  });
  it("our own company account has no storage limit and keeps everything", () => {
    const l = effectiveLimits({ tenantId: COMPANY_TENANT_ID, plan: null });
    expect(l.source).toBe("company");
    expect(l.storageBytes).toBeNull();
    expect(l.fileRetentionMonths).toBeNull();
    expect(l.fastSearchMonths).toBeNull();
    expect(l.maxPhotoBytes).toBe(5 * MB);           // WhatsApp's own photo ceiling still applies
  });
  it("Enterprise: unlimited unless the deal sets numbers; WhatsApp's ceilings still cap uploads", () => {
    const l = effectiveLimits({ tenantId: T, plan: ENT });
    expect(l.storageBytes).toBeNull();
    expect(l.maxFileBytes).toBe(100 * MB);
    const deal = effectiveLimits({ tenantId: T, plan: ENT, override: { storage_gb: 2000, max_file_mb: 50, file_retention_months: 36 } });
    expect(deal.storageBytes).toBe(2000 * GB);
    expect(deal.maxFileBytes).toBe(50 * MB);
    expect(deal.fileRetentionMonths).toBe(36);
  });
  it("overrides ignore junk values", () => {
    const l = effectiveLimits({ tenantId: T, plan: INBOX, override: { storage_gb: -5, max_file_mb: "999", file_retention_months: 1.5, other: 7 } });
    expect(l.storageBytes).toBe(5 * GB);
    expect(l.maxFileBytes).toBe(5 * MB);
    expect(l.fileRetentionMonths).toBe(12);
  });
});

describe("add-ons", () => {
  it("storage packs add GB, times quantity", () => {
    const l = effectiveLimits({ tenantId: T, plan: GROWTH, addons: [addon({ storage_gb: 25 }), addon({ storage_gb: 100, quantity: 2 })] });
    expect(l.storageBytes).toBe((25 + 25 + 200) * GB);
  });
  it("Extended history adds 12 months to files and fast search", () => {
    const l = effectiveLimits({ tenantId: T, plan: SCALE, addons: [addon({ kind: "history", history_months: 12, plan_tier: "scale" })] });
    expect(l.fileRetentionMonths).toBe(24);
    expect(l.fastSearchMonths).toBe(24);
  });
  it("Extended history sold for another plan does not apply", () => {
    const l = effectiveLimits({ tenantId: T, plan: GROWTH, addons: [addon({ kind: "history", history_months: 12, plan_tier: "inbox" })] });
    expect(l.fileRetentionMonths).toBe(12);
  });
  it("expired or future add-ons do not count", () => {
    const now = Date.parse("2026-11-19T00:00:00Z");
    const l = effectiveLimits({ tenantId: T, plan: INBOX, now, addons: [
      addon({ storage_gb: 25, ends_at: "2026-11-01T00:00:00Z" }),
      addon({ storage_gb: 100, starts_at: "2026-12-01T00:00:00Z" }),
      addon({ storage_gb: 25, starts_at: "2026-11-01T00:00:00Z", ends_at: "2026-12-01T00:00:00Z" }),
    ] });
    expect(l.storageBytes).toBe(30 * GB);
  });
  it("a storage pack on an unlimited plan stays unlimited", () => {
    expect(effectiveLimits({ tenantId: T, plan: ENT, addons: [addon({ storage_gb: 25 })] }).storageBytes).toBeNull();
  });
});

describe("upload checks and the storage meter", () => {
  const inbox = effectiveLimits({ tenantId: T, plan: INBOX });
  it("refuses a photo over 5 MB and a document over the plan's size, with a plain reason", () => {
    expect(uploadLimitProblem(inbox, { type: "image/jpeg", size: 6 * MB }, 0)).toMatch(/Photos can be up to 5 MB/);
    expect(uploadLimitProblem(inbox, { type: "application/pdf", size: 6 * MB }, 0)).toMatch(/up to 5 MB on your plan/);
    expect(uploadLimitProblem(effectiveLimits({ tenantId: T, plan: GROWTH }), { type: "application/pdf", size: 6 * MB }, 0)).toBeNull();
  });
  it("refuses an upload that would go past the storage allowance", () => {
    expect(uploadLimitProblem(inbox, { type: "application/pdf", size: 2 * MB }, 5 * GB - MB)).toMatch(/storage is full/);
    expect(uploadLimitProblem(inbox, { type: "application/pdf", size: 2 * MB }, GB)).toBeNull();
  });
  it("warns at 80% and is full at 100%", () => {
    expect(storageState(inbox, 3 * GB).level).toBe("ok");
    expect(storageState(inbox, 4 * GB).level).toBe("warn");
    expect(storageState(inbox, 5 * GB).level).toBe("full");
    expect(storageState(effectiveLimits({ tenantId: COMPANY_TENANT_ID, plan: null }), 999 * GB).level).toBe("ok");
  });
});

describe("the catalogue migration", () => {
  const sql = readFileSync(`${process.cwd()}/supabase/migrations/0124_plan_catalogue.sql`, "utf8");
  it("seeds the four final plans at the decided prices (paise)", () => {
    expect(sql).toContain("('inbox',      'Inbox',      124900,  99900");
    expect(sql).toContain("('growth',     'Growth',     299900, 239900");
    expect(sql).toContain("('scale',      'Scale',      799900, 639900");
    expect(sql).toContain("('enterprise', 'Enterprise', 2000000");
  });
  it("has no message cap on any plan (Tech Provider)", () => {
    expect(sql).toContain("max_messages_month = null");
    expect(sql).toMatch(/update wa_plans set active = false, max_messages_month = null where tier = 'starter'/);
  });
  it("seeds the add-ons at the decided prices", () => {
    for (const s of ["'storage_25',", "24900, 2500", "'storage_100',", "79900, 7900", "'storage_500',", "299900, 29900",
                     "'history_inbox',", "14900, 1500", "'history_growth',", "29900, 2900", "'history_scale',", "59900, 5900"]) expect(sql).toContain(s);
  });
  it("only the service role grants add-ons or reads storage use", () => {
    expect(sql).toContain("create policy tenant_read_own on wa_tenant_addons for select");
    expect(sql).not.toMatch(/on wa_tenant_addons for (all|insert|update)/);
    expect(sql).toContain("revoke all on function media_usage_bytes(uuid) from public, anon, authenticated");
  });
  it("INBOX_DEFAULTS in code matches the inbox row in the migration", () => {
    expect(INBOX_DEFAULTS).toEqual({ tier: "inbox", storage_gb: 5, max_photo_mb: 5, max_file_mb: 5, file_retention_months: 12, fast_search_months: 12, voice_retention_days: 90 });
    expect(sql).toContain("1,  99900, null,   5, 5,    5, 12, 12, 90");
  });
});
