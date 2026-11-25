// A flow's "Still have questions?" reminder goes out from the number the
// customer actually wrote to: the one the flow is running on, and the one
// whose 24-hour window is open. It used to leave from the chat's OWNER, so a
// lead owned by a counsellor who wrote to the main number got an automated
// nudge from the counsellor's personal phone, outside that number's window.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { flowReminderChannelId } from "../flowengine";

describe("which number sends a flow reminder", () => {
  it("WhatsApp: the number the customer last wrote to, not the chat's owner", () => {
    expect(flowReminderChannelId("whatsapp", "ch-counsellor", "ch-organic")).toBe("ch-organic");
  });
  it("WhatsApp: a message that came in on the main (unlisted) number replies from it (null = the main number)", () => {
    expect(flowReminderChannelId("whatsapp", "ch-counsellor", null)).toBeNull();
  });
  it("WhatsApp: missing platform counts as WhatsApp", () => {
    expect(flowReminderChannelId(null, "ch-owner", "ch-organic")).toBe("ch-organic");
  });
  it("Instagram, Messenger, web chat: one account per chat, so the owner as before", () => {
    for (const p of ["instagram", "messenger", "webchat"]) expect(flowReminderChannelId(p, "ch-ig", "ch-other")).toBe("ch-ig");
  });
});

describe("the drain", () => {
  const src = readFileSync(`${process.cwd()}/src/lib/flowengine.ts`, "utf8");
  const fn = src.slice(src.indexOf("export async function drainFlowReminders"));
  it("reads the last inbound's number, and never sends automatically from a counsellor or broadcast-only line", () => {
    expect(fn).toContain('.eq("source", "inbound").order("created_at", { ascending: false }).limit(1)');
    expect(fn).toContain("if (noAutomation(channel)) continue;");
  });
  it("decides before claiming, so a skipped reminder doesn't use up a step of the chain", () => {
    expect(fn.indexOf("if (noAutomation(channel)) continue;")).toBeLessThan(fn.indexOf('const claimed = await db().from("wa_flow_sessions")'));
  });
});

describe("a message saved with no number (the main number) obeys the main number's own entry", () => {
  it("the drain resolves it to that entry, so a switched-off main number sends no reminder", () => {
    const src = readFileSync(`${process.cwd()}/src/lib/flowengine.ts`, "utf8");
    expect(src).toContain('const channel = kind === "whatsapp"\n      ? await whatsappChannelOrMain(sendFrom)');
    const ch = readFileSync(`${process.cwd()}/src/lib/channels.ts`, "utf8");
    const fn = ch.slice(ch.indexOf("export async function whatsappChannelOrMain"));
    expect(fn).toContain("if (id) return (await getChannel(id)) ?? undefined;");
    expect(fn).toContain("getChannelByPhoneNumberId(mainId)");
  });
});

