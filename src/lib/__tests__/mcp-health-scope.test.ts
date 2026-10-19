// What settings_health is allowed to tell a tenant about the platform.
//
// Found 19 Oct reviewing the tools built after the QA pass. settings_health
// called runHealthChecks() with NO tenant, and runHealthChecks treats an
// absent tenant as "the platform operator is asking" — so it adds every
// platform-level check to the answer.
//
// The database confinement does not save this. listChannels is confined, so
// a tenant sees only their own numbers; the PLATFORM checks are a different
// thing and run regardless. A tenant's agent was being handed:
//
//   "Row ownership (stage 3) — 1 row(s) belong to nobody … and 2
//    businesses are live"
//
// which is a count of the other customers, and the spec names counts
// explicitly: not data, not credentials, not counts. Also Mindbird's own
// legal-page configuration, its LeadSquared queue, and its RLS posture.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ askedFor: undefined as string | undefined, called: false }));

vi.mock("../health", () => ({
  runHealthChecks: async (tenantId?: string) => {
    h.called = true; h.askedFor = tenantId;
    return [{ label: "Cron", ok: true, detail: "fine" }];
  },
}));
vi.mock("../whatsapp", () => ({ fetchTemplates: async () => [], createTemplate: async () => ({}), deleteTemplate: async () => ({ success: true }) }));
vi.mock("../channels", () => ({ credsFor: async () => undefined, listChannels: async () => [] }));
vi.mock("../sequences", () => ({ listSequences: async () => [], getSequenceSteps: async () => [], enroll: async () => undefined, stopEnrollment: async () => undefined, updateSequence: async () => undefined }));
vi.mock("../flowengine", () => ({ listFlows: async () => [] }));
vi.mock("../leadsources", () => ({ getLeadSources: async () => ({}) }));

const { SETTINGS_TOOLS } = await import("../mcp/tools/platform");
const health = () => SETTINGS_TOOLS.find(t => t.name === "settings_health")!;

beforeEach(() => { h.askedFor = undefined; h.called = false; });

describe("settings_health is scoped to the caller", () => {
  it("asks only about the calling tenant's own numbers", async () => {
    await health().run({}, { keyPrefix: "mb_live_abcd", tenantId: "t-real" });
    expect(h.askedFor, "it ran unscoped — platform checks reach the tenant").toBe("t-real");
  });

  it("refuses rather than running unscoped when it cannot tell who is asking", async () => {
    // An unscoped run is the leak. Returning nothing is the safe failure.
    const out = await health().run({}, { keyPrefix: "mb_live_abcd" }) as { error?: string };
    expect(h.called, "it ran unscoped with no tenant").toBe(false);
    expect(String(out.error)).toMatch(/account|tenant/i);
  });
});
