// Settings → Numbers → Personal chat: linking each team member's own WhatsApp
// line to their LeadSquared user, which is what a "Personal chat" tap reads.
//
// Admins only. Only this business's own personal lines can be linked — never an
// API, campaign or automatic number, never another business's — and only to a
// person LeadSquared lists as active. The number saved is the one WhatsApp
// reports for the line or, when WhatsApp can't say (a line that has dropped
// off the account, 11 Dec 2026), the person's mobile on their LeadSquared
// profile. Never one typed in. A line with neither is left unlinked and the
// rest are still saved. If LeadSquared users can't be read, nothing is saved.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  role: "admin" as "admin" | "member",
  settings: {} as Record<string, unknown>,
  users: [] as { id: string; email: string; firstName: string; lastName: string; active: boolean }[] | null,
  numbers: {} as Record<string, string | null>,
  mobiles: {} as Record<string, string | null>,
  logged: [] as string[],
}));

vi.mock("../auth", () => ({
  currentUser: async () => ({ email: "a@x.com", role: h.role }),
  requireRoleAdmin: async () => h.role === "admin",
}));
vi.mock("../routescope", () => ({ scoped: <T,>(fn: T) => fn }));
vi.mock("../team", () => ({ logActivity: (_u: unknown, action: string, detail: string) => { h.logged.push(`${action}: ${detail}`); } }));
vi.mock("../store", () => ({
  getSetting: async (k: string, fb: unknown) => (k in h.settings ? h.settings[k] : fb),
  setSetting: async (k: string, v: unknown) => { h.settings[k] = v; },
}));
vi.mock("../leadsquared", () => ({
  lsqUsers: async () => h.users,
  lsqConfigured: async () => true,
  lsqUserMobile: async (id: string) => h.mobiles[id] ?? null,
}));
vi.mock("../channels", () => ({
  listChannels: async () => [
    { id: "ch-asha", name: "Asha Verma", kind: "whatsapp", active: true, coex: true, mode: "manual", team: "sales", phoneId: "p1", token: "t" },
    { id: "ch-ops", name: "Saman", kind: "whatsapp", active: true, coex: true, mode: "manual", team: "ops", phoneId: "p2", token: "t" },
    { id: "ch-api", name: "Organic", kind: "whatsapp", active: true, coex: false, mode: "full", team: "api", phoneId: "p3", token: "t" },
    { id: "ch-camp", name: "Masterclass", kind: "whatsapp", active: true, coex: false, mode: "broadcast", team: "api", phoneId: "p4", token: "t" },
  ],
  displayNumberFor: async (c: { phoneId: string }) => h.numbers[c.phoneId] ?? null,
}));

const { GET, POST } = await import("../../app/api/admin/personal-chat/route");
const { LINES_SETTING } = await import("../personallines");

const post = (links: Record<string, string>) => POST(new Request("https://x/api/admin/personal-chat", { method: "POST", body: JSON.stringify({ links }) }));

beforeEach(() => {
  h.role = "admin"; h.settings = {}; h.logged = [];
  h.users = [
    { id: "u1", email: "asha.verma@x.com", firstName: "Asha", lastName: "Verma", active: true },
    { id: "u2", email: "saman@x.com", firstName: "Saman", lastName: "K", active: true },
    { id: "u3", email: "gone@x.com", firstName: "Gone", lastName: "Away", active: false },
  ];
  h.numbers = { p1: "+91 98000 00001", p2: "+91 98000 00002" };
  h.mobiles = {};
});

describe("GET", () => {
  it("is for admins only", async () => {
    h.role = "member";
    expect((await GET()).status).toBe(403);
  });

  it("lists only personal lines, with a suggested owner and only the last 4 digits", async () => {
    h.settings[LINES_SETTING] = { "ch-ops": { email: "saman@x.com", number: "919800000002" } };
    const d = await (await GET()).json();
    expect(d.lines.map((l: { channelId: string }) => l.channelId)).toEqual(["ch-asha", "ch-ops"]);
    expect(d.lines[0]).toMatchObject({ name: "Asha Verma", team: "sales", email: null, suggestion: "asha.verma@x.com" });
    expect(d.lines[1]).toMatchObject({ email: "saman@x.com", last4: "0002" });
    expect(JSON.stringify(d)).not.toContain("919800000002");
    expect(d.people).toEqual([{ email: "asha.verma@x.com", name: "Asha Verma" }, { email: "saman@x.com", name: "Saman K" }]);
  });

  it("says which lines use a number from LeadSquared", async () => {
    h.settings[LINES_SETTING] = { "ch-asha": { email: "asha.verma@x.com", number: "919800000009", source: "leadsquared" } };
    const d = await (await GET()).json();
    expect(d.lines[0]).toMatchObject({ channelId: "ch-asha", last4: "0009", numberFrom: "leadsquared" });
    expect(d.lines[1].numberFrom).toBeNull();
  });

  it("says when LeadSquared users can't be read", async () => {
    h.users = null;
    const d = await (await GET()).json();
    expect(d.usersRead).toBe(false);
  });
});

