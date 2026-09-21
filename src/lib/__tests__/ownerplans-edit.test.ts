// Editing the plan catalogue.
//
// This is a money path, and the two ways it can be wrong are both silent:
//
//   • a factor of 100, which reaches an invoice looking like a plausible number
//   • collapsing "unpriced" into ₹0, which the schema goes out of its way to
//     keep separate (0084's column comment) because ₹0 reads as a free tier and
//     unpriced means nobody decided yet
//
// Neither produces an error anywhere, so they are tested rather than reasoned
// about.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  updateError: null as { code?: string; message?: string } | null,
  lastPatch: null as Record<string, unknown> | null,
}));

vi.mock("../supabase", () => ({
  serviceDb: () => ({
    from: () => ({
      update(patch: Record<string, unknown>) {
        h.lastPatch = patch;
        return {
          eq: (_c: string, tier: string) => ({
            select: () => ({
              single: async () => {
                if (h.updateError) return { data: null, error: h.updateError };
                const row = h.rows.find(r => r.tier === tier);
                if (!row) return { data: null, error: null };
                Object.assign(row, patch);
                return { data: { ...row }, error: null };
              },
            }),
          }),
        };
      },
      select: () => ({ order: async () => ({ data: h.rows.map(r => ({ ...r })), error: null }) }),
    }),
  }),
}));

import { rupeesToPaise, planPatchProblem, savePlan } from "../ownerplans";

beforeEach(() => {
  h.updateError = null;
  h.lastPatch = null;
  h.rows = [{
    tier: "starter", name: "Starter", base_price_paise: null, price_per_seat_paise: null,
    included_seats: 3, max_numbers: 2, max_messages_month: 10000, features: ["inbox"], active: true, sort: 1,
  }];
});

describe("rupees a person typed → paise", () => {
  it("converts whole rupees", () => {
    expect(rupeesToPaise("2999")).toBe(299900);
    expect(rupeesToPaise(2999)).toBe(299900);
  });

  it("does not lose a paisa to floating point", () => {
    // These are the values that ACTUALLY discriminate. 19.99 * 100 is
    // 1998.9999999999998, so a truncating parse bills ₹19.98 for a price
    // entered as ₹19.99 — one paisa short, on every invoice, silently.
    //
    // Chosen by measuring rather than by intuition: the obvious-looking 12.35
    // multiplies to exactly 1235 and would have passed under truncation too,
    // making this test look thorough while testing nothing. A mutation swapping
    // round for trunc survived the first version of it.
    expect(rupeesToPaise("19.99")).toBe(1999);
    expect(rupeesToPaise("4.35")).toBe(435);
    expect(rupeesToPaise("0.29")).toBe(29);
    expect(rupeesToPaise("1.13")).toBe(113);
    // And the ones that were already exact still are.
    expect(rupeesToPaise("12.35")).toBe(1235);
    expect(rupeesToPaise("1999.99")).toBe(199999);
  });

  it("tolerates what people actually type", () => {
    expect(rupeesToPaise(" ₹2,999 ")).toBe(299900);
    expect(rupeesToPaise("2,99,900")).toBe(29990000);   // Indian grouping
  });

  it("keeps blank, absent and zero as THREE different answers", () => {
    // undefined = leave it alone. null = unset it. 0 = genuinely free.
    // Collapsing any pair of these is how a tier ends up priced at ₹0.
    expect(rupeesToPaise(undefined)).toBeUndefined();
    expect(rupeesToPaise("")).toBeNull();
    expect(rupeesToPaise("   ")).toBeNull();
    expect(rupeesToPaise(null)).toBeNull();
    expect(rupeesToPaise("0")).toBe(0);
  });

  it("returns undefined for things that are not numbers, so the caller can reject", () => {
    // NOT null — null would mean "unset the price", so junk input would clear a
    // live price and report success.
    for (const junk of ["abc", "12.345", "1e5", "-5", "12..3", "$12"]) {
      expect(rupeesToPaise(junk), junk).toBeUndefined();
    }
  });
});

