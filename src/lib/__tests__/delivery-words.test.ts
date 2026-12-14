// One set of words for a message's delivery, said the same way everywhere.
//
// The team could not tell what "sent" or "skipped" meant: the recipient list
// explained only failures and skips, "sent" was a bare word, and the fee sheet
// said "Sent to Mindbird" even for a run that WhatsApp refused (13 Dec 2026,
// "Authentication Error"). Every place now says Waiting / Sent / Delivered /
// Read / Failed / Skipped, each with what it means.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { deliveryMeaning, deliveryWord, DELIVERY_LEGEND, SENT_STUCK_HOURS } from "../deliverystatus";
import { explainSendFailure } from "../sendfailure";
import { collapseRecipients, recipientsCsv, withMeaning } from "../campaignrecipients";

const HOUR = 3600_000;
const NOW = Date.parse("2026-12-14T08:00:00Z");

describe("the words", () => {
  it("maps every status Mindbird records to one word", () => {
    expect(deliveryWord("pending")).toBe("Waiting");
    expect(deliveryWord("sent")).toBe("Sent");
    expect(deliveryWord("delivered")).toBe("Delivered");
    expect(deliveryWord("read")).toBe("Read");
    expect(deliveryWord("failed")).toBe("Failed");
    expect(deliveryWord("skipped")).toBe("Skipped");
    expect(deliveryWord("cancelled")).toBe("Skipped");
  });

  it("the legend explains all six, in that order", () => {
    expect(DELIVERY_LEGEND.map(l => l.word)).toEqual(["Waiting", "Sent", "Delivered", "Read", "Failed", "Skipped"]);
    for (const l of DELIVERY_LEGEND) expect(l.meaning.length).toBeGreaterThan(20);
  });

  it("Sent says why a message may not have reached the phone yet", () => {
    const m = deliveryMeaning({ status: "sent", sentAt: new Date(NOW - HOUR).toISOString() }, NOW);
    expect(m.word).toBe("Sent");
    expect(m.meaning).toMatch(/phone is off|no internet/i);
    expect(m.meaning).toMatch(/Delivered/);
  });

  it("Sent for over a day says the person may have blocked the number", () => {
    const fresh = deliveryMeaning({ status: "sent", sentAt: new Date(NOW - (SENT_STUCK_HOURS - 1) * HOUR).toISOString() }, NOW);
    const stuck = deliveryMeaning({ status: "sent", sentAt: new Date(NOW - (SENT_STUCK_HOURS + 1) * HOUR).toISOString() }, NOW);
    expect(fresh.meaning).not.toMatch(/blocked/i);
    expect(stuck.meaning).toMatch(/blocked/i);
  });

  it("Delivered warns that read receipts can be off", () => {
    expect(deliveryMeaning({ status: "delivered" }, NOW).meaning).toMatch(/read receipts/i);
  });

  it("Failed and Skipped carry their own reason and what to do", () => {
    const f = deliveryMeaning({ status: "failed", reason: "This number isn't on WhatsApp.", fix: "Nothing to do." }, NOW);
    expect(f).toEqual({ word: "Failed", meaning: "This number isn't on WhatsApp. Nothing to do." });
    const s = deliveryMeaning({ status: "skipped", reason: "Held back: this person opted out of your messages.", fix: "" }, NOW);
    expect(s).toEqual({ word: "Skipped", meaning: "Held back: this person opted out of your messages." });
  });

  it("never names an industry (Mindbird is for any business)", () => {
    const all = DELIVERY_LEGEND.map(l => l.meaning).join(" ") + deliveryMeaning({ status: "sent", sentAt: new Date(NOW - 48 * HOUR).toISOString() }, NOW).meaning;
    expect(all).not.toMatch(/student|fee|course|masterclass|lead/i);
  });
});

describe("a failed connection is explained, not shown raw", () => {
  it("'Authentication Error' means Mindbird could not connect to the number", () => {
    const e = explainSendFailure("Authentication Error");
    expect(e.reason).toMatch(/couldn't connect to this WhatsApp number/i);
    expect(e.retryable).toBe(true);
    expect(explainSendFailure("(#190) Error validating access token").reason).toMatch(/couldn't connect/i);
  });
});

describe("the recipient list says it in words", () => {
  const rows = [
    { campaign_id: "c1", phone: "919000000001", recipient_name: "A", status: "sent", error_detail: null, sent_at: new Date(NOW - HOUR).toISOString(), delivered_at: null, read_at: null },
    { campaign_id: "c1", phone: "919000000002", recipient_name: "B", status: "failed", error_detail: "Authentication Error", sent_at: new Date(NOW - HOUR).toISOString(), delivered_at: null, read_at: null },
    { campaign_id: "c1", phone: "919000000003", recipient_name: "C", status: "read", error_detail: null, sent_at: new Date(NOW - HOUR).toISOString(), delivered_at: new Date(NOW - HOUR).toISOString(), read_at: new Date(NOW).toISOString() },
  ];

  it("every person has a word and a meaning, whatever their status", () => {
    const people = collapseRecipients(rows).map(r => withMeaning(r, NOW));
    expect(people.map(p => p.word).sort()).toEqual(["Failed", "Read", "Sent"]);
    for (const p of people) expect(p.meaning.length).toBeGreaterThan(5);
    expect(people.find(p => p.word === "Failed")?.meaning).toMatch(/couldn't connect/i);
  });

  it("the CSV download has the word and what it means", () => {
    const csv = recipientsCsv(collapseRecipients(rows).map(r => withMeaning(r, NOW)));
    const head = csv.split("\n")[0];
    expect(head).toContain("Status");
    expect(head).toContain("What it means");
    expect(csv).toContain("Read,");
  });

  it("the portal route sends the words to the page", () => {
    const route = readFileSync("src/app/api/admin/campaigns/[id]/recipients/route.ts", "utf8");
    expect(route).toMatch(/withMeaning/);
  });
});

describe("the portal shows the same words", () => {
  const page = readFileSync("src/app/admin/page.tsx", "utf8");
  const list = page.slice(page.indexOf("function CampaignRecipients"), page.indexOf("function CampaignRecipients") + 6000);

  it("the recipient list shows the meaning under every status, not only failures", () => {
    expect(list).toMatch(/\{r\.word\}/);
    expect(list).toMatch(/\{r\.meaning\}/);
    expect(list).not.toMatch(/\(r\.status === "failed" \|\| r\.status === "skipped"\) && r\.reason/);
  });

  it("the filters use the same words, with a legend", () => {
    expect(list).toContain("What do these mean?");
    expect(list).toMatch(/DELIVERY_LEGEND\.map/);
    expect(list).toMatch(/\["sent", "Sent"\]/);
    expect(list).toMatch(/\["delivered", "Delivered"\]/);
  });

  it("Live Chat labels broadcasts with the same words", () => {
    expect(page).toMatch(/deliveryWord\(m\.broadcast\.status\)/);
    expect(page).not.toMatch(/failed: "Not delivered", skipped: "Skipped" \}/);
  });
});
