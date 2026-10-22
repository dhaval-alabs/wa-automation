// The RNR panel's "Send from" picker must show the number the drip runs on.
//
// It latched its first guess. The channel list (cached, fast) and the
// sequences (a fresh fetch) load independently; when channels won the race,
// the running drip was not known yet, so the picker took the DEFAULT number —
// and `if (channelId) return` kept it there once the drip arrived. Every
// refresh showed Organic plus "This would move the journey to a different
// number", while the drip itself was on PPC SM.
//
// So the choice is derived on every render from what has loaded so far, and
// only an explicit pick by the admin overrides the running number.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { rnrSendFrom } from "../rnrsendfrom";

const CHANNELS = [
  { id: "ig", kind: "instagram", active: true, isDefault: false },
  { id: "organic", kind: "whatsapp", active: true, isDefault: true },
  { id: "ppc", kind: "whatsapp", active: true, isDefault: false },
  { id: "off", kind: "whatsapp", active: false, isDefault: false },
];

describe("rnrSendFrom", () => {
  it("shows the running number once the drip has loaded, whatever loaded first", () => {
    // Channels first: nothing known about the drip yet.
    expect(rnrSendFrom({ picked: "", liveChannelId: null, channels: CHANNELS })).toBe("organic");
    // The drip arrives a moment later — the picker must follow it.
    expect(rnrSendFrom({ picked: "", liveChannelId: "ppc", channels: CHANNELS })).toBe("ppc");
  });

  it("keeps an explicit pick over the running number", () => {
    expect(rnrSendFrom({ picked: "organic", liveChannelId: "ppc", channels: CHANNELS })).toBe("organic");
  });

  it("falls back to the default WhatsApp number, then the first active one", () => {
    expect(rnrSendFrom({ picked: "", liveChannelId: null, channels: CHANNELS.filter(c => c.id !== "organic") })).toBe("ppc");
    expect(rnrSendFrom({ picked: "", liveChannelId: null, channels: [] })).toBe("");
  });
});

describe("SeedRnrPanel", () => {
  const src = readFileSync("src/app/admin/page.tsx", "utf8");
  const panel = src.slice(src.indexOf("function SeedRnrPanel("), src.indexOf("\nfunction ", src.indexOf("function SeedRnrPanel(") + 1));

  it("derives the number every render instead of latching it in state", () => {
    expect(panel).toContain("rnrSendFrom(");
    expect(panel).not.toMatch(/if \(channelId\) return/);
  });
});
