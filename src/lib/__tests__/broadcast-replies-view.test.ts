// "Broadcast replies" must mean replies to a broadcast (4 Dec).
//
// The view first shipped as "every chat on a shared number" (PPC SM, Organic,
// Masterclass). An ad lead who wrote to PPC SM with no broadcast anywhere showed
// under "Broadcast replies", which read like a leak. Now a chat is in it only if
// that person received a broadcast (not a rule's automatic message) in the last
// 60 days AND wrote to us after it.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { isBroadcastReply, firstBroadcastSends, BROADCAST_REPLY_DAYS } from "../broadcastreplies";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

describe("who received a broadcast", () => {
  it("each person's first broadcast in the window; automatic rule messages and failures don't count", () => {
    const m = firstBroadcastSends(
      [
        { phone: "919800000001", campaign_id: "w014", status: "read", sent_at: "2026-11-28T05:00:00Z" },
        { phone: "919800000001", campaign_id: "w014r", status: "sent", sent_at: "2026-11-30T05:00:00Z" },
        { phone: "919800000002", campaign_id: "rule", status: "delivered", sent_at: "2026-11-29T05:00:00Z" },
        { phone: "919800000003", campaign_id: "w014", status: "failed", sent_at: "2026-11-28T05:00:00Z" },
      ],
      new Set(["rule"]),
    );
    expect(Object.fromEntries(m)).toEqual({ "9800000001": "2026-11-28T05:00:00Z" });
    expect(BROADCAST_REPLY_DAYS).toBe(60);
  });
});

describe("whose chat is a broadcast reply", () => {
  const sent = new Map([["9800000001", "2026-11-28T05:00:00Z"]]);
  it("they got a broadcast and wrote after it", () => {
    expect(isBroadcastReply({ phone: "+91 98000 00001", lastInboundAt: "2026-12-03T07:40:00Z" }, sent)).toBe(true);
  });
  it("an ad lead who never got a broadcast is not", () => {
    expect(isBroadcastReply({ phone: "917218490653", lastInboundAt: "2026-12-03T07:40:00Z" }, sent)).toBe(false);
  });
  it("someone who last wrote before the broadcast reached them is not", () => {
    expect(isBroadcastReply({ phone: "919800000001", lastInboundAt: "2026-11-27T07:40:00Z" }, sent)).toBe(false);
    expect(isBroadcastReply({ phone: "919800000001", lastInboundAt: null }, sent)).toBe(false);
  });
});

describe("wiring", () => {
  it("the inbox route uses it for the Broadcast replies view", () => {
    const r = read("src/app/api/admin/conversations/route.ts");
    expect(r).toContain('purpose === "broadcast"');
    expect(r).toContain("await broadcastReplyConversations(");
    expect(read("src/lib/broadcastreplies.ts")).toContain('ownRows(db().from("wa_send_log")');
  });
});
