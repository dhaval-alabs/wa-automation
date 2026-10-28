// Editing a template that is already live.
//
// Meta lets an APPROVED, REJECTED or PAUSED template be edited in place:
// POST /{template-id} with the full component set. Name and language never
// change; category only while it is not approved. The portal used to offer
// only "duplicate", so fixing a typo meant a new template name and pointing
// every broadcast, flow and sheet at it.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { bodyVariableError } from "../template-params";

const h = vi.hoisted(() => ({
  requests: [] as { url: string; body: Record<string, unknown> }[],
  templates: [] as Record<string, unknown>[],
  tracked: [] as { index: number; url: string }[],
  role: "admin" as "admin" | "member",
  logged: [] as string[],
}));

vi.mock("../extfetch", () => ({
  TIMEOUT: 10_000,
  extFetch: async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === "POST") {
      h.requests.push({ url, body: JSON.parse(init.body ?? "{}") });
      return { ok: true, status: 200, json: async () => (url.includes("/message_templates") ? { id: "999", status: "PENDING" } : { success: true }) };
    }
    return { ok: true, status: 200, json: async () => ({ data: h.templates }) };
  },
}));
vi.mock("../store", () => ({ insertLog: async () => {}, optoutSet: async () => new Set(), getSetting: async () => null, setSetting: async () => {} }));
vi.mock("../audience", () => ({ consentMissing: async () => new Set() }));
vi.mock("../supabase", () => ({ db: () => ({}) }));
vi.mock("../links", () => ({
  getTrackedUrls: async () => h.tracked, setTemplateMeta: async () => {}, mintLinks: async () => [],
  siteUrl: () => "https://x.example", trackingOrigin: () => "https://x.example",
}));
vi.mock("../leadsquared", () => ({ enqueueCrmSyncBatch: async () => {} }));
vi.mock("../sendgate", () => ({ sendBlockedReason: async () => null }));
vi.mock("../channels", () => ({ credsFor: async () => ({ token: "t", wabaId: "WABA1", phoneId: "p" }) }));
vi.mock("../templateguard", () => ({ adoptTemplates: async () => {} }));
vi.mock("../auth", () => ({ currentUser: async () => ({ email: "a@x.com", role: h.role }), requireRoleAdmin: async () => h.role === "admin" }));
vi.mock("../team", () => ({ logActivity: (_u: unknown, action: string, detail: string) => { h.logged.push(`${action}: ${detail}`); } }));
vi.mock("../routescope", () => ({ scoped: <T,>(handler: T) => handler }));

const { createTemplate, editTemplate } = await import("../whatsapp");
const { PATCH } = await import("../../app/api/admin/templates/route");

const live = (over: Record<string, unknown> = {}) => ({
  id: "1234567890", name: "fee_installment_reminder", language: "en_US", category: "UTILITY", status: "APPROVED",
  components: [{ type: "BODY", text: "Hi {{1}}, ₹{{2}} is due on {{3}}." }], ...over,
});
const patch = (body: Record<string, unknown>) => PATCH(new Request("http://x/api/admin/templates", {
  method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
}));

beforeEach(() => { h.requests = []; h.templates = [live()]; h.tracked = []; h.role = "admin"; h.logged = []; });

describe("variables Meta will accept", () => {
  it("numbered or lowercase names", () => {
    for (const ok of ["Hi {{1}}, {{2}}", "Hi {{student_name}}", "No variables", "Hi {{ 1 }}"]) expect(bodyVariableError(ok), ok).toBeNull();
  });

  it("refuses {{Student Name}} and friends, saying what to write instead", () => {
    expect(bodyVariableError("Hi {{Student Name}} 👋")).toMatch(/"\{\{Student Name\}\}" isn't a valid variable.*\{\{1\}\}/);
    for (const bad of ["{{StudentName}}", "{{student-name}}", "{{}}"]) expect(bodyVariableError(`Hi ${bad}`), bad).not.toBeNull();
  });

  it("refuses numbered and named variables mixed in one template", () => {
    expect(bodyVariableError("Hi {{1}}, your {{course}}")).toMatch(/not both/);
  });
});

describe("editTemplate", () => {
  it("posts the whole component set to the template's own id", async () => {
    const r = await editTemplate("1234567890", {
      name: "x", language: "en_US", category: "UTILITY",
      bodyText: "Hi {{1}}, ₹{{2}} is due on {{3}}.", exampleValues: ["Asha", "19,080", "12 Nov 2026"], footerText: "Team AnalytixLabs",
    }, {}, { token: "t", wabaId: "WABA1", phoneId: "p" });
    expect(r).toEqual({ success: true });
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0].url).toMatch(/\/1234567890$/);
    expect(h.requests[0].body).toEqual({ components: [
      { type: "BODY", text: "Hi {{1}}, ₹{{2}} is due on {{3}}.", example: { body_text: [["Asha", "19,080", "12 Nov 2026"]] } },
      { type: "FOOTER", text: "Team AnalytixLabs" },
    ] });
  });

  it("refuses an invalid variable before calling Meta", async () => {
    const r = await editTemplate("1", { name: "x", language: "en_US", category: "MARKETING", bodyText: "Hi {{Student Name}}" }, {});
    expect(r.success).toBe(false);
    expect(h.requests).toEqual([]);
  });
});

