// Settings → Numbers showed each line as "phone 1112638421941235 · waba …" —
// Meta's internal ids — so nobody could tell which number was which (27 Nov
// 2026). The list now carries each WhatsApp number's real, dialable number.
import { describe, it, expect, beforeEach, vi } from "vitest";

const H = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  numbers: new Map<string, string | null | "throw" | "hang">(),
  asked: [] as { phoneId: string; token: string }[],
}));

vi.mock("@/lib/routescope", () => ({ scoped: <T,>(h: T) => h }));
vi.mock("@/lib/platformcreds", () => ({ platformCredsAllowed: () => false }));
vi.mock("@/lib/channels", () => ({
  listChannels: async () => H.rows,
  displayNumberFor: async (c: { phoneId: string; token: string }) => {
    H.asked.push({ phoneId: c.phoneId, token: c.token });
    const n = H.numbers.get(c.phoneId);
    if (n === "throw") throw new Error("graph down");
    if (n === "hang") return new Promise(() => {});
    return n ?? null;
  },
  getChannel: async () => undefined, saveChannel: async () => ({}), deleteChannel: async () => {}, verifyWhatsappPhoneId: async () => ({ ok: true }),
}));
vi.mock("@/lib/embeddedsignup", () => ({ subscribeWaba: async () => ({ ok: true }) }));
vi.mock("@/lib/auth", () => ({ currentUser: async () => null, requireRoleAdmin: async () => true }));
vi.mock("@/lib/team", () => ({ logActivity: () => {} }));
vi.mock("@/lib/featuregate", () => ({ countGate: async () => null, tenantRowCount: async () => 0 }));

const { GET } = await import("../../app/api/admin/channels/route");
const read = async () => (await GET()).json() as Promise<{ channels: { phoneId: string; displayPhone: string | null; token: string }[] }>;
const wa = (phoneId: string, token = `EAAsecret-${phoneId}`) => ({ id: phoneId, kind: "whatsapp", name: `Line ${phoneId}`, phoneId, wabaId: "w1", token });

beforeEach(() => { H.rows = []; H.numbers.clear(); H.asked.length = 0; vi.useRealTimers(); });

describe("Settings → Numbers shows the real number", () => {
  it("each WhatsApp number carries the number Meta shows for it, looked up with its own token", async () => {
    H.rows = [wa("111"), wa("222")];
    H.numbers.set("111", "+91 93113 19007").set("222", "+91 98765 43210");
    const d = await read();
    expect(d.channels.map(c => c.displayPhone)).toEqual(["+91 93113 19007", "+91 98765 43210"]);
    expect(H.asked).toEqual([{ phoneId: "111", token: "EAAsecret-111" }, { phoneId: "222", token: "EAAsecret-222" }]);
  });
  it("the token is still never sent to the browser", async () => {
    H.rows = [wa("111")];
    H.numbers.set("111", "+91 93113 19007");
    expect(JSON.stringify(await read())).not.toContain("EAAsecret-111");
  });
  it("Instagram, Messenger and web chat are not looked up", async () => {
    H.rows = [{ ...wa("ig1"), kind: "instagram" }, { ...wa("web1"), kind: "webchat" }];
    const d = await read();
    expect(H.asked).toEqual([]);
    expect(d.channels.map(c => c.displayPhone)).toEqual([null, null]);
  });
  it("a failed lookup leaves that number blank and the list still loads", async () => {
    H.rows = [wa("111"), wa("222")];
    H.numbers.set("111", "throw").set("222", "+91 98765 43210");
    expect((await read()).channels.map(c => c.displayPhone)).toEqual([null, "+91 98765 43210"]);
  });
  it("a lookup that never answers does not hold the list up", async () => {
    vi.useFakeTimers();
    H.rows = [wa("111")];
    H.numbers.set("111", "hang");
    const p = read();
    await vi.advanceTimersByTimeAsync(3000);
    expect((await p).channels[0].displayPhone).toBeNull();
  });
});
