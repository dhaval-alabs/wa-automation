// A tap on a "Personal chat" button, end to end through the reads and writes
// (the rules themselves are in personal-chat.test.ts).
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  links: {} as Record<string, { tenantId: string; phone: string }>,
  settings: {} as Record<string, unknown>,
  contact: null as null | { phone: string; name: string; attributes: Record<string, string> },
  conv: null as null | { channelId: string | null; name?: string },
  lead: { reached: true, leadId: "L1", ownerEmail: null as string | null } as { reached: boolean; leadId: string | null; ownerEmail: string | null },
  leadPromise: null as null | Promise<unknown>,
  users: [] as { id: string; email: string; firstName: string; lastName: string; active: boolean }[] | null,
  paused: false,
  tenants: [] as string[],
  attrs: [] as { phone: string; attrs: Record<string, string> }[],
  owners: [] as { leadId: string; userId: string }[],
}));

vi.mock("../links", () => ({ linkRecipient: async (code: string) => h.links[code] ?? null }));
vi.mock("../tenantcontext", () => ({
  withTenantIfEnabled: async (t: string, fn: () => Promise<unknown>) => { h.tenants.push(t); return fn(); },
}));
vi.mock("../channels", () => ({
  listChannels: async () => [
    { id: "ch-asha", name: "Asha", kind: "whatsapp", active: true, coex: true, mode: "manual", team: "sales" },
    { id: "ch-ravi", name: "Ravi", kind: "whatsapp", active: true, coex: true, mode: "manual", team: "sales" },
    { id: "ch-ops", name: "Ops", kind: "whatsapp", active: true, coex: true, mode: "manual", team: "ops" },
    { id: "ch-moved", name: "Moved", kind: "whatsapp", active: true, coex: true, mode: "manual", team: "api" },
    { id: "ch-api", name: "Organic", kind: "whatsapp", active: true, coex: false, mode: "full", team: "api" },
  ],
}));
vi.mock("../store", () => ({
  getSetting: async (k: string, fb: unknown) => (k in h.settings ? h.settings[k] : fb),
  setSetting: async (k: string, v: unknown) => { h.settings[k] = v; },
  getContactByPhoneLoose: async () => h.contact,
  getConversationByPhone: async () => h.conv,
  setContactAttributes: async (phone: string, attrs: Record<string, string>) => { h.attrs.push({ phone, attrs }); },
}));
vi.mock("../leadsquared", () => ({
  lookupLeadOwner: async () => (h.leadPromise ? h.leadPromise : h.lead),
  lsqUsers: async () => h.users,
  lsqPaused: async () => h.paused,
  setLeadOwner: async (leadId: string, userId: string) => { h.owners.push({ leadId, userId }); return true; },
}));

const { personalChatTap, resetPersonalChatMemo } = await import("../personalchattap");
const { LINES_SETTING, TURN_SETTING } = await import("../personallines");
const { personalTarget } = await import("../personalchat");

const TARGET = personalTarget("Hi, I'm {name}. Can we talk?");

beforeEach(() => {
  resetPersonalChatMemo();
  h.links = { abc12345: { tenantId: "t-1", phone: "919811112222" } };
  h.settings = {
    [LINES_SETTING]: {
      "ch-asha": { email: "asha@x.com", number: "919800000001" },
      "ch-ravi": { email: "ravi@x.com", number: "919800000002" },
      "ch-ops": { email: "ops@x.com", number: "919800000003" },
      "ch-moved": { email: "moved@x.com", number: "919800000004" },
    },
  };
  h.contact = { phone: "919811112222", name: "neha sharma", attributes: {} };
  h.conv = { channelId: "ch-api" };
  h.lead = { reached: true, leadId: "L1", ownerEmail: null };
  h.leadPromise = null;
  h.users = [
    { id: "u-asha", email: "asha@x.com", firstName: "Asha", lastName: "", active: true },
    { id: "u-ravi", email: "ravi@x.com", firstName: "Ravi", lastName: "", active: true },
    { id: "u-ops", email: "ops@x.com", firstName: "Ops", lastName: "", active: true },
  ];
  h.paused = false;
  h.tenants = []; h.attrs = []; h.owners = [];
});

const msg = encodeURIComponent("Hi, I'm Neha. Can we talk?");

describe("a tap on Personal chat", () => {
  it("opens the LeadSquared owner's WhatsApp, in the link's own business, changing nothing", async () => {
    h.lead.ownerEmail = "ravi@x.com";
    const r = await personalChatTap("abc12345", TARGET);
    expect(r.url).toBe(`https://wa.me/919800000002?text=${msg}`);
    expect(r.followUp).toBeNull();
    expect(h.tenants).toEqual(["t-1"]);
    expect(h.settings[TURN_SETTING]).toBeUndefined();
    expect(h.attrs).toEqual([]);
  });

  it("a lead nobody owns gets the next sales member, who becomes the owner", async () => {
    h.settings[TURN_SETTING] = 1;
    const r = await personalChatTap("abc12345", TARGET);
    expect(r.url).toBe(`https://wa.me/919800000002?text=${msg}`);
    expect(h.settings[TURN_SETTING]).toBe(2);
    expect(h.attrs).toContainEqual({ phone: "919811112222", attrs: { personal_chat_email: "ravi@x.com" } });
    expect(r.followUp).toBeTypeOf("function");
    await r.followUp!();
    expect(h.owners).toEqual([{ leadId: "L1", userId: "u-ravi" }]);
    expect(h.attrs).toContainEqual({ phone: "919811112222", attrs: { lsq_owner_email: "ravi@x.com" } });
    expect(h.tenants.every(t => t === "t-1")).toBe(true);
  });

  it("a second tap of the same link goes to the same person without taking another turn", async () => {
    const a = await personalChatTap("abc12345", TARGET);
    const b = await personalChatTap("abc12345", TARGET);
    expect(b.url).toBe(a.url);
    expect(h.settings[TURN_SETTING]).toBe(1);
    expect(b.followUp).toBeNull();
  });

  it("with LeadSquared sync paused, the owner is left alone", async () => {
    h.paused = true;
    const r = await personalChatTap("abc12345", TARGET);
    await r.followUp?.();
    expect(h.owners).toEqual([]);
  });

  it("when LeadSquared is slow, the lead still gets a chat and no owner is changed", async () => {
    h.leadPromise = new Promise(() => undefined);   // never answers
    const r = await personalChatTap("abc12345", TARGET, { waitMs: 20 });
    expect(r.url).toMatch(/^https:\/\/wa\.me\/91980000000[12]\?/);
    expect(r.followUp).toBeNull();
  });

  it("never opens an ops line by turn, nor a line that has since moved to the API team", async () => {
    for (let turn = 0; turn < 6; turn++) {
      resetPersonalChatMemo();
      h.settings[TURN_SETTING] = turn;
      const r = await personalChatTap("abc12345", TARGET);
      expect(r.url).toMatch(/^https:\/\/wa\.me\/91980000000[12]\?/);
    }
  });

  it("an unknown link, or a business with no linked lines, gets no chat", async () => {
    expect((await personalChatTap("nope0000", TARGET)).url).toBeNull();
    h.settings = {};
    expect((await personalChatTap("abc12345", TARGET)).url).toBeNull();
  });
});
