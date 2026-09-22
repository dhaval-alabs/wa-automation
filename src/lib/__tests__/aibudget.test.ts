// A ceiling on what one tenant can spend of the platform's AI budget.
//
// tenantsecrets.ts calls this "the cost leak" in its own comments: every AI
// reply, embedding and transcription for every tenant was billed to one Google
// account, unmetered. The widget made it concrete — public, an LLM turn per
// message, and one scraped site key was an open tap on somebody else's bill.
//
// The failures worth driving:
//
//   • metering the wrong people — a tenant paying Google directly, or the
//     company paying the platform's own bill, counted against the platform
//   • a cap that does not actually stop anything
//   • a meter that fails CLOSED and silently switches off every tenant's AI
import { describe, it, expect, beforeEach, vi } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const ACME = "22222222-2222-2222-2222-222222222222";

let rpcResult: { data: unknown; error: unknown } = { data: [{ allowed: true, used: 1 }], error: null };
let rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
let rpcThrows = false;
let tenant: string | null = ACME;

vi.mock("../supabase", () => ({
  serviceDb: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      if (rpcThrows) throw new Error("connection reset");
      return rpcResult;
    },
    from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { calls: 42 } }) }) }) }) }),
  }),
  db: () => ({}),
}));
vi.mock("../tenantstore", () => ({ currentTenantId: () => tenant }));
// genai() resolves the key through this; returning the platform's value is
// what makes the tenant "on the platform key" and therefore metered.
vi.mock("../tenantsecrets", () => ({ tenantSecret: async () => process.env.GEMINI_API_KEY ?? "" }));

beforeEach(() => {
  rpcResult = { data: [{ allowed: true, used: 1 }], error: null };
  rpcCalls = []; rpcThrows = false; tenant = ACME;
  delete process.env.AI_MONTHLY_CALL_LIMIT;
  vi.restoreAllMocks();
});

describe("who is not metered", () => {
  it("a tenant using their OWN key — Google bills them directly", async () => {
    const { chargeAiCall } = await import("../aibudget");
    const v = await chargeAiCall(false);
    expect(v).toEqual({ allowed: true, exempt: "own-key" });
    expect(rpcCalls, "a tenant on their own key must not even be counted").toHaveLength(0);
  });

  it("the company — it operates the platform and pays that bill", async () => {
    // Counting it would be counting its own money against itself, and a low
    // default would switch off the AI in the portal this was built for.
    tenant = COMPANY;
    const { chargeAiCall } = await import("../aibudget");
    expect(await chargeAiCall(true)).toEqual({ allowed: true, exempt: "company" });
    expect(rpcCalls).toHaveLength(0);
  });

  it("work with no tenant at all — a cron sweep is the platform's own", async () => {
    tenant = null;
    const { chargeAiCall } = await import("../aibudget");
    expect(await chargeAiCall(true)).toEqual({ allowed: true, exempt: "no-tenant" });
  });

  it("anybody, when the ceiling is switched off", async () => {
    process.env.AI_MONTHLY_CALL_LIMIT = "0";
    const { chargeAiCall } = await import("../aibudget");
    expect((await chargeAiCall(true)).exempt).toBe("unmetered");
    expect(rpcCalls).toHaveLength(0);
  });
});

