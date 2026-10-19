// The human gate.
//
// broadcasts_create and sequences_enroll_segment do not act. They validate,
// write a row, and hand back a URL. The reason is not that writes are scary
// — contacts_opt_out is a write and is direct — but that a delivered
// WhatsApp message cannot be recalled, and at thousands of recipients one
// bad message costs the WABA rather than the campaign.
//
// The property worth testing is NEGATIVE: whatever these tools do, they must
// not send. A later refactor that wires them to the real sender is exactly
// the mistake this gate exists to prevent, so the tests assert the sender
// was never called at all.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  proposals: [] as Record<string, unknown>[],
  broadcastCalls: 0,
  enrollCalls: 0,
  audience: 2412,
  templates: [{ name: "diwali_offer", status: "APPROVED" }] as { name: string; status: string }[],
}));

vi.mock("../supabase", () => {
  const o: Record<string, unknown> = {};
  o.from = () => o;
  o.select = () => o;
  o.eq = () => o;
  o.insert = (row: Record<string, unknown>) => { h.proposals.push(row); return o; };
  o.single = async () => ({ data: { id: "p-1", ...h.proposals[h.proposals.length - 1] }, error: null });
  o.maybeSingle = async () => ({ data: h.proposals[0] ?? null, error: null });
  return { db: () => o };
});
// If either of these is ever called from a gated tool, the gate is gone.
vi.mock("../whatsapp", () => ({
  sendTemplateSingle: async () => { h.broadcastCalls += 1; return { id: "x" }; },
  fetchTemplates: async () => h.templates,
}));
vi.mock("../sequences", () => ({
  enroll: async () => { h.enrollCalls += 1; },
  listSequences: async () => [{ id: "s1", name: "RNR follow-up", active: true, channelId: "ch1" }],
}));
vi.mock("../store", () => ({
  listContacts: async () => ({ data: [], total: h.audience }),
  // The preview now counts the way the dispatch does — status "active" only.
  recipientsForAudience: async () => Array.from({ length: h.audience }, (_, i) => ({ phone: `9100000${i}`, fullName: "" })),
}));
vi.mock("../channels", () => ({
  getChannel: async (id: string) => (id === "ch1" ? { id: "ch1", name: "PPC SM", active: true, token: "t", phoneId: "1" } : null),
  explicitDefaultChannel: async () => ({ id: "ch1", name: "PPC SM", active: true, isDefault: true, token: "t", phoneId: "1" }),
}));

const { GATED_TOOLS } = await import("../mcp/tools/gated");
const tool = (n: string) => GATED_TOOLS.find(t => t.name === n)!;

beforeEach(() => { h.proposals = []; h.broadcastCalls = 0; h.enrollCalls = 0; h.audience = 2412; });

describe("a gated tool never acts", () => {
  it("broadcasts_create sends nothing", async () => {
    await tool("broadcasts_create").run({ template: "diwali_offer", channel_id: "ch1" });
    expect(h.broadcastCalls, "the gate is gone — it actually sent").toBe(0);
  });

  it("sequences_enroll_segment enrols nobody", async () => {
    await tool("sequences_enroll_segment").run({ sequence_id: "s1", tag: "hot" });
    expect(h.enrollCalls, "the gate is gone — it actually enrolled").toBe(0);
  });

  it("says plainly that nobody was messaged", async () => {
    const out = await tool("broadcasts_create").run({ template: "diwali_offer", channel_id: "ch1" }) as { sent: boolean; detail: string };
    expect(out.sent).toBe(false);
    expect(out.detail.toLowerCase()).toContain("nobody");
  });

  it("returns a URL a human can open", async () => {
    const out = await tool("broadcasts_create").run({ template: "diwali_offer", channel_id: "ch1" }) as { review_url: string };
    expect(out.review_url).toMatch(/\/admin\/proposals\//);
  });
});

describe("what the proposal records", () => {
  it("stores the tool and its arguments verbatim, so the thing confirmed is the thing that runs", async () => {
    await tool("broadcasts_create").run({ template: "diwali_offer", channel_id: "ch1" });
    expect(h.proposals[0].tool).toBe("broadcasts_create");
    expect((h.proposals[0].args as Record<string, unknown>).template).toBe("diwali_offer");
  });

  it("stores how many people it would reach", async () => {
    await tool("broadcasts_create").run({ template: "diwali_offer", channel_id: "ch1" });
    expect((h.proposals[0].preview as Record<string, unknown>).audience).toBe(2412);
  });
});

describe("validation happens BEFORE a human is asked", () => {
  it("refuses a template that is not approved", async () => {
    // Asking somebody to confirm a send that cannot work wastes their
    // attention and teaches them to click through.
    h.templates = [{ name: "diwali_offer", status: "PENDING" }];
    const out = await tool("broadcasts_create").run({ template: "diwali_offer", channel_id: "ch1" }) as { error?: string; sent: boolean };
    expect(out.sent).toBe(false);
    expect(String(out.error)).toMatch(/approved|PENDING/i);
    expect(h.proposals, "no proposal should be raised").toEqual([]);
    h.templates = [{ name: "diwali_offer", status: "APPROVED" }];
  });

  it("refuses an audience of nobody", async () => {
    h.audience = 0;
    const out = await tool("broadcasts_create").run({ template: "diwali_offer", channel_id: "ch1" }) as { sent: boolean; error?: string };
    expect(out.sent).toBe(false);
    expect(h.proposals).toEqual([]);
  });

  it("requires a template", async () => {
    await expect(tool("broadcasts_create").run({ channel_id: "ch1" })).rejects.toThrow(/template/i);
  });
});
