// Filter chats and contacts by campaign (4 Dec): "show me everyone who got the
// W014 invite / the RNR drip", in Live Chat and in Contacts, from one dropdown.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { reachedPhones, campaignOptionLabel, matchesContactFilters } from "../campaignfilter";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

describe("who a campaign reached", () => {
  it("everyone it went out to, once each; failed and skipped sends don't count", () => {
    expect([...reachedPhones([
      { phone: "919800000001", status: "read" }, { phone: "919800000001", status: "sent" },
      { phone: "919800000002", status: "failed" }, { phone: "919800000003", status: "skipped" },
      { phone: "919800000004", status: "delivered" },
    ])].sort()).toEqual(["919800000001", "919800000004"]);
  });
});

describe("the dropdown", () => {
  it("names each campaign by what it is", () => {
    expect(campaignOptionLabel("Drip: RNR follow-up")).toBe("Drip · RNR follow-up");
    expect(campaignOptionLabel("API rule: Masterclass · 1h reminder")).toBe("Automatic · Masterclass · 1h reminder");
    expect(campaignOptionLabel("Past registrants · W014 invite")).toBe("Broadcast · Past registrants · W014 invite");
  });
});

describe("contacts from a campaign, with the screen's other filters", () => {
  const c = { name: "Asha Rao", phone: "919800000001", tags: ["masterclass"], status: "active" as const };
  it("search, tag and opted-out still apply", () => {
    expect(matchesContactFilters(c, { search: "asha" })).toBe(true);
    expect(matchesContactFilters(c, { search: "ravi" })).toBe(false);
    expect(matchesContactFilters(c, { search: "0000001" })).toBe(true);
    expect(matchesContactFilters(c, { tag: "masterclass" })).toBe(true);
    expect(matchesContactFilters(c, { tag: "other" })).toBe(false);
    expect(matchesContactFilters(c, { status: "optedout" })).toBe(false);
    expect(matchesContactFilters({ ...c, status: "optedout" }, { status: "active" })).toBe(false);
  });
});

describe("wiring", () => {
  it("Live Chat and Contacts both take ?campaign=, read inside this business", () => {
    expect(read("src/app/api/admin/conversations/route.ts")).toContain("await conversationsForCampaign(campaign,");
    expect(read("src/app/api/admin/contacts/route.ts")).toContain("await contactsForCampaign(campaign,");
    expect(read("src/lib/campaignfilter.ts")).toContain('ownRows(db().from("wa_conversations")');
    expect(read("src/lib/campaignfilter.ts")).toContain('ownRows(db().from("contacts")');
  });
  it("one campaign picker in each screen (campaign-picker.test.ts)", () => {
    const page = read("src/app/admin/page.tsx");
    expect(page.match(/<CampaignPicker /g)?.length).toBe(2);
  });
});
