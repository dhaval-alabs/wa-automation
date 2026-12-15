// The platform's alert number belongs to whoever runs Mindbird.
//
// The hourly sweep (drainHealthAlerts) sends every failure on the platform,
// every business's numbers included, to ONE number, read with
// getPlatformSetting("alert_phone"). The Settings card wrote it with the
// workspace-scoped setSetting, which only reached that platform row because
// the company's workspace IS the row platformsettings pins. Two things followed
// once the owner moved to their own business (9 Dec 2026):
//   - an Analytix Labs admin could point the platform's alerts, with other
//     businesses' number failures in them, at any phone they liked;
//   - the owner, saving from their own card, wrote a row nothing ever read.
// So: owner only, and through the platform helpers.
import { describe, it, expect, vi, beforeEach } from "vitest";

const H = vi.hoisted(() => ({
  owner: false,
  platform: {} as Record<string, unknown>,
  workspace: {} as Record<string, unknown>,
}));

vi.mock("@/lib/auth", () => ({
  currentUser: async () => ({ email: "a@b.test", name: "A", role: "admin", tenantId: "00000000-0000-0000-0000-000000000001" }),
  requireRoleAdmin: async () => true,
  isPlatformOwner: async () => H.owner,
}));
vi.mock("@/lib/routescope", () => ({ scoped: <T,>(h: T) => h }));
vi.mock("@/lib/team", () => ({ logActivity: () => {} }));
vi.mock("@/lib/health", () => ({ runHealthChecks: async () => [], acceptTemplates: async () => ({ accepted: [] }) }));
vi.mock("@/lib/store", () => ({
  getSetting: async (k: string, d: unknown) => (k in H.workspace ? H.workspace[k] : d),
  setSetting: async (k: string, v: unknown) => { H.workspace[k] = v; },
}));
vi.mock("@/lib/platformsettings", () => ({
  getPlatformSetting: async (k: string, d: unknown) => (k in H.platform ? H.platform[k] : d),
  setPlatformSetting: async (k: string, v: unknown) => { H.platform[k] = v; },
}));

const post = (body: unknown) => new Request("http://x/api/admin/health", { method: "POST", body: JSON.stringify(body) });

beforeEach(() => {
  H.owner = false;
  H.platform = { alert_phone: "919876501213" };
  H.workspace = {};
  vi.resetModules();
});

describe("a business admin (not the platform owner)", () => {
  it("is not shown the platform's alert number", async () => {
    const { GET } = await import("@/app/api/admin/health/route");
    const d = await (await GET(new Request("http://x/api/admin/health"))).json();
    expect(JSON.stringify(d)).not.toContain("1213");
    expect(d.canSetAlertPhone).toBe(false);
  });

  it("cannot change it, and nothing is written anywhere", async () => {
    const { POST } = await import("@/app/api/admin/health/route");
    const r = await POST(post({ alertPhone: "911111122222" }));
    expect(r.status).toBe(403);
    expect(H.platform.alert_phone).toBe("919876501213");
    expect(H.workspace.alert_phone).toBeUndefined();
  });

  it("can still keep their own allowed-apps list (control)", async () => {
    const { POST } = await import("@/app/api/admin/health/route");
    const r = await POST(post({ allowedAppIds: "481783677132218" }));
    expect(r.status).toBe(200);
    expect(H.workspace.waba_allowed_app_ids).toEqual(["481783677132218"]);
  });
});

describe("the platform owner", () => {
  it("sees the number the alert sweep actually uses", async () => {
    H.owner = true;
    const { GET } = await import("@/app/api/admin/health/route");
    const d = await (await GET(new Request("http://x/api/admin/health"))).json();
    expect(d.alertPhone).toBe("919876501213");
    expect(d.canSetAlertPhone).toBe(true);
  });

  it("saves it where the alert sweep reads it", async () => {
    H.owner = true;
    const { POST } = await import("@/app/api/admin/health/route");
    const r = await POST(post({ alertPhone: "+91 99999 00000" }));
    expect(r.status).toBe(200);
    expect(H.platform.alert_phone).toBe("919999900000");
    expect(H.workspace.alert_phone).toBeUndefined();
  });
});
