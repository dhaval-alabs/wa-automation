// Templates, journeys, flows, analytics and settings.
//
// The through-line: a tool is direct when it is reversible or touches one
// person, and the two that are neither live in gated.ts. These tests check
// that line holds here too — in particular that enrolling ONE lead is direct
// and that nothing in this file can enrol a crowd.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  templates: [{ name: "welcome", status: "APPROVED", language: "en_US", category: "UTILITY", components: [] }],
  created: null as Record<string, unknown> | null,
  createResult: { status: "PENDING" } as { status?: string; error?: string },
  deleted: [] as string[],
  deleteResult: { success: true } as { success: boolean; error?: string },
  seqs: [{ id: "s1", name: "RNR follow-up", active: true, platform: "whatsapp", team: "sales", aidaStage: "interest", channelId: "ch1" }],
  enrolled: [] as { id: string; phone: string }[],
  stopped: [] as { id: string; phone: string }[],
  updated: null as Record<string, unknown> | null,
  range: null as string | null,
}));

vi.mock("../whatsapp", () => ({
  fetchTemplates: async () => h.templates,
  createTemplate: async (i: Record<string, unknown>) => { h.created = i; return h.createResult; },
  deleteTemplate: async (n: string) => { h.deleted.push(n); return h.deleteResult; },
}));
vi.mock("../channels", () => ({
  getChannel: async (id: string) => (id === "ch1" ? { id: "ch1", name: "PPC SM", active: true, token: "SECRET-TOKEN", phoneId: "1" } : null),
  explicitDefaultChannel: async () => ({ id: "ch1", name: "PPC SM", active: true, isDefault: true, token: "SECRET-TOKEN", phoneId: "1" }),
  listChannels: async () => [{ id: "ch1", name: "PPC SM", active: true, isDefault: true, mode: "full", token: "SECRET-TOKEN" }],
}));
vi.mock("../sequences", () => ({
  listSequences: async () => h.seqs,
  getSequenceSteps: async () => [{ stepIndex: 0, delayMinutes: 4320, action: { type: "template", templateName: "a" }, audience: { attrIn: { "Product Name": ["x"] } } }],
  enroll: async (id: string, p: { phone: string }) => { h.enrolled.push({ id, phone: p.phone }); },
  stopEnrollment: async (id: string, phone: string) => { h.stopped.push({ id, phone }); },
  updateSequence: async (_id: string, patch: Record<string, unknown>) => { h.updated = patch; },
}));
vi.mock("../flowengine", () => ({ listFlows: async () => [{ id: "f1", name: "Welcome", active: true, triggerKeywords: ["hi"], platform: "whatsapp", graph: { nodes: { a: {}, b: {} } } }] }));
vi.mock("../leadsources", () => ({ getLeadSources: async (r: string) => { h.range = r; return { rows: [], total: 0 }; } }));
vi.mock("../health", () => ({ runHealthChecks: async () => [{ label: "Cron", ok: true, detail: "ran 1m ago" }, { label: "Drip", ok: false, detail: "stale" }] }));

const M = await import("../mcp/tools/platform");
const find = (n: string) => [...M.TEMPLATE_TOOLS, ...M.SEQUENCE_TOOLS, ...M.FLOW_TOOLS, ...M.ANALYTICS_TOOLS, ...M.SETTINGS_TOOLS].find(t => t.name === n)!;

beforeEach(() => {
  h.created = null; h.deleted = []; h.enrolled = []; h.stopped = []; h.updated = null; h.range = null;
  h.createResult = { status: "PENDING" }; h.deleteResult = { success: true };
  h.seqs = [{ id: "s1", name: "RNR follow-up", active: true, platform: "whatsapp", team: "sales", aidaStage: "interest", channelId: "ch1" }];
});

describe("no credential is ever returned", () => {
  it("channels_list reports that a token is set, never its value", async () => {
    const out = await find("channels_list").run({}) as { channels: { token: string | null }[] };
    expect(JSON.stringify(out)).not.toContain("SECRET-TOKEN");
    expect(out.channels[0].token).toBe("(set)");
  });

  it("settings_health says what works, not what anything is set to", async () => {
    // A context is required now — without a tenant the tool refuses rather
    // than running unscoped, which would hand the caller the PLATFORM's
    // checks, including a count of the other businesses.
    const out = await find("settings_health").run({}, { keyPrefix: "mb_live_abcd", tenantId: "T" }) as { checks: unknown[]; failing: number };
    expect(JSON.stringify(out)).not.toContain("SECRET-TOKEN");
    expect(out.failing).toBe(1);
  });
});

