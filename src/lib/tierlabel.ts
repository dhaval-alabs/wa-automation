// WhatsApp's per-number messaging limit in plain words, for the browser.
// Meta reports it as a code ("TIER_2K"); the server already turns that into a
// number (quota.ts TIER_TO_DAILY → metaTierCap), so this only formats it. No
// second list of tiers here: a copy of that list drifted (it had no 2K), and
// the panel showed the raw code. An unknown code reads "not shared", never raw.
export function tierLabel(tier: string | null | undefined, dailyPeople: number | null | undefined): string {
  if (tier === "TIER_UNLIMITED") return "No limit";
  if (!tier || !dailyPeople) return "not shared";
  return `${dailyPeople.toLocaleString("en-US")} people a day`;
}
