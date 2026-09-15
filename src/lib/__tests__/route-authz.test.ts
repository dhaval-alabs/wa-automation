import { describe, it, expect, vi, beforeEach } from "vitest";

// Route-level authorization tests. There is no other test in this repo that
// imports a route.ts handler directly — every other test exercises pure lib
// functions. That gap is exactly how this bug shipped: 900+ passing tests, and
// not one of them called an /api/admin/* handler as an anonymous or
// under-privileged caller. Four handlers had NO server-side authorization at
// all, or used requireAdmin() (only "is anyone signed in") where the UI's own
// tab model — and the handler's own blast radius — required requireRoleAdmin()
// ("is this an admin"). Two of them are exactly how the 14 Sep 2026 hijack
// created its 35 phishing templates and rewrote the business profile, MINUS
// any need for Business Manager access: a valid session cookie was enough.
//
// Each test proves not just the HTTP status, but that the Meta-facing call
// never fires when the gate rejects — a 403 that still reaches Meta before
// returning would be exactly as dangerous as no gate at all.

const auth = vi.hoisted(() => ({ role: null as "admin" | "lead" | "member" | null }));
vi.mock("../auth", () => ({
  currentUser: async () => (auth.role ? { email: "u@x.com", name: "U", role: auth.role } : null),
  requireAdmin: async () => auth.role !== null,
  requireRoleAdmin: async () => auth.role === "admin",
}));

const wa = vi.hoisted(() => ({
  createTemplate: vi.fn(async () => ({ id: "t1", status: "PENDING" })),
  deleteTemplate: vi.fn(async () => ({ success: true })),
  uploadSampleMedia: vi.fn(async () => ({ handle: "h1" })),
  getBusinessProfile: vi.fn(async () => ({ profile: { about: "", description: "", websites: [] } })),
  updateBusinessProfile: vi.fn(async () => ({ success: true })),
  setProfilePicture: vi.fn(async () => ({ success: true })),
}));
vi.mock("../whatsapp", () => wa);

vi.mock("../channels", () => ({ credsFor: async () => ({ phoneId: "p1", wabaId: "w1", token: "t" }) }));
vi.mock("../team", () => ({ logActivity: vi.fn() }));
vi.mock("../links", () => ({
  setTemplateMeta: async () => {}, siteUrl: () => "https://x.example", siteUrlUsable: () => true,
  trackingOrigin: () => "https://x.example",
}));
vi.mock("../profileguard", () => ({ adoptProfile: async () => {} }));
vi.mock("../templateguard", () => ({ adoptTemplates: async () => {} }));

const broadcast = vi.hoisted(() => ({
  runBroadcast: vi.fn(async () => ({ success: true, totalRecipients: 1, status: "sent" })),
}));
vi.mock("../broadcast", () => ({ runBroadcast: broadcast.runBroadcast, BroadcastError: class extends Error {} }));
vi.mock("../audience", () => ({ consentMissing: async () => new Set() }));
vi.mock("../store", () => ({ recipientsForAudience: async () => [] }));

beforeEach(() => { auth.role = null; vi.clearAllMocks(); });

