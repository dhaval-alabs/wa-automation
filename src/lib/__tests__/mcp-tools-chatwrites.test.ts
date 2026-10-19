// Sending one message to one open conversation.
//
// This is the only tool in the slice that reaches a real person, so the
// things it refuses matter more than the thing it does:
//
//   · outside WhatsApp's 24-hour window a free-form message is rejected by
//     Meta with an unhelpful error, so the tool must say so itself rather
//     than let the agent discover it as a failure
//   · an opted-out contact must never be messaged, whoever asks
//   · it takes a conversation, not a filter — one person, by construction
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  conv: null as Record<string, unknown> | null,
  optedOut: false,
  sent: [] as { phone: string; body: string }[],
  sendResult: { id: "wamid.1" } as { id?: string; error?: string },
  touched: [] as string[],
  logged: [] as string[],
}));

vi.mock("../store", () => ({
  getConversationByPhone: async () => h.conv,
  isOptedOut: async () => h.optedOut,
  touchOutbound: async (id: string) => { h.touched.push(id); },
  appendConvMessage: async (p: { body: string }) => { h.logged.push(p.body); return { id: "m1", createdAt: "now" }; },
}));
vi.mock("../whatsapp", () => ({
  sendText: async (phone: string, body: string) => { h.sent.push({ phone, body }); return h.sendResult; },
}));
vi.mock("../channels", () => ({
  getChannel: async () => ({ id: "ch1", name: "PPC SM", active: true, token: "t", phoneId: "1" }),
  explicitDefaultChannel: async () => ({ id: "ch1", name: "PPC SM", active: true, isDefault: true, token: "t", phoneId: "1" }),
}));

const { CHAT_WRITE_TOOLS } = await import("../mcp/tools/chatwrites");
const send = () => CHAT_WRITE_TOOLS.find(t => t.name === "chats_send")!;

const OPEN = () => ({ id: "k1", phone: "919876543210", channelId: "ch1", platform: "whatsapp", lastInboundAt: new Date(Date.now() - 60_000).toISOString() });

beforeEach(() => {
  h.conv = OPEN(); h.optedOut = false; h.sent = []; h.touched = []; h.logged = [];
  h.sendResult = { id: "wamid.1" };
});

describe("what chats_send refuses", () => {
  it("refuses when the 24-hour window has closed", async () => {
    h.conv = { ...OPEN(), lastInboundAt: new Date(Date.now() - 25 * 3600_000).toISOString() };
    const out = await send().run({ phone: "919876543210", text: "hello" }) as { sent: boolean; reason: string };
    expect(out.sent).toBe(false);
    expect(out.reason).toMatch(/24|window|template/i);
    expect(h.sent, "nothing may be sent").toEqual([]);
  });

  it("refuses when the contact has never written to us", async () => {
    h.conv = { ...OPEN(), lastInboundAt: null };
    const out = await send().run({ phone: "919876543210", text: "hello" }) as { sent: boolean };
    expect(out.sent).toBe(false);
    expect(h.sent).toEqual([]);
  });

  it("refuses an opted-out contact", async () => {
    h.optedOut = true;
    const out = await send().run({ phone: "919876543210", text: "hello" }) as { sent: boolean; reason: string };
    expect(out.sent).toBe(false);
    expect(out.reason).toMatch(/opt/i);
    expect(h.sent).toEqual([]);
  });

  it("refuses when there is no conversation at all", async () => {
    h.conv = null;
    const out = await send().run({ phone: "910000000000", text: "hello" }) as { sent: boolean };
    expect(out.sent).toBe(false);
    expect(h.sent).toEqual([]);
  });

  it("requires text", async () => {
    await expect(send().run({ phone: "919876543210" })).rejects.toThrow(/text/i);
  });

  it("takes a phone and nothing that selects a group", () => {
    const props = Object.keys((send().inputSchema as { properties: Record<string, unknown> }).properties);
    for (const forbidden of ["filter", "segment", "tag", "all", "tenant"]) {
      expect(props.some(p => p.toLowerCase().includes(forbidden)), forbidden).toBe(false);
    }
  });
});

describe("what it does when it may", () => {
  it("sends, and records the message on the conversation", async () => {
    const out = await send().run({ phone: "919876543210", text: "On my way" }) as { sent: boolean };
    expect(out.sent).toBe(true);
    expect(h.sent[0].body).toBe("On my way");
    // Without this the agent's message is invisible in Live Chat and the
    // counsellor answers a question that was already answered.
    expect(h.logged).toContain("On my way");
    expect(h.touched).toContain("k1");
  });

  it("reports a Meta failure as a failure, not a success", async () => {
    h.sendResult = { error: "131049 — per-recipient marketing cap" };
    const out = await send().run({ phone: "919876543210", text: "hi" }) as { sent: boolean; reason: string };
    expect(out.sent).toBe(false);
    expect(out.reason).toContain("131049");
    expect(h.logged, "a dropped message must not appear as sent").toEqual([]);
  });
});

// QA #6 — Instagram and Messenger conversations live in the same table,
// keyed by a numeric IGSID/PSID. chats_list returned no platform, so an
// agent could not tell one from a phone number, and chats_send pushed it
// through the WhatsApp Cloud API — which accepts a well-formed numeric
// recipient and silently drops it. The tool reported sent: true and wrote
// the message into the thread the lead never received.
describe("chats_send only sends on WhatsApp", () => {
  it("refuses an Instagram conversation", async () => {
    h.conv = { ...OPEN(), platform: "instagram" };
    const out = await send().run({ phone: "17841400000000", text: "hi" }) as { sent: boolean; reason: string };
    expect(out.sent).toBe(false);
    expect(out.reason).toMatch(/instagram|whatsapp only|not a whatsapp/i);
    expect(h.sent).toEqual([]);
  });

  it("still sends on an explicit whatsapp conversation", async () => {
    h.conv = { ...OPEN(), platform: "whatsapp" };
    const out = await send().run({ phone: "919876543210", text: "hi" }) as { sent: boolean };
    expect(out.sent).toBe(true);
  });
});

// QA #13 — `Date.now() - t < WINDOW_MS` is true for any negative difference,
// so a timestamp in the future held the window open for ever.
describe("a future inbound timestamp does not hold the window open", () => {
  it("treats it as closed", async () => {
    h.conv = { ...OPEN(), lastInboundAt: new Date(Date.now() + 365 * 86400_000).toISOString() };
    const out = await send().run({ phone: "919876543210", text: "hi" }) as { sent: boolean };
    expect(out.sent).toBe(false);
  });
});

// QA #14 — the opt-out and window checks ran against the normalised phone,
// and the send went to the raw string.
describe("the number checked is the number sent to", () => {
  it("sends to the conversation's stored phone, not the caller's spelling", async () => {
    await send().run({ phone: " +91 98765-43210 ", text: "hi" });
    expect(h.sent[0].phone).toBe("919876543210");
  });
});

// QA #15 — an LLM passing a JSON number for a phone was told "phone is
// required", which is not what went wrong and invites an identical retry.
describe("a wrong type is reported as a wrong type", () => {
  it("says so for a numeric phone", async () => {
    await expect(send().run({ phone: 919876543210, text: "hi" })).rejects.toThrow(/string/i);
  });
});
