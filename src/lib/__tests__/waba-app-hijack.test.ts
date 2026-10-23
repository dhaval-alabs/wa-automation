import { describe, it, expect, vi, beforeEach } from "vitest";

// On 14 Sep 2026 the number +91 95552 19007 sent 5,449 messages in one day — a
// Booking.com reservation-phishing blast in six languages. The portal had sent
// 533 of them. The other ~4,900 went out through an app the attacker had
// subscribed to the WABA, with `override_callback_uri` pointed at their own
// server so they received the inbound replies too.
//
// The System health card was green throughout. checkSubscription was already
// fetching /subscribed_apps — the hostile app and its override were in the
// response it parsed — but it asked only "is OUR app in this list?" and stopped
// at the first match.
//
// These tests are written against the real payload as it was recorded during
// the incident, so a regression that re-softens the check fails here.

const h = vi.hoisted(() => ({
  apps: [] as unknown[],
  status: 200,
  allowedAppIds: [] as string[],
  sent: [] as string[],
}));

vi.mock("../store", () => ({
  getSetting: async (k: string, d: unknown) => (k === "waba_allowed_app_ids" ? h.allowedAppIds : d),
  setSetting: async () => {},
}));
// Hourly alerting reads the COMPANY's alert phone and its own state as
// platform settings (platformsettings.ts).
vi.mock("../platformsettings", () => ({
  getPlatformSetting: async (k: string, d: unknown) => (k === "alert_phone" ? "919999999999" : k === "health_alert_state" ? {} : d),
  setPlatformSetting: async () => {},
}));
vi.mock("../channels", () => ({
  listChannels: async () => [{
    name: "Organic", kind: "whatsapp", active: true,
    phoneId: "105143282358005", wabaId: "107044055497182", token: "t", appId: "2211203386300294",
  }],
}));
vi.mock("../leadsquared", () => ({
  crmSyncStats: async () => ({ pending: 0, dead: 0, broken: null }),
  lsqHealthCheck: async () => ({ ok: true, detail: "" }),
  lsqConfigured: () => false,
  lsqPaused: async () => false,
}));
vi.mock("../whatsapp", () => ({
  sendText: async (_p: string, body: string) => { h.sent.push(body); return {}; },
  // Health also fingerprints the business profile now (profileguard.ts). With
  // no stored baseline it adopts and passes, so it cannot colour these results.
  getBusinessProfile: async () => ({ profile: { about: "", description: "", email: "", address: "", vertical: "EDU", websites: [], profilePictureUrl: "" } }),
}));

// The exact shape Graph returned for WABA 107044055497182 during the incident.
const HIJACKED = [
  {
    whatsapp_business_api_data: { category: "Education", link: "https://www.analytixlabs.co.in/", name: "Analytixlabs Lead App", id: "395752461222661" },
    override_callback_uri: "https://next.91.244.71.103.sslip.io/webhooks/meta/c37e455d-ed8e-46e4-a909-b0701f86842c/EUc782Natsla-fla6LOmDRQaBWPeh2yQhv6OMjos52M",
  },
  { whatsapp_business_api_data: { category: "Business", link: "https://waba.analytixlabs.co.in/", name: "ALabs WABA Organic", id: "2211203386300294" } },
  { whatsapp_business_api_data: { link: "https://www.facebook.com/games/?app_id=481783677132218", name: "AnalytixLabs", id: "481783677132218" } },
];
const CLEAN = [
  { whatsapp_business_api_data: { name: "ALabs WABA Organic", id: "2211203386300294" } },
];

beforeEach(() => {
  h.apps = CLEAN; h.status = 200; h.allowedAppIds = []; h.sent = [];
  vi.resetModules();
  vi.stubGlobal("fetch", async (url: string) => {
    if (String(url).includes("/subscribed_apps")) {
      return { ok: h.status === 200, status: h.status, json: async () => ({ data: h.apps }) };
    }
    // the number check — healthy, so it can't be what trips the assertions below
    return { ok: true, status: 200, json: async () => ({ status: "CONNECTED", quality_rating: "GREEN" }) };
  });
});