describe("named variables", () => {
  it("are submitted as NAMED with each sample paired to its name", async () => {
    await createTemplate({ name: "optin_request", language: "en_US", category: "MARKETING", bodyText: "Hi {{student_name}}, welcome to {{course}}.", exampleValues: ["Rahul", "Data Science"] },
      { token: "t", wabaId: "WABA1", phoneId: "p" });
    expect(h.requests[0].body).toMatchObject({
      parameter_format: "NAMED",
      components: [{ type: "BODY", example: { body_text_named_params: [{ param_name: "student_name", example: "Rahul" }, { param_name: "course", example: "Data Science" }] } }],
    });
  });

  it("numbered templates are submitted exactly as before", async () => {
    await createTemplate({ name: "plain", language: "en_US", category: "UTILITY", bodyText: "Hi {{1}}", exampleValues: ["Asha"] }, { token: "t", wabaId: "WABA1", phoneId: "p" });
    expect(h.requests[0].body).not.toHaveProperty("parameter_format");
    expect(h.requests[0].body.components).toEqual([{ type: "BODY", text: "Hi {{1}}", example: { body_text: [["Asha"]] } }]);
  });
});

describe("PATCH /api/admin/templates", () => {
  const edit = { id: "1234567890", bodyText: "Hi {{1}}, ₹{{2}} is due on {{3}}. Pay below.", exampleValues: ["Asha", "19,080", "12 Nov"] };

  it("edits the template Meta has, keeping its own name, language and category", async () => {
    const res = await patch({ ...edit, name: "renamed", language: "hi", category: "MARKETING" });
    expect(res.status).toBe(200);
    expect(h.requests[0].url).toMatch(/\/1234567890$/);
    expect(h.requests[0].body).not.toHaveProperty("category");   // approved: category is locked
    expect(h.requests[0].body).not.toHaveProperty("name");
    expect(h.logged).toEqual(["template.edit: fee_installment_reminder (en_US, was APPROVED)"]);
  });

  it("may change the category of a rejected template", async () => {
    h.templates = [live({ status: "REJECTED" })];
    await patch({ ...edit, category: "MARKETING" });
    expect(h.requests[0].body).toMatchObject({ category: "MARKETING" });
  });

  it("refuses a template Meta is still reviewing", async () => {
    h.templates = [live({ status: "PENDING" })];
    const res = await patch(edit);
    expect(res.status).toBe(409);
    expect(h.requests).toEqual([]);
  });

  it("refuses a template that is not on this number's account", async () => {
    const res = await patch({ ...edit, id: "555" });
    expect(res.status).toBe(404);
    expect(h.requests).toEqual([]);
  });

  it("is for admins only", async () => {
    h.role = "member";
    expect((await patch(edit)).status).toBe(403);
    expect(h.requests).toEqual([]);
  });

  it("will not move a click-tracked button, which would send clicks to the wrong page", async () => {
    h.tracked = [{ index: 1, url: "https://analytixlabs.co.in/pay" }];
    const tracked = { type: "URL", text: "Pay", url: "https://x.example/r/{{1}}", example: "https://x.example/r/sample01" };
    const moved = await patch({ ...edit, buttons: [tracked, { type: "QUICK_REPLY", text: "Paid" }] });
    expect(moved.status).toBe(400);
    expect(h.requests).toEqual([]);
    const kept = await patch({ ...edit, buttons: [{ type: "QUICK_REPLY", text: "Paid" }, tracked] });
    expect(kept.status).toBe(200);
    expect((h.requests[0].body.components as { type: string; buttons?: unknown[] }[]).find(c => c.type === "BUTTONS")?.buttons?.[1])
      .toEqual({ type: "URL", text: "Pay", url: "https://x.example/r/{{1}}", example: ["https://x.example/r/sample01"] });
  });
});