const jsonReq = (body: unknown) => new Request("https://x/api", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

describe("POST /api/admin/templates — create", () => {
  it("rejects an anonymous caller and never reaches Meta", async () => {
    const { POST } = await import("../../app/api/admin/templates/route");
    const res = await POST(jsonReq({ name: "phish", bodyText: "hi" }));
    expect(res.status).toBe(403);
    expect(wa.createTemplate).not.toHaveBeenCalled();
  });

  it("rejects a signed-in MEMBER — templates is not a member capability", async () => {
    auth.role = "member";
    const { POST } = await import("../../app/api/admin/templates/route");
    const res = await POST(jsonReq({ name: "phish", bodyText: "hi" }));
    expect(res.status).toBe(403);
    expect(wa.createTemplate).not.toHaveBeenCalled();
  });

  it("rejects a team LEAD too — this is an admin-only capability, not a seniority one", async () => {
    auth.role = "lead";
    const { POST } = await import("../../app/api/admin/templates/route");
    const res = await POST(jsonReq({ name: "phish", bodyText: "hi" }));
    expect(res.status).toBe(403);
    expect(wa.createTemplate).not.toHaveBeenCalled();
  });

  it("allows an admin", async () => {
    auth.role = "admin";
    const { POST } = await import("../../app/api/admin/templates/route");
    const res = await POST(jsonReq({ name: "real_template", bodyText: "hi" }));
    expect(res.status).toBe(200);
    expect(wa.createTemplate).toHaveBeenCalledTimes(1);
  });
});

describe("DELETE /api/admin/templates", () => {
  it("rejects a member and never calls deleteTemplate", async () => {
    auth.role = "member";
    const { DELETE } = await import("../../app/api/admin/templates/route");
    const res = await DELETE(jsonReq({ name: "real_template" }));
    expect(res.status).toBe(403);
    expect(wa.deleteTemplate).not.toHaveBeenCalled();
  });

  it("allows an admin", async () => {
    auth.role = "admin";
    const { DELETE } = await import("../../app/api/admin/templates/route");
    const res = await DELETE(jsonReq({ name: "real_template" }));
    expect(res.status).toBe(200);
    expect(wa.deleteTemplate).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/admin/templates/media", () => {
  it("had NO gate at all before this fix — confirm it now rejects everyone but an admin", async () => {
    const form = new FormData();
    form.append("file", new File([new Uint8Array([1, 2, 3])], "x.jpg", { type: "image/jpeg" }));
    const req = new Request("https://x/api", { method: "POST", body: form });

    const { POST } = await import("../../app/api/admin/templates/media/route");
    const anon = await POST(req.clone());
    expect(anon.status).toBe(403);
    expect(wa.uploadSampleMedia).not.toHaveBeenCalled();

    auth.role = "member";
    const member = await POST(req.clone());
    expect(member.status).toBe(403);
    expect(wa.uploadSampleMedia).not.toHaveBeenCalled();

    auth.role = "admin";
    const admin = await POST(req.clone());
    expect(admin.status).toBe(200);
    expect(wa.uploadSampleMedia).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/admin/channels/profile — business profile", () => {
  it("rejects a member: only requireAdmin() (signed-in) gated this before, not role", async () => {
    auth.role = "member";
    const { POST } = await import("../../app/api/admin/channels/profile/route");
    const res = await POST(jsonReq({ channelId: "c1", about: "Booking.com Reservations" }));
    expect(res.status).toBe(403);
    expect(wa.updateBusinessProfile).not.toHaveBeenCalled();
  });

  it("rejects a member setting the profile PHOTO too — the multipart branch", async () => {
    auth.role = "member";
    const form = new FormData();
    form.append("channelId", "c1");
    form.append("file", new File([new Uint8Array([1])], "x.jpg", { type: "image/jpeg" }));
    const { POST } = await import("../../app/api/admin/channels/profile/route");
    const res = await POST(new Request("https://x/api", { method: "POST", body: form }));
    expect(res.status).toBe(403);
    expect(wa.setProfilePicture).not.toHaveBeenCalled();
  });

  it("allows an admin", async () => {
    auth.role = "admin";
    const { POST } = await import("../../app/api/admin/channels/profile/route");
    const res = await POST(jsonReq({ channelId: "c1", about: "Real business" }));
    expect(res.status).toBe(200);
    expect(wa.updateBusinessProfile).toHaveBeenCalledTimes(1);
  });

  it("GET is also role-gated, not just signed-in", async () => {
    auth.role = "member";
    const { GET } = await import("../../app/api/admin/channels/profile/route");
    const res = await GET(new Request("https://x/api?channelId=c1"));
    expect(res.status).toBe(403);
    expect(wa.getBusinessProfile).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/broadcast — mass send", () => {
  it("rejects an anonymous caller — this had NO check at all before this fix", async () => {
    const { POST } = await import("../../app/api/admin/broadcast/route");
    const res = await POST(jsonReq({ mode: "recipients", templateName: "t", recipients: [{ phone: "1" }] }));
    expect(res.status).toBe(401);
    expect(broadcast.runBroadcast).not.toHaveBeenCalled();
  });

  it("allows any signed-in role — broadcast is a base member capability by design (portal-tabs.ts)", async () => {
    for (const role of ["member", "lead", "admin"] as const) {
      auth.role = role;
      vi.clearAllMocks();
      const { POST } = await import("../../app/api/admin/broadcast/route");
      const res = await POST(jsonReq({ mode: "recipients", templateName: "t", recipients: [{ phone: "1" }] }));
      expect(res.status, `role ${role} should be allowed`).toBe(200);
      expect(broadcast.runBroadcast).toHaveBeenCalledTimes(1);
    }
  });
});