describe("templates", () => {
  it("lists with status, because approval is per number", async () => {
    const out = await find("templates_list").run({ channel_id: "ch1" }) as { number: string; templates: { status: string }[] };
    expect(out.number).toBe("PPC SM");
    expect(out.templates[0].status).toBe("APPROVED");
  });

  it("maps body onto the field Meta's API actually wants", async () => {
    // CreateTemplateInput calls it bodyText. Passing `body` compiled fine in
    // an earlier draft and would have submitted a template with no message.
    await find("templates_create").run({ name: "t1", body: "Hello {{1}}", category: "UTILITY", example_values: ["Asha"] });
    expect(h.created!.bodyText).toBe("Hello {{1}}");
    expect(h.created!.exampleValues).toEqual(["Asha"]);
  });

  it("says a new template cannot be sent yet", async () => {
    const out = await find("templates_create").run({ name: "t1", body: "x", category: "UTILITY" }) as { detail: string };
    expect(out.detail.toLowerCase()).toContain("approve");
  });

  it("reports a refused deletion as a failure", async () => {
    h.deleteResult = { success: false, error: "in use" };
    const out = await find("templates_delete").run({ name: "welcome" }) as { deleted: boolean };
    expect(out.deleted).toBe(false);
  });
});

describe("journeys", () => {
  it("enrols one lead directly", async () => {
    const out = await find("sequences_enroll_one").run({ sequence_id: "s1", phone: "919876543210" }) as { enrolled: boolean };
    expect(out.enrolled).toBe(true);
    expect(h.enrolled).toEqual([{ id: "s1", phone: "919876543210" }]);
  });

  it("refuses to enrol into an inactive journey", async () => {
    // Enrolling into a switched-off journey looks like success and sends
    // nothing, for ever.
    h.seqs = [{ ...h.seqs[0], active: false }];
    const out = await find("sequences_enroll_one").run({ sequence_id: "s1", phone: "919876543210" }) as { enrolled: boolean; error: string };
    expect(out.enrolled).toBe(false);
    expect(out.error).toMatch(/inactive/i);
    expect(h.enrolled).toEqual([]);
  });

  it("NONE of these tools can enrol a crowd", () => {
    // The group case is gated. A tag or filter argument here would route
    // around that without anybody noticing.
    for (const t of M.SEQUENCE_TOOLS) {
      const props = Object.keys((t.inputSchema as { properties: Record<string, unknown> }).properties);
      for (const forbidden of ["tag", "source", "filter", "segment", "all"]) {
        expect(props.includes(forbidden), `${t.name} exposes ${forbidden}`).toBe(false);
      }
    }
  });

  it("reports each step's audience restriction rather than hiding it", async () => {
    const out = await find("sequences_get").run({ sequence_id: "s1" }) as { steps: { day: number; restricted_to: unknown }[] };
    expect(out.steps[0].day).toBe(3);
    expect(out.steps[0].restricted_to).toBeTruthy();
  });

  it("turns a journey off", async () => {
    await find("sequences_set_active").run({ sequence_id: "s1", active: false });
    expect(h.updated).toEqual({ active: false });
  });

  it("rejects a non-boolean active", async () => {
    await expect(find("sequences_set_active").run({ sequence_id: "s1", active: "yes" })).rejects.toThrow(/true or false/i);
  });
});

describe("analytics", () => {
  it("defaults to 30 days", async () => {
    await find("analytics_lead_sources").run({});
    expect(h.range).toBe("30d");
  });

  it("falls back to the default on a range it does not know", async () => {
    await find("analytics_lead_sources").run({ range: "everything" });
    expect(h.range).toBe("30d");
  });
});

describe("flows", () => {
  it("lists them with their keywords", async () => {
    const out = await find("flows_list").run({}) as { flows: { keywords: string[]; steps: number }[] };
    expect(out.flows[0].keywords).toEqual(["hi"]);
    expect(out.flows[0].steps).toBe(2);
  });
});
