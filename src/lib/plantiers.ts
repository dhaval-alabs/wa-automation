// The plans a business can be put on — the same tiers entitlements.ts grants
// features for (pinned by owner-plan-picker.test.ts). No server imports, so the
// owner screen can use it too.
//
// "starter" is in the wa_plans catalogue but NOT here on purpose: the feature
// code has no starter tier, so a business stored as "starter" silently gets
// Inbox. Refusing it is better than storing a plan that does not do what it says.
export const PLAN_TIERS = [
  { tier: "inbox", label: "Inbox" },
  { tier: "growth", label: "Growth" },
  { tier: "scale", label: "Scale" },
  { tier: "enterprise", label: "Enterprise" },
] as const;

/** A stored plan value: a known tier, or null for "no plan". Throws on anything else. */
export function normalisePlan(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const v = String(value).trim().toLowerCase();
  if (!v) return null;
  if (!PLAN_TIERS.some(p => p.tier === v)) throw new Error(`Unknown plan "${String(value).trim()}"`);
  return v;
}
