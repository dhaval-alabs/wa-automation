// The campaign picker (4 Dec): not every campaign of the year, only the ones in
// play: sent something in the last 14 days, or someone is waiting for a reply
// to it. Waiting replies first, then most recent send; typing searches all.
// A campaign that runs continuously stays listed because it keeps sending.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { buildActiveList, optionIdFor } from "../campaignpicker";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const now = Date.parse("2026-12-04T10:00:00Z");
const day = 86_400_000;
const iso = (msAgo: number) => new Date(now - msAgo).toISOString();

describe("one entry per thing a person thinks of as a campaign", () => {
  const camps = new Map([
    ["w14", { id: "w14", name: "W014 invite", series: "retry-a8b764942364" }],
    ["w14r", { id: "w14r", name: "W014 invite · retry", series: "retry-a8b764942364" }],
    ["fee1", { id: "fee1", name: "Fee reminders · 1 Dec", series: "fee-reminders" }],
    ["solo", { id: "solo", name: "Diwali offer", series: null }],
  ]);
  it("a retry is its original; a recurring sender is its History entry", () => {
    expect(optionIdFor(camps.get("w14r")!, camps)).toEqual({ id: "w14", name: "W014 invite" });
    expect(optionIdFor(camps.get("fee1")!, camps)).toEqual({ id: "series:fee-reminders", name: "Fee reminders" });
    expect(optionIdFor(camps.get("solo")!, camps)).toEqual({ id: "solo", name: "Diwali offer" });
  });
});

describe("the active list", () => {
  const camps = new Map([
    ["a", { id: "a", name: "Drip: RNR follow-up", series: null }],
    ["b", { id: "b", name: "W014 invite", series: null }],
    ["c", { id: "c", name: "Old offer", series: null }],
    ["d", { id: "d", name: "API rule: 1h reminder · W014", series: null }],
  ]);
  const sends = [
    { campaign_id: "a", phone: "919800000001", sent_at: iso(2 * 3600_000), status: "read" },
    { campaign_id: "b", phone: "919800000002", sent_at: iso(1 * day), status: "delivered" },
    { campaign_id: "c", phone: "919800000003", sent_at: iso(20 * day), status: "read" },     // too old, nobody waiting
    { campaign_id: "d", phone: "919800000004", sent_at: iso(3 * day), status: "failed" },    // never reached anyone
  ];
  const waitingChats = [{ phone: "919800000002", last_inbound_at: iso(3600_000) }];
  const list = buildActiveList(sends, camps, waitingChats, now);
  it("in play only; waiting replies first, then the latest send", () => {
    expect(list.map(x => [x.id, x.waiting])).toEqual([["b", 1], ["a", 0]]);
    expect(list[1]).toMatchObject({ name: "Drip: RNR follow-up", lastSentAt: iso(2 * 3600_000) });
  });
});

describe("wiring", () => {
  it("one route serves the list and the search, inside this business", () => {
    expect(read("src/app/api/admin/campaigns/active/route.ts")).toContain("q ? await searchCampaigns(q) : await activeCampaigns()");
    expect(read("src/lib/campaignpicker.ts")).toContain('ownRows(db().from("wa_send_log")');
  });
  it("Live Chat and Contacts use the picker", () => {
    expect(read("src/app/admin/page.tsx").match(/<CampaignPicker /g)?.length).toBe(2);
  });
});
