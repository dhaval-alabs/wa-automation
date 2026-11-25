// A broadcast-only number: campaigns go out from it and its receipts and
// replies come back to History and Live Chat, but nothing automatic ever
// answers on it (no AI, flow, welcome, sequence or follow-up), and a reply to
// it never moves a lead away from the counsellor working it (auto-handover.test.ts).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { noAutomation, channelModeOf } from "../channels";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

describe("the setting", () => {
  it("is read back as broadcast; anything unknown is the normal full mode", () => {
    expect(channelModeOf("broadcast")).toBe("broadcast");
    expect(channelModeOf("manual")).toBe("manual");
    expect(channelModeOf("full")).toBe("full");
    expect(channelModeOf(null)).toBe("full");
    expect(channelModeOf("bogus")).toBe("full");
  });
  it("no automation on a counsellor line or a broadcast-only line; automation on a full line", () => {
    expect(noAutomation({ mode: "broadcast" })).toBe(true);
    expect(noAutomation({ mode: "manual" })).toBe(true);
    expect(noAutomation({ mode: "full" })).toBe(false);
    expect(noAutomation(undefined)).toBe(false);
  });
  it("a switched-off number is quiet too: its messages are saved, nothing automatic answers", () => {
    expect(noAutomation({ mode: "full", active: false })).toBe(true);
    expect(noAutomation({ mode: "full", active: true })).toBe(false);
  });
});

describe("where it is enforced", () => {
  it("the inbound webhook stops every bot path on it", () => {
    const hook = read("src/app/api/webhooks/whatsapp/route.ts");
    expect(hook).toContain("const manual = noAutomation(channel);");
    expect(hook).not.toContain('const manual = channel?.mode === "manual";');
  });
  it("follow-ups and the bot-resume sweep skip it too", () => {
    expect(read("src/lib/followups.ts")).toContain("if (noAutomation(channel)) { await release(); continue; }");
    expect(read("src/lib/botresume.ts")).toContain("chans.filter(c => noAutomation(c))");
  });
  it("only a counsellor line takes a lead over; broadcast-only does not", () => {
    expect(read("src/lib/store.ts")).toContain('if (incoming.mode !== "manual") return conv;');
  });
  it("an Opt-In reply still gets its confirmation on a broadcast line (it answers their own request)", () => {
    expect(read("src/app/api/webhooks/whatsapp/route.ts")).toContain('if (optedIn && channel?.mode !== "manual") {');
  });
  it("can be chosen in Settings → Numbers and is labelled in the list", () => {
    const page = read("src/app/admin/page.tsx");
    expect(page).toContain('<option value="broadcast">Broadcast only');
    expect(page).toContain('c.mode === "broadcast" && <span');
  });
});
