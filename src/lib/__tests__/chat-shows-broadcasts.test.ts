// Live Chat shows the broadcasts and automatic messages a lead received (3 Dec).
//
// A broadcast or a rule's message is sent through the campaign path and kept in
// the send log only, so the chat showed the lead's reply with nothing above it:
// nobody could tell which template they were answering. The thread now shows
// each one where it happened, as the lead saw it (the template's text with their
// own values, and its image), with which broadcast it was and whether it was
// delivered, read or failed.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { toBroadcastMessage, mergeTimeline, fillNamePlaceholder } from "../convbroadcasts";
import type { ConvMessage } from "../store";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const msg = (id: string, at: string, role: "user" | "assistant" = "user", metaMessageId: string | null = null): ConvMessage =>
  ({ id, role, body: id, source: role === "user" ? "inbound" : "bot", createdAt: at, metaMessageId });

describe("one broadcast send, as a chat message", () => {
  const campaign = { id: "c1", name: "Past registrants · W014 invite", template_name: "mc_next_session_invite", header_image_url: "https://media.example/w014.png", channel_id: "mc" };
  it("the text the lead got, the image, which broadcast, and how it went", () => {
    const m = toBroadcastMessage(
      { id: "l1", campaign_id: "c1", status: "read", sent_at: "2026-11-28T05:00:00Z", meta_message_id: "wamid.1", error_detail: null },
      campaign, "Hi Asha, join us on Sun 13 Dec", false,
    );
    expect(m).toMatchObject({
      id: "bc:l1", role: "assistant", source: "bot", body: "Hi Asha, join us on Sun 13 Dec", createdAt: "2026-11-28T05:00:00Z",
      channelId: "mc", mediaUrl: "https://media.example/w014.png", mediaType: "image/jpeg", metaMessageId: "wamid.1",
      broadcast: { name: "Past registrants · W014 invite", template: "mc_next_session_invite", status: "read", automatic: false, error: null },
    });
  });
  it("names the template when its text can't be read, and says when it failed", () => {
    const m = toBroadcastMessage(
      { id: "l2", campaign_id: "c1", status: "failed", sent_at: "2026-11-28T05:00:00Z", meta_message_id: null, error_detail: "(#131049) held back" },
      { ...campaign, name: "API rule: Masterclass · 1h reminder", header_image_url: null }, null, true,
    );
    expect(m.body).toBe('Template "mc_next_session_invite"');
    expect(m.broadcast).toMatchObject({ name: "Masterclass · 1h reminder", automatic: true, status: "failed", error: "(#131049) held back" });
    expect(m.mediaUrl).toBeNull();
  });
  it("{name} becomes the lead's first name, as it did when sent", () => {
    expect(fillNamePlaceholder(["{name}", "Sun 13 Dec"], "Asha Rao")).toEqual(["Asha", "Sun 13 Dec"]);
    expect(fillNamePlaceholder(["{name}"], "")).toEqual(["there"]);
  });
});

describe("in the thread", () => {
  it("sits in time order among the chat's own messages", () => {
    const chat = [msg("reply", "2026-11-28T06:00:00Z"), msg("hello", "2026-11-27T06:00:00Z")];
    const bc = [{ ...msg("bc:1", "2026-11-28T05:00:00Z", "assistant"), metaMessageId: "wamid.9" }];
    expect(mergeTimeline(chat, bc).map(m => m.id)).toEqual(["hello", "bc:1", "reply"]);
  });
  it("a send already in the chat (a drip, a portal template) is not shown twice", () => {
    const chat = [msg("drip", "2026-11-28T05:00:00Z", "assistant", "wamid.9")];
    const bc = [{ ...msg("bc:1", "2026-11-28T05:00:00Z", "assistant"), metaMessageId: "wamid.9" }];
    expect(mergeTimeline(chat, bc).map(m => m.id)).toEqual(["drip"]);
  });
});

describe("wiring", () => {
  it("opening a chat merges them in, scoped to this business, never failing the chat", () => {
    const r = read("src/app/api/admin/conversations/[id]/route.ts");
    expect(r).toContain("const messages = mergeTimeline(history, await broadcastMessagesFor(conversation.phone, conversation.name).catch(() => []));");
    expect(read("src/lib/convbroadcasts.ts")).toContain('ownRows(db().from("wa_send_log")');
  });
  it("the bubble says which broadcast it was and how it went", () => {
    const page = read("src/app/admin/page.tsx");
    expect(page).toContain("m.broadcast.automatic ? \"Automatic message\" : \"Broadcast\"");
  });
});
