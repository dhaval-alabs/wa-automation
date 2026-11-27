import { describe, it, expect, vi, beforeEach } from "vitest";

// Where the daily send cap comes from, and the one rule that must hold: a cap
// typed into the portal can never authorise more than Meta allows.
//
// The portal override exists because Meta will NOT return messaging_limit_tier
// for these numbers (it comes back empty on every one), even though WhatsApp
// Manager displays a real limit. So the operator is the only source of truth for
// the ceiling — but they must not be able to exceed it by typing a bigger number.
let settingValue: unknown = null;
let metaTier: string | null = null;

const fakeDb = {
  from() {
    return {
      select() { return { eq() { return { maybeSingle: async () => ({ data: settingValue === null ? null : { value: settingValue }, error: null }) }; } }; },
      upsert(row: Record<string, unknown>) { settingValue = row.value; return Promise.resolve({ error: null }); },
    };
  },
};
vi.mock("../supabase", () => ({ db: () => fakeDb }));
vi.mock("../whatsapp", () => ({ getCreds: () => ({ token: "t", phoneId: "p", wabaId: "w" }) }));

function stubMeta() {
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true,
    json: async () => ({ messaging_limit_tier: metaTier, quality_rating: "GREEN", display_phone_number: "+91" }),
  } as unknown as Response)));
}

// quota.ts caches the Meta read for 15 minutes and the override for 60 seconds,
// both in module scope — so every case needs a FRESH module, configured before
// the first call. Mutating the stub after an import would just be ignored.
async function fresh() {
  vi.resetModules();
  return import("../quota");
}

describe("daily cap resolution", () => {
  beforeEach(() => {
    settingValue = null; metaTier = null;
    process.env.WA_DAILY_LIMIT = "900";
    delete process.env.WA_DAILY_LIMIT_MAX;
    stubMeta();
  });

  it("falls back to the env value when Meta gives no tier and nothing is set", async () => {
    const { resolveDailyCap } = await fresh();
    expect(await resolveDailyCap()).toMatchObject({ cap: 900, source: "env", metaCeiling: null });
  });

  it("reads Meta's portfolio-level limit (the old per-number field now comes back empty)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      json: async () => ({ whatsapp_business_manager_messaging_limit: "TIER_10K", quality_rating: "GREEN", display_phone_number: "+91" }),
    } as unknown as Response)));
    const { resolveDailyCap, setDailyCapOverride } = await fresh();
    await setDailyCapOverride(3000);
    expect(await resolveDailyCap()).toMatchObject({ cap: 3000, source: "portal", metaCeiling: 10000, clamped: false });
  });

  it("uses a portal cap when one is set", async () => {
    const { resolveDailyCap, setDailyCapOverride } = await fresh();
    await setDailyCapOverride(25000);
    const r = await resolveDailyCap();
    expect(r).toMatchObject({ cap: 25000, source: "portal", clamped: false });
  });

  it("clamps a portal cap to Meta's ceiling — typing a bigger number cannot grant more", async () => {
    metaTier = "TIER_10K";
    const { resolveDailyCap, setDailyCapOverride } = await fresh();
    await setDailyCapOverride(500000);
    const r = await resolveDailyCap();
    expect(r.cap).toBe(10000);        // Meta's actual ceiling, not the 500k typed
    expect(r.clamped).toBe(true);
    expect(r.metaCeiling).toBe(10000);
  });

  it("prefers 80% of the Meta tier when no portal cap is set", async () => {
    metaTier = "TIER_10K";
    const { resolveDailyCap } = await fresh();
    expect(await resolveDailyCap()).toMatchObject({ cap: 8000, source: "meta", metaCeiling: 10000 });
  });

  it("recognises TIER_2K, Meta's current 2000 rung", async () => {
    // Previously absent from the map, so such a number read as "tier unknown"
    // and silently fell back to the env cap.
    metaTier = "TIER_2K";
    const { resolveDailyCap } = await fresh();
    expect(await resolveDailyCap()).toMatchObject({ cap: 1600, source: "meta", metaCeiling: 2000 });
  });

  it("clearing the portal cap returns to the Meta/env value", async () => {
    const { resolveDailyCap, setDailyCapOverride } = await fresh();
    await setDailyCapOverride(50000);
    expect((await resolveDailyCap()).source).toBe("portal");
    await setDailyCapOverride(null);
    expect((await resolveDailyCap()).source).toBe("env");
  });

  it("WA_DAILY_LIMIT_MAX still overrides everything", async () => {
    process.env.WA_DAILY_LIMIT_MAX = "5000";
    const { resolveDailyCap, setDailyCapOverride } = await fresh();
    await setDailyCapOverride(80000);
    const r = await resolveDailyCap();
    expect(r).toMatchObject({ cap: 5000, clamped: true });
  });

  it("ignores a junk stored value rather than sending unlimited", async () => {
    settingValue = "not-a-number";
    const { resolveDailyCap } = await fresh();
    expect(await resolveDailyCap()).toMatchObject({ cap: 900, source: "env" });
  });
});