describe("metering a tenant on the platform's key", () => {
  it("counts the call and lets it through under the ceiling", async () => {
    rpcResult = { data: [{ allowed: true, used: 500 }], error: null };
    const { chargeAiCall, currentPeriod } = await import("../aibudget");
    const v = await chargeAiCall(true);

    expect(v.allowed).toBe(true);
    expect(v.used).toBe(500);
    expect(rpcCalls[0].fn).toBe("ai_usage_hit");
    expect(rpcCalls[0].args).toMatchObject({ p_tenant: ACME, p_period: currentPeriod(), p_limit: 10_000 });
  });

  it("REFUSES once the ceiling is passed", async () => {
    // The cap has to actually stop something. A warning costs money in exactly
    // the case the cap exists for.
    rpcResult = { data: [{ allowed: false, used: 10_001 }], error: null };
    const { chargeAiCall, overBudgetMessage } = await import("../aibudget");
    const v = await chargeAiCall(true);

    expect(v.allowed).toBe(false);
    // And says something a person can act on, not just "quota exceeded".
    expect(overBudgetMessage(v)).toMatch(/10001 of 10000/);
    expect(overBudgetMessage(v)).toMatch(/Gemini API key/);
  });

  it("counts a single operation exactly once", async () => {
    const { chargeAiCall } = await import("../aibudget");
    await chargeAiCall(true);
    expect(rpcCalls).toHaveLength(1);
  });

  it("takes the ceiling from the environment", async () => {
    process.env.AI_MONTHLY_CALL_LIMIT = "250";
    const { chargeAiCall, monthlyLimit } = await import("../aibudget");
    expect(monthlyLimit()).toBe(250);
    await chargeAiCall(true);
    expect(rpcCalls[0].args.p_limit).toBe(250);
  });

  it("ignores a nonsense ceiling rather than becoming unlimited", async () => {
    for (const bad of ["abc", "-5", ""]) {
      process.env.AI_MONTHLY_CALL_LIMIT = bad;
      vi.resetModules();
      const { monthlyLimit } = await import("../aibudget");
      expect(monthlyLimit(), bad).toBe(10_000);
    }
  });
});

describe("when the meter cannot run", () => {
  it("lets the call through, and says so", async () => {
    // Failing closed would let an unapplied migration silently switch off
    // every tenant's AI — a worse and much less visible outcome than a few
    // uncounted calls.
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    rpcResult = { data: null, error: { message: "function ai_usage_hit does not exist" } };
    const { chargeAiCall } = await import("../aibudget");
    expect((await chargeAiCall(true)).allowed).toBe(true);
    expect(err).toHaveBeenCalled();
  });

  it("lets the call through when the meter throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    rpcThrows = true;
    const { chargeAiCall } = await import("../aibudget");
    expect((await chargeAiCall(true)).allowed).toBe(true);
  });
});

describe("genai() actually enforces it", () => {
  // A meter that is written but never consulted leaves the tap exactly as open
  // as before, while looking solved in review. genai() is the single place a
  // Gemini client is obtained — replies, embeddings, transcription — so this
  // is the only wiring that matters.
  beforeEach(() => {
    process.env.GEMINI_API_KEY = "platform-key";
    vi.resetModules();
  });

  it("refuses to hand out a client once the tenant is over", async () => {
    rpcResult = { data: [{ allowed: false, used: 10_001 }], error: null };
    const { genai, AiBudgetError } = await import("../genai");
    await expect(genai()).rejects.toBeInstanceOf(AiBudgetError);
  });

  it("hands one out when the tenant is under", async () => {
    // The control. A gate that refused everything would pass the test above
    // while silently switching off every tenant's AI.
    rpcResult = { data: [{ allowed: true, used: 3 }], error: null };
    const { genai } = await import("../genai");
    await expect(genai()).resolves.toBeTruthy();
  });

  it("never counts the company against itself, even through genai()", async () => {
    // The exemption has to survive the wiring, not just exist in the meter.
    // If it did not, a low default would switch off the AI in the portal this
    // was built for.
    tenant = COMPANY;
    rpcResult = { data: [{ allowed: false, used: 99_999 }], error: null };
    const { genai } = await import("../genai");
    await expect(genai()).resolves.toBeTruthy();
    expect(rpcCalls).toHaveLength(0);
  });
});

describe("the period", () => {
  it("is the calendar month in UTC, so it does not shift with the host", async () => {
    const { currentPeriod } = await import("../aibudget");
    expect(currentPeriod(new Date("2026-03-09T23:30:00Z"))).toBe("2026-03");
    expect(currentPeriod(new Date("2026-12-31T23:59:59Z"))).toBe("2026-12");
    expect(currentPeriod(new Date("2027-01-01T00:00:01Z"))).toBe("2027-01");
  });
});