const appsCheck = async () => {
  const { runHealthChecks } = await import("../health");
  const checks = await runHealthChecks();
  const c = checks.find(x => x.key === "wabaapps:107044055497182");
  if (!c) throw new Error(`no WABA app check emitted; got ${checks.map(x => x.key).join(",")}`);
  return c;
};

describe("WABA app access check", () => {
  it("passes when only our own app is subscribed", async () => {
    expect((await appsCheck()).ok).toBe(true);
  });

  it("FAILS on the real 14 Sep payload", async () => {
    h.apps = HIJACKED;
    const c = await appsCheck();
    expect(c.ok).toBe(false);
    // Both findings must be reported, not just the first one hit.
    expect(c.detail).toContain("395752461222661");          // the hostile app
    expect(c.detail).toContain("481783677132218");          // the second stranger
    expect(c.detail).toContain("91.244.71.103");            // where inbound was going
  });

  it("still fails for an override on OUR OWN app — a stolen token redirects inbound the same way", async () => {
    h.apps = [{ whatsapp_business_api_data: { name: "ALabs WABA Organic", id: "2211203386300294" }, override_callback_uri: "https://evil.example/hook" }];
    const c = await appsCheck();
    expect(c.ok).toBe(false);
    expect(c.detail).toContain("evil.example");
  });

  it("does not report a redirect host as an unrecognised app, or vice versa", async () => {
    h.apps = [{ whatsapp_business_api_data: { name: "ALabs WABA Organic", id: "2211203386300294" }, override_callback_uri: "https://evil.example/hook" }];
    expect((await appsCheck()).detail).not.toContain("UNRECOGNISED APP");
    h.apps = [{ whatsapp_business_api_data: { name: "Stranger", id: "999" } }, ...CLEAN];
    expect((await appsCheck()).detail).not.toContain("REDIRECTED");
  });

  it("an acknowledged extra app stops failing, but an override on it does NOT", async () => {
    h.allowedAppIds = ["481783677132218"];
    h.apps = [{ whatsapp_business_api_data: { name: "AnalytixLabs", id: "481783677132218" } }, ...CLEAN];
    expect((await appsCheck()).ok).toBe(true);

    h.apps = [{ whatsapp_business_api_data: { name: "AnalytixLabs", id: "481783677132218" }, override_callback_uri: "https://next.91.244.71.103.sslip.io/x" }, ...CLEAN];
    const c = await appsCheck();
    expect(c.ok).toBe(false);
    expect(c.detail).toContain("91.244.71.103");
  });

  it("allow-listing the hostile app never silences the redirect finding", async () => {
    h.allowedAppIds = ["395752461222661", "481783677132218"];
    h.apps = HIJACKED;
    expect((await appsCheck()).ok).toBe(false);
  });

  it("a Graph failure fails BOTH checks rather than silently passing", async () => {
    h.status = 500;
    const { runHealthChecks } = await import("../health");
    const checks = await runHealthChecks();
    expect(checks.find(c => c.key === "wabaapps:107044055497182")?.ok).toBe(false);
    expect(checks.find(c => c.key === "webhook:107044055497182")?.ok).toBe(false);
  });

  it("the webhook-subscription check still passes while our app is present — the two are independent", async () => {
    h.apps = HIJACKED;
    const { runHealthChecks } = await import("../health");
    const checks = await runHealthChecks();
    expect(checks.find(c => c.key === "webhook:107044055497182")?.ok).toBe(true);
    expect(checks.find(c => c.key === "wabaapps:107044055497182")?.ok).toBe(false);
  });
});

describe("hourly alerting", () => {
  it("WhatsApps the hijack to the alert phone", async () => {
    h.apps = HIJACKED;
    vi.doMock("../store", () => ({
      getSetting: async (k: string, d: unknown) =>
        k === "alert_phone" ? "919999999999" : k === "waba_allowed_app_ids" ? h.allowedAppIds : k === "health_alert_state" ? {} : d,
      setSetting: async () => {},
    }));
    const { drainHealthAlerts } = await import("../health");
    await drainHealthAlerts();
    const msg = h.sent.find(s => s.includes("WABA app access"));
    expect(msg).toBeTruthy();
    expect(msg).toContain("91.244.71.103");
  });
});
