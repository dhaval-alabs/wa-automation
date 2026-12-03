// An automatic message that runs every masterclass reports each one separately
// (4 Dec). The rule is set up once and picks each round's image at send time;
// its sends now go under a hidden campaign per round, "API rule: <rule> · <round>",
// so History, the campaign picker, Results and Replies are per masterclass.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { roundOf, roundCampaignName, roundKey } from "../rulerounds";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const rule = { id: "r1", name: "Masterclass · 1h reminder", headerImageMode: "creative" as const, creativeRefField: "mc_session_id" };

describe("which round a send belongs to", () => {
  it("the round's id, labelled by the same field without _id", () => {
    expect(roundOf(rule, { mc_session_id: "uuid-15", mc_session: "W015" })).toEqual({ id: "uuid-15", label: "W015" });
  });
  it("the id stands in for the label when there is no label field", () => {
    expect(roundOf({ ...rule, creativeRefField: "batch" }, { batch: "Jan-27" })).toEqual({ id: "Jan-27", label: "Jan-27" });
  });
  it("a rule with a fixed image, or a send with no round, has no round", () => {
    expect(roundOf({ ...rule, headerImageMode: "fixed" }, { mc_session_id: "x" })).toBeNull();
    expect(roundOf(rule, {})).toBeNull();
  });
  it("names and keys", () => {
    expect(roundCampaignName("Masterclass · 1h reminder", "W015")).toBe("API rule: Masterclass · 1h reminder · W015");
    expect(roundKey("r1", "uuid-15")).toBe("r1|uuid-15");
  });
});

describe("wiring", () => {
  it("a rule's send is logged under its round's campaign", () => {
    expect(read("src/lib/apirules.ts")).toContain("campaignId: (await roundCampaignId(rule, (row.payload as Json) ?? {}).catch(() => null)) ?? rule.campaignId ?? \"\",");
  });
  it("retrying a round's failures still goes back through its rule", () => {
    expect(read("src/lib/apirules-retry.ts")).toContain("await ruleIdForRoundCampaigns(campaignIds)");
  });
});
