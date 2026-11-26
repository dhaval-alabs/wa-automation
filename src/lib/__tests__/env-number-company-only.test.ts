// The env number (META_WA_*) is the company's own line. Another workspace was
// shown it in Settings → Numbers as its "Connected number · env-managed", with
// the company's phone-number id, WABA id and app id (26 Nov 2026).
import { describe, it, expect, beforeEach, vi } from "vitest";

const H = vi.hoisted(() => ({ company: true }));

vi.mock("@/lib/routescope", () => ({ scoped: <T,>(h: T) => h }));
vi.mock("@/lib/platformcreds", () => ({ platformCredsAllowed: () => H.company }));
vi.mock("@/lib/channels", () => ({
  listChannels: async () => [],
  getChannel: async () => undefined, saveChannel: async () => ({}), deleteChannel: async () => {}, verifyWhatsappPhoneId: async () => ({ ok: true }),
}));
vi.mock("@/lib/embeddedsignup", () => ({ subscribeWaba: async () => ({ ok: true }) }));
vi.mock("@/lib/auth", () => ({ currentUser: async () => null, requireRoleAdmin: async () => true }));
vi.mock("@/lib/team", () => ({ logActivity: () => {} }));
vi.mock("@/lib/featuregate", () => ({ countGate: async () => null, tenantRowCount: async () => 0 }));

process.env.META_WA_ACCESS_TOKEN = "EAAtest-token";
process.env.META_WA_PHONE_NUMBER_ID = "1112638421941235";
process.env.META_WA_WABA_ID = "222333444";
process.env.META_WA_APP_ID = "555666777";

const { GET } = await import("../../app/api/admin/channels/route");
const read = async () => (await GET()).json();

beforeEach(() => { H.company = true; });

describe("Settings → Numbers and the company's env number", () => {
  it("the company workspace still sees its env number, never the token", async () => {
    const d = await read();
    expect(d.envMode).toBe(true);
    expect(d.envPrimary).toMatchObject({ phoneId: "1112638421941235", wabaId: "222333444", hasToken: true });
    expect(JSON.stringify(d)).not.toContain("EAAtest-token");
  });
  it("any other workspace sees nothing of it: no number, no ids, no env mode", async () => {
    H.company = false;
    const d = await read();
    expect(d).toEqual({ channels: [], envMode: false, envPrimary: null, envManaged: false });
    for (const id of ["1112638421941235", "222333444", "555666777"]) expect(JSON.stringify(d)).not.toContain(id);
  });
});
