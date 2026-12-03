// The portal by purpose (3 Dec meeting): broadcasting, counsellors' chats and
// website chat were mixed in one inbox and one long "Main Menu", and the sales
// team couldn't tell where to work.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { purposeChannelIds, narrowToPurpose } from "../teams";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const channels = [
  { id: "mc", kind: "whatsapp", mode: "broadcast" },
  { id: "ppc", kind: "whatsapp", mode: "full" },
  { id: "pooja", kind: "whatsapp", mode: "manual" },
  { id: "divesh", kind: "whatsapp", mode: "manual" },
  { id: "site", kind: "webchat", mode: "full" },
  { id: "ig", kind: "instagram", mode: "full" },
];

describe("which numbers each inbox view covers", () => {
  it("counsellors' chats are the counsellors' own lines", () => {
    expect(purposeChannelIds(channels, "counsellors")).toEqual(["pooja", "divesh"]);
  });
  it("broadcast replies are the shared WhatsApp numbers", () => {
    expect(purposeChannelIds(channels, "broadcast")).toEqual(["mc", "ppc"]);
  });
  it("website chat is the website widget", () => {
    expect(purposeChannelIds(channels, "website")).toEqual(["site"]);
  });
});

describe("a view never widens what someone may see", () => {
  it("an unrestricted person gets the view's numbers", () => {
    expect(narrowToPurpose(null, ["pooja", "divesh"])).toEqual(["pooja", "divesh"]);
  });
  it("a team member gets only the view's numbers that are already theirs", () => {
    expect(narrowToPurpose(["pooja", "site"], ["pooja", "divesh"])).toEqual(["pooja"]);
    expect(narrowToPurpose(["site"], ["pooja", "divesh"])).toEqual([]);
  });
});

describe("wiring", () => {
  it("the inbox route applies the view after the person's own scope", () => {
    const r = read("src/app/api/admin/conversations/route.ts");
    expect(r).toContain("const ids = purpose ? narrowToPurpose(scope.ids, purposeChannelIds(await listChannels(), purpose)) : scope.ids;");
  });
  it("Live Chat offers the views; the menu is grouped by purpose", () => {
    const page = read("src/app/admin/page.tsx");
    // 4 Dec: four quick views up front; every kind of chat stays in More filters.
    // Industry-neutral wording (Mindbird is not only for education).
    expect(page).toContain('["counsellors", "Team numbers"]');
    expect(page).toContain("Replies to a broadcast");
    for (const g of ['group: "Chats"', 'group: "Broadcasting"', 'group: "Sales"', 'group: "Reports"']) expect(page).toContain(g);
  });
});