describe("validation", () => {
  it("accepts a sane patch", () => {
    expect(planPatchProblem({ name: "Growth", basePricePaise: 499900, includedSeats: 10 })).toBeNull();
  });

  it("rejects an absurd price", () => {
    expect(planPatchProblem({ basePricePaise: 100_000_001 })).toMatch(/over ₹10,00,000/);
    expect(planPatchProblem({ basePricePaise: 100_000_000 })).toBeNull();   // exactly at the ceiling is fine
  });

  it("does NOT claim to catch a 100x typo, because it cannot", () => {
    // ₹2,999 entered as paise becomes ₹2,99,900/month — under the ceiling, and
    // indistinguishable from a real enterprise price. Pinned so nobody later
    // reads the ceiling as a typo guard and trusts it for that.
    expect(planPatchProblem({ basePricePaise: 29_990_000 })).toBeNull();
  });

  it("refuses negatives and fractions of a paisa", () => {
    expect(planPatchProblem({ basePricePaise: -1 })).toMatch(/not negative/);
    expect(planPatchProblem({ pricePerSeatPaise: 10.5 })).toMatch(/whole amount/);
  });

  it("refuses a nameless or zero-seat plan", () => {
    expect(planPatchProblem({ name: "  " })).toMatch(/needs a name/);
    expect(planPatchProblem({ includedSeats: 0 })).toMatch(/at least 1/);
  });

  it("accepts null for a limit, because null is UNLIMITED", () => {
    // Deliberately allowed where a negative is not: 0084 chose null over a
    // sentinel so nobody writes `usage > limit` against a magic number.
    expect(planPatchProblem({ maxNumbers: null, maxMessagesMonth: null })).toBeNull();
  });

  it("accepts null prices, because null is UNPRICED", () => {
    expect(planPatchProblem({ basePricePaise: null, pricePerSeatPaise: null })).toBeNull();
  });
});

describe("saving", () => {
  it("writes only the keys it was given", async () => {
    // A screen that edits one field must not blank the rest by omitting them.
    await savePlan("starter", { basePricePaise: 299900 });
    expect(h.lastPatch).toEqual({ base_price_paise: 299900 });
    expect(h.rows[0].included_seats).toBe(3);
    expect(h.rows[0].max_numbers).toBe(2);
  });

  it("can clear a price back to unpriced", async () => {
    await savePlan("starter", { basePricePaise: 299900 });
    await savePlan("starter", { basePricePaise: null });
    expect(h.lastPatch).toEqual({ base_price_paise: null });
    expect(h.rows[0].base_price_paise).toBeNull();
  });

  it("returns the saved row mapped to the app's shape", async () => {
    const p = await savePlan("starter", { basePricePaise: 499900, name: "Starter Plus" });
    expect(p.basePricePaise).toBe(499900);
    expect(p.name).toBe("Starter Plus");
    expect(p.tier).toBe("starter");
  });

  it("refuses an empty patch rather than issuing a no-op UPDATE", async () => {
    await expect(savePlan("starter", {})).rejects.toThrow(/Nothing to change/);
  });

  it("refuses a tier that is not in the catalogue", async () => {
    await expect(savePlan("platinum", { basePricePaise: 1 })).rejects.toThrow(/no "platinum" tier/);
  });

  it("validates BEFORE writing", async () => {
    await expect(savePlan("starter", { basePricePaise: -5 })).rejects.toThrow();
    expect(h.lastPatch).toBeNull();   // nothing reached the database
  });

  it("names the migration when the table is absent", async () => {
    h.updateError = { code: "42P01", message: "relation does not exist" };
    await expect(savePlan("starter", { basePricePaise: 1 })).rejects.toThrow(/0084/);
  });

  it("lowercases the tier, because it is the key tenants.plan points at", async () => {
    const p = await savePlan("STARTER", { basePricePaise: 100 });
    expect(p.tier).toBe("starter");
  });
});
