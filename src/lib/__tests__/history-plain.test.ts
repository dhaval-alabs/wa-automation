// History in plain words (4 Dec). Same numbers, same actions; the words are
// for someone with no training, and the names are the ones people read.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { campaignTitle } from "../campaigntitle";

const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
const slice = (name: string) => page.slice(page.indexOf(`function ${name}(`), page.indexOf("\nfunction ", page.indexOf(`function ${name}(`) + 20));
const tab = slice("CampaignsTab"), table = slice("BatchTable");

describe("campaignTitle", () => {
  it("names an automatic message the way the Broadcast screen does", () => {
    expect(campaignTitle("API rule: Masterclass · 1h reminder")).toBe("Automatic message: Masterclass · 1h reminder");
  });
  it("turns a bare template name into words", () => {
    expect(campaignTitle("mc_complete_registration")).toBe("Mc complete registration");
  });
  it("leaves a name a person typed alone", () => {
    expect(campaignTitle("Diwali offer")).toBe("Diwali offer");
    expect(campaignTitle("Drip: RNR follow-up")).toBe("Drip: RNR follow-up");
    expect(campaignTitle("")).toBe("");
  });
});

describe("the History list", () => {
  it("a row is a message, named in words, with its state in words", () => {
    expect(table).not.toContain('<th className="px-4 py-2.5">Batch</th>');
    expect(table).toContain('<th className="px-4 py-2.5">Message</th>');
    expect(table).toContain("campaignTitle(c.templateName)");
    expect(table).toContain("CAMPAIGN_STATUS_WORDS[c.status] ?? c.status");
    expect(table).not.toContain('<p className="font-mono text-[13px]');
  });
  it("no migration file names on screen", () => {
    expect(tab).not.toContain("0069_campaign_delivery_views.sql");
  });
});

describe("an opened broadcast", () => {
  it("its title is not shouted", () => {
    expect(tab).not.toContain("uppercase tracking-wide\">{stats?.info.name");
    expect(tab).toContain("campaignTitle(stats?.info.name");
  });
  it("counts the people it went to from the same figures as the top row", () => {
    expect(tab).not.toContain("{stats.info.totalRecipients.toLocaleString()} · {stats.info.status}");
  });
  it("speaks plainly about links, failures and sending again", () => {
    expect(tab).not.toMatch(/CTA \(URL\)|Smart retargeting|Retarget →|>Campaign name</);
    expect(tab).toContain("Send again to the people who");
    // The raw reason from Meta stays, folded under Details.
    expect(tab).toContain("<summary");
  });
});
