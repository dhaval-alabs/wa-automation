// RNR (drip) messages read as what they are in Live Chat (4 Dec).
//
// A drip send was written into the chat as an unlabelled bot bubble (or, when
// its text could not be filled in, as `template "rnr_03_about_us"`), and its
// send-log receipt named no campaign, so nobody could tell an RNR message from
// an AI reply or filter by it. Each drip now has a hidden History campaign (as
// each rule does); its sends carry it, and the chat labels them "Drip · <name>".
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { mergeTimeline, toBroadcastMessage, sendKind, templatePlaceholderName, tidyUnfilled } from "../convbroadcasts";
import { dripCampaignName } from "../dripcampaign";
import type { ConvMessage } from "../store";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

describe("what kind of send it was", () => {
  it("from the campaign's name", () => {
    expect(sendKind("Drip: RNR follow-up", false)).toBe("drip");
    expect(sendKind("API rule: Masterclass · 1h reminder", false)).toBe("automatic");
    expect(sendKind("whatever", true)).toBe("automatic");
    expect(sendKind("Past registrants · W014 invite", false)).toBe("broadcast");
    expect(dripCampaignName("RNR follow-up")).toBe("Drip: RNR follow-up");
  });
});

describe("a drip message already in the chat gets its label", () => {
  it("the chat's own text stays; the label is added", () => {
    const chat: ConvMessage[] = [{ id: "m1", role: "assistant", body: "Hi Asha, about us…", source: "bot", createdAt: "2026-11-28T05:00:00Z", metaMessageId: "wamid.7" }];
    const fromLog = toBroadcastMessage(
      { id: "l1", campaign_id: "d1", status: "read", sent_at: "2026-11-28T05:00:01Z", meta_message_id: "wamid.7", error_detail: null },
      { id: "d1", name: "Drip: RNR follow-up", template_name: "drip", header_image_url: null, channel_id: "ppc" }, null, false,
    );
    const out = mergeTimeline(chat, [fromLog]);
    expect(out).toHaveLength(1);
    expect(out[0].body).toBe("Hi Asha, about us…");
    expect(out[0].broadcast).toMatchObject({ kind: "drip", name: "RNR follow-up", status: "read" });
  });
  it("an old placeholder line is recognised, and unfilled blanks read as …", () => {
    expect(templatePlaceholderName('template "rnr_03_about_us"')).toBe("rnr_03_about_us");
    expect(templatePlaceholderName("Hi there")).toBeNull();
    expect(tidyUnfilled("Hi {{1}}, see {{course_name}}")).toBe("Hi …, see …");
  });
});

describe("wiring", () => {
  it("a drip send's receipt carries its drip's campaign", () => {
    const seq = read("src/lib/sequences.ts");
    expect(seq).toContain("await recordSequenceSend({ phone: enr.phone as string, name: null, metaMessageId: metaId ?? null, campaignId: await dripCampaignId(seq).catch(() => null) });");
    expect(read("src/lib/store.ts")).toContain("...(p.campaignId ? { campaign_id: p.campaignId } : {}),");
  });
  it("the chat bubble says Drip", () => {
    expect(read("src/app/admin/page.tsx")).toContain('m.broadcast.kind === "drip" ? "Drip"');
  });
});
