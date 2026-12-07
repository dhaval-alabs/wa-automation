// Tapping a reply on a campaign's Replies card (History) did nothing (7 Dec).
// The card handed Live Chat only a phone number, and Live Chat looked for it
// among the newest 150 chats it had loaded. A reply from a week ago to "Fee
// reminders" was not in that page, so the lookup failed and said nothing.
//
// Now the card hands over the chat itself (its id) and the campaign: Live Chat
// opens that chat straight away, whether or not it is on the first page, and
// the list shows that campaign's people who replied, so the next one is a tap away.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { chatIntentState } from "../chatintent";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

describe("what Live Chat does with a hand-over", () => {
  it("a reply on a campaign: open that chat by id, show the campaign's people who replied, clear everything else", () => {
    const s = chatIntentState({ openConversationId: "conv-1", openPhone: "919800000001", campaign: { id: "series:fee", name: "Fee reminders" }, repliedOnly: true });
    expect(s).toEqual({
      selectId: "conv-1", pendingPhone: null,
      campaign: { id: "series:fee", name: "Fee reminders" }, repliedOnly: true,
      clearFilters: true, view: "chats", platform: "all", filter: "all",
    });
  });
  it("a phone only (Home cards, Contacts): find the person once the list loads, and drop any campaign filter", () => {
    const s = chatIntentState({ openPhone: "919800000001" });
    expect(s).toMatchObject({ selectId: null, pendingPhone: "919800000001", campaign: null, repliedOnly: false, clearFilters: true, view: "chats", platform: "all", filter: "all" });
  });
  it("a filter only: apply it, leave the rest as it is", () => {
    expect(chatIntentState({ filter: "needs_reply" })).toEqual({ selectId: null, pendingPhone: null, campaign: undefined, repliedOnly: undefined, clearFilters: false, view: undefined, platform: undefined, filter: "needs_reply" });
  });
  it("a campaign without a chat: just filter the list", () => {
    expect(chatIntentState({ campaign: { id: "c1", name: "Offer" } })).toMatchObject({ selectId: null, campaign: { id: "c1", name: "Offer" }, repliedOnly: false, clearFilters: true });
  });
  it("blank ids are ignored, never selected", () => {
    expect(chatIntentState({ openConversationId: "  ", openPhone: "" })).toMatchObject({ selectId: null, pendingPhone: null });
  });
});

describe("wiring", () => {
  const page = read("src/app/admin/page.tsx");
  it("the Replies card hands over the chat and the campaign, not just a number", () => {
    expect(page).toContain("onClick={() => onOpenChat(r)}");
    expect(page).toContain('goTo("livechat", { openConversationId: r.conversationId, openPhone: r.phone, campaign: { id: detailId, name: campaignTitle(stats?.info.name ?? "") || "this campaign" }, repliedOnly: true })');
  });
  it("Live Chat applies it through chatIntentState and opens the chat by id", () => {
    expect(page).toContain("const s = chatIntentState(intent);");
    expect(page).toContain("if (s.selectId) setSelected(s.selectId);");
    expect(page).toContain("setCampaignFilter(s.campaign?.id ?? \"\");");
  });
  it("the list says which campaign it is showing, and the picker shows its name", () => {
    expect(page).toContain("Showing {campaignName || \"one campaign\"}");
    expect(page).toContain("<CampaignPicker value={campaignFilter} valueLabel={campaignName}");
  });
});