describe("POST", () => {
  it("is for admins only, and saves nothing otherwise", async () => {
    h.role = "member";
    expect((await post({ "ch-asha": "asha.verma@x.com" })).status).toBe(403);
    expect(h.settings).toEqual({});
  });

  it("links a line to an active person with the number WhatsApp reports", async () => {
    const res = await post({ "ch-asha": "Asha.Verma@x.com" });
    expect(res.status).toBe(200);
    expect(h.settings[LINES_SETTING]).toEqual({ "ch-asha": { email: "asha.verma@x.com", number: "919800000001" } });
    expect(h.logged).toEqual(["personal_chat.link: Asha Verma → asha.verma@x.com"]);
  });

  it("unlinks with a blank", async () => {
    h.settings[LINES_SETTING] = { "ch-asha": { email: "asha.verma@x.com", number: "919800000001" } };
    await post({ "ch-asha": "" });
    expect(h.settings[LINES_SETTING]).toEqual({});
  });

  it("refuses an API or campaign number, or one that isn't this business's", async () => {
    for (const id of ["ch-api", "ch-camp", "ch-someone-elses"]) {
      const res = await post({ [id]: "asha.verma@x.com" });
      expect(res.status).toBe(400);
    }
    expect(h.settings).toEqual({});
  });

  it("refuses someone who isn't an active LeadSquared user", async () => {
    expect((await post({ "ch-asha": "gone@x.com" })).status).toBe(400);
    expect((await post({ "ch-asha": "stranger@x.com" })).status).toBe(400);
    expect(h.settings).toEqual({});
  });

  it("saves nothing when LeadSquared can't be read", async () => {
    h.users = null;
    expect((await post({ "ch-asha": "asha.verma@x.com" })).status).toBe(502);
    expect(h.settings).toEqual({});
  });

  it("when WhatsApp can't say the line's number, uses the chosen person's mobile from LeadSquared and says so", async () => {
    h.numbers = {};
    h.mobiles = { u1: "919800000009", u2: "919800000008" };
    const res = await post({ "ch-asha": "asha.verma@x.com" });
    expect(res.status).toBe(200);
    expect(h.settings[LINES_SETTING]).toEqual({ "ch-asha": { email: "asha.verma@x.com", number: "919800000009", source: "leadsquared" } });
    const d = await res.json();
    expect(d.fromLeadSquared).toEqual(["Asha Verma"]);
    expect(d.notLinked).toEqual([]);
  });

  it("prefers WhatsApp's number over LeadSquared's", async () => {
    h.mobiles = { u1: "919800000009" };
    await post({ "ch-asha": "asha.verma@x.com" });
    expect(h.settings[LINES_SETTING]).toEqual({ "ch-asha": { email: "asha.verma@x.com", number: "919800000001" } });
  });

  it("a line with no number on WhatsApp or LeadSquared is left unlinked, and the rest are still saved", async () => {
    h.numbers = { p2: "+91 98000 00002" };
    const res = await post({ "ch-asha": "asha.verma@x.com", "ch-ops": "saman@x.com" });
    expect(res.status).toBe(200);
    expect(h.settings[LINES_SETTING]).toEqual({ "ch-ops": { email: "saman@x.com", number: "919800000002" } });
    const d = await res.json();
    expect(d.notLinked).toEqual(["Asha Verma"]);
    expect(h.logged).toEqual(["personal_chat.link: Saman → saman@x.com"]);
  });

  it("an unreadable line keeps what it was linked to before rather than losing it", async () => {
    h.settings[LINES_SETTING] = { "ch-asha": { email: "asha.verma@x.com", number: "919800000001" } };
    h.numbers = {};
    await post({ "ch-asha": "saman@x.com" });
    expect(h.settings[LINES_SETTING]).toEqual({ "ch-asha": { email: "asha.verma@x.com", number: "919800000001" } });
  });

  it("keeps the other lines when one is changed", async () => {
    h.settings[LINES_SETTING] = { "ch-ops": { email: "saman@x.com", number: "919800000002" } };
    await post({ "ch-asha": "asha.verma@x.com" });
    expect(Object.keys(h.settings[LINES_SETTING] as object).sort()).toEqual(["ch-asha", "ch-ops"]);
  });
});
