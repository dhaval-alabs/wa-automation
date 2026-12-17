import { describe, it, expect, vi } from "vitest";

const h = vi.hoisted(() => ({ tenant: null as string | null, values: {} as Record<string, unknown>, reads: 0 }));
vi.mock("../tenantfilter", () => ({
  contextTenantId: () => h.tenant,
  ownRows: (q: unknown) => q,
}));
vi.mock("../tenantstore", () => ({ scopeTenantId: () => h.tenant }));
vi.mock("../supabase", () => ({
  db: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => { h.reads++; return { data: h.tenant && h.values[h.tenant] ? { value: h.values[h.tenant] } : null, error: null }; } }) }) }) }),
}));

const { primeBusinessLocale } = await import("../businesstz");
const { BUSINESS_TZ } = await import("../businessclock");

describe("each business's time zone, loaded once and kept apart", () => {
  it("reads per business, caches it, and never leaks one business's zone to another", async () => {
    h.values = { dubai: { timeZone: "Asia/Dubai", countryCode: "971" } };
    h.tenant = "dubai";
    await primeBusinessLocale();
    expect(BUSINESS_TZ()).toBe("Asia/Dubai");
    await primeBusinessLocale();
    expect(h.reads).toBe(1);                       // cached: no second read
    h.tenant = "india-co";
    expect(BUSINESS_TZ()).toBe("Asia/Kolkata");    // not primed yet → the default, never Dubai's
    await primeBusinessLocale();
    expect(BUSINESS_TZ()).toBe("Asia/Kolkata");    // nothing chosen → India
    h.tenant = null;
    expect(BUSINESS_TZ()).toBe("Asia/Kolkata");    // no business in context
  });
});
