// What people replied to a campaign (4 Dec): on a campaign's page, each person's
// first reply after it reached them (typed, or a button they tapped), with a count
// per button; and in Live Chat, "Only people who replied" for a picked campaign.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { firstReplies, tapCounts } from "../campaignreplies";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const reach = new Map([["9800000001", "2026-11-28T05:00:00Z"], ["9800000002", "2026-11-28T05:00:00Z"], ["9800000003", "2026-11-28T05:00:00Z"]]);
const people = new Map([["c1", { phone: "919800000001", name: "Asha" }], ["c2", { phone: "919800000002", name: "Ravi" }], ["c3", { phone: "919800000003", name: "Meera" }]]);

describe("each person's first reply after the campaign reached them", () => {
  const msgs = [
    { conversation_id: "c1", body: "Yes, call me now", created_at: "2026-11-28T05:10:00Z" },
    { conversation_id: "c1", body: "after 5 please", created_at: "2026-11-28T06:00:00Z" },
    { conversation_id: "c2", body: "hi", created_at: "2026-11-27T05:00:00Z" },          // before it reached them
    { conversation_id: "c3", body: "Opt-In", created_at: "2026-12-10T05:00:00Z" },      // after the 7-day window
  ];
  const buttons = new Set(["yes, call me now", "opt-in"]);
  const r = firstReplies(msgs, people, reach, buttons);
  it("one reply per person, the first one, marked when it was a button", () => {
    expect(r).toEqual([{ conversationId: "c1", phone: "919800000001", name: "Asha", text: "Yes, call me now", at: "2026-11-28T05:10:00Z", tapped: true }]);
  });
  it("counts each button tapped", () => {
    expect(tapCounts(r)).toEqual([{ label: "Yes, call me now", count: 1 }]);
  });
});

describe("wiring", () => {
  it("the campaign page reads its replies inside this business, on the insights plan", () => {
    const route = read("src/app/api/admin/campaigns/[id]/replies/route.ts");
    expect(route).toContain('featureGate("broadcast_insights")');
    expect(read("src/lib/campaignreplies.ts")).toContain('ownRows(db().from("wa_conv_messages")');
  });
  it("the page shows Replies; Live Chat can show only people who replied", () => {
    const page = read("src/app/admin/page.tsx");
    expect(page).toContain("<CampaignRepliesCard ");
    expect(page).toContain("Only people who replied");
    expect(read("src/app/api/admin/conversations/route.ts")).toContain('repliedOnly: url.searchParams.get("replied") === "1"');
  });
});
