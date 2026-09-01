// A template belongs to ONE WhatsApp Business Account, and a broadcast that
// names a template the sending number's account has never heard of reports as
// sent and arrives nowhere.
//
// That combination is what makes this worth a pre-flight network call. Meta
// accepts the broadcast, then rejects each message with (#132001) "Template
// name does not exist in the translation" during the queue drain — minutes
// later, one row at a time, long after the composer answered "Sent to 1,224
// recipients." On this account the trap is easy to fall into: three numbers
// across two WABAs holding 6, 80 and 88 templates, and choosing the template
// before the number leaves a selection the target account never had.
//
// Two things are pinned here. That the check names the real problem — off the
// account, wrong language, not approved are three different fixes — and that a
// refusal happens BEFORE a campaign row or a single queued message exists.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  templates: [] as { name: string; status: string; language: string; category: string; rejected_reason?: string | null; components: unknown[] }[],
  fetchThrows: null as Error | null,
  created: [] as Record<string, unknown>[],
  started: 0,
}));

const tpl = (name: string, language = "en_US", status = "APPROVED", rejected_reason: string | null = null) =>
  ({ name, language, status, category: "MARKETING", rejected_reason, components: [] });

beforeEach(() => {
  h.templates = [];
  h.fetchThrows = null;
  h.created.length = 0;
  h.started = 0;
  vi.stubEnv("META_WA_ACCESS_TOKEN", "tok");
  vi.stubEnv("META_WA_WABA_ID", "waba");
  vi.stubEnv("META_WA_PHONE_NUMBER_ID", "phone");
  vi.stubGlobal("fetch", async () => {
    if (h.fetchThrows) throw h.fetchThrows;
    return { ok: true, json: async () => ({ data: h.templates }) } as unknown as Response;
  });
});

describe("checkTemplateSendable", () => {
  async function check(name: string, lang = "en_US") {
    const { checkTemplateSendable } = await import("../whatsapp");
    return checkTemplateSendable(name, lang);
  }

  it("passes an approved template in the requested language", async () => {
    h.templates = [tpl("offer_independence_day")];
    expect(await check("offer_independence_day")).toEqual({ ok: true });
  });

  it("names the account problem when the template belongs to another number", async () => {
    // The actual mistake: chosen on one number, sent from another.
    h.templates = [tpl("course_welcome"), tpl("webinar_update")];
    const r = await check("offer_independence_day");
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/doesn't exist on this number/i);
    expect(r.reason).toContain("#132001");
    // Says what IS available, so the fix is visible without leaving the dialog.
    expect(r.reason).toContain("course_welcome");
  });

  it("distinguishes a missing LANGUAGE from a missing template", async () => {
    // Same name, wrong translation — a different fix entirely, and Meta's error
    // for it reads the same to a non-expert.
    h.templates = [tpl("course_welcome", "hi")];
    const r = await check("course_welcome", "en_US");
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/not in en_US/);
    expect(r.reason).toContain("hi");
  });

  it("refuses a template that exists but is not APPROVED, naming its status", async () => {
    h.templates = [tpl("course_welcome", "en_US", "REJECTED", "Contains promotional content")];
    const r = await check("course_welcome");
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("REJECTED");
    expect(r.reason).toContain("Contains promotional content");
  });

  it("refuses a PAUSED template — approved once is not approved now", async () => {
    h.templates = [tpl("course_welcome", "en_US", "PAUSED")];
    expect((await check("course_welcome")).ok).toBe(false);
  });
});

// The point of checking early is that nothing exists yet to clean up.
describe("runBroadcast pre-flight", () => {
  async function run(templateName: string) {
    vi.resetModules();
    vi.doMock("../store", () => ({
      createCampaign: async (c: Record<string, unknown>) => { h.created.push(c); return { id: "c1", ...c }; },
      getCampaign: async () => null,
      recipientsForAudience: async () => [{ phone: "919876543210", fullName: "A" }],
    }));
    vi.doMock("../campaign", () => ({
      startSend: async () => { h.started++; return { status: "sending", sentNow: 1, queuedRemaining: 0, message: "Sent to 1 recipient." }; },
    }));
    vi.doMock("../channels", () => ({
      credsFor: async () => ({ token: "tok", phoneId: "phone", wabaId: "waba" }),
      explicitDefaultChannel: async () => null,
    }));
    const { runBroadcast } = await import("../broadcast");
    return runBroadcast({ mode: "audience", templateName, languageCode: "en_US", audience: { mode: "all" } } as never);
  }

  it("refuses before creating a campaign or queueing anything", async () => {
    h.templates = [tpl("course_welcome")];
    await expect(run("offer_independence_day")).rejects.toThrow(/doesn't exist on this number/i);
    // The whole reason for checking here rather than in the drain.
    expect(h.created).toEqual([]);
    expect(h.started).toBe(0);
  });

  it("lets a valid template straight through", async () => {
    h.templates = [tpl("course_welcome")];
    const r = await run("course_welcome");
    expect(r.success).toBe(true);
    expect(h.created).toHaveLength(1);
    expect(h.started).toBe(1);
  });

  it("still sends when the CHECK itself fails", async () => {
    // A Graph outage, an expired token, Meta being Meta. Not being able to
    // verify a template is not evidence the template is wrong, and broadcasting
    // must not stop because a guard could not run.
    h.fetchThrows = new Error("network down");
    const r = await run("course_welcome");
    expect(r.success).toBe(true);
    expect(h.started).toBe(1);
  });
});
