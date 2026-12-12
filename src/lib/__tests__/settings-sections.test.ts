// Settings shows one section at a time, and the company's own LeadSquared keys
// read as connected, not as "Mindbird's, billed to the platform".
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const PAGE = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
const settings = PAGE.slice(PAGE.indexOf("function SettingsTab("), PAGE.indexOf("<SettingsRail goTo={goTo} />"));

describe("Settings is split into sections", () => {
  it("every card on the Settings tab sits inside a section", () => {
    for (const card of ["<ChannelsManager />", "<OtpServiceCard />", "<SystemHealthCard />", "<TeamManager />", "<AiKeysPanel />", "<ActivityLog />"]) {
      expect(settings, card).toMatch(new RegExp(`\\{section === "\\w+" && isAdmin && ${card.replace(/[<>/]/g, m => `\\${m}`)}\\}`));
    }
    expect(settings).toMatch(/\{section === "automation" && \(<>/);
    expect(settings).toMatch(/\{section === "replies" && \(<>/);
    // The one card still guarded only by isAdmin sits inside the replies section.
    expect(settings.indexOf("{isAdmin && <CannedTemplatesCard />}")).toBeGreaterThan(settings.indexOf('{section === "replies" && (<>'));
    expect(settings.match(/^\s{6}\{isAdmin && <[A-Z]\w+ \/>\}$/gm)).toEqual(["      {isAdmin && <CannedTemplatesCard />}"]);
  });

  it("the section is kept in the address, and a member never lands on an admin section", () => {
    expect(PAGE).toMatch(/const SECTION_PARAM = "section"/);
    expect(PAGE).toMatch(/window\.history\.replaceState\(window\.history\.state/);
    expect(PAGE).toMatch(/if \(!isAdmin && SETTINGS_SECTIONS\.find\(x => x\.key === section\)\?\.adminOnly\) setState\("automation"\)/);
  });

  it("a failing health check is visible from every section", () => {
    expect(settings).toMatch(/<SettingsSectionBar section=\{section\} onPick=\{setSection\} isAdmin=\{isAdmin\} failing=\{healthFailing\} \/>/);
  });
});

const h = vi.hoisted(() => ({ rows: [] as { key: string; tenant_id?: string; value_enc?: string }[] }));
// secretStates filters by business explicitly (.eq("tenant_id", …)), so the
// fake honours that filter: a row is only ever seen by its own business.
const selectRows = () => Object.assign(Promise.resolve({ data: h.rows, error: null }), {
  eq: async (c: string, v: unknown) => ({ data: h.rows.filter(r => (r as Record<string, unknown>)[c] === v), error: null }),
});
vi.mock("../supabase", () => ({
  db: () => ({ from: () => ({ select: selectRows }) }),
  serviceDb: () => ({ from: () => ({ select: selectRows }) }),
}));

describe("where each credential comes from", () => {
  beforeEach(() => {
    h.rows = [];
    process.env.LSQ_ACCESS_KEY = "a"; process.env.LSQ_SECRET_KEY = "b"; process.env.LSQ_API_HOST = "https://api-in21.leadsquared.com";
    process.env.GEMINI_API_KEY = "g";
  });

  it("the company's own LeadSquared keys from the environment are 'server', not Mindbird's", async () => {
    const { secretStates } = await import("../tenantsecrets");
    const { COMPANY_TENANT_ID } = await import("../tenant");
    const s = await secretStates(COMPANY_TENANT_ID);
    expect(s.filter(x => x.key.startsWith("LSQ_")).map(x => x.source)).toEqual(["server", "server", "server"]);
    expect(s.find(x => x.key === "GEMINI_API_KEY")!.source).toBe("server");
  });

  it("another business with no Gemini key runs on Mindbird AI (0129), shown as ours rather than off", async () => {
    process.env.MANAGED_GEMINI_API_KEY = "m";
    const { secretStates } = await import("../tenantsecrets");
    expect((await secretStates("t-other")).find(x => x.key === "GEMINI_API_KEY")!.source).toBe("platform");
    delete process.env.MANAGED_GEMINI_API_KEY;
  });

  it("...but only on the managed key: the company's own key never makes it 'Mindbird AI'", async () => {
    delete process.env.MANAGED_GEMINI_API_KEY;
    const { secretStates } = await import("../tenantsecrets");
    expect((await secretStates("t-other")).find(x => x.key === "GEMINI_API_KEY")!.source).toBe("none");
  });

  it("other providers' keys never fall back to anything: off until the business saves its own", async () => {
    process.env.AI_ANTHROPIC_API_KEY = "company-only-value";
    const { secretStates } = await import("../tenantsecrets");
    const s = await secretStates("t-other");
    expect(s.find(x => x.key === "AI_ANTHROPIC_API_KEY")!.source).toBe("none");
    expect(s.find(x => x.key === "AI_OPENAI_API_KEY")!.source).toBe("none");
    delete process.env.AI_ANTHROPIC_API_KEY;
  });

  it("another business never falls back to the company's LeadSquared keys", async () => {
    const { secretStates } = await import("../tenantsecrets");
    const s = await secretStates("t-other");
    expect(s.filter(x => x.key.startsWith("LSQ_")).map(x => x.source)).toEqual(["none", "none", "none"]);
  });

  it("a key saved in the portal wins", async () => {
    process.env.ADMIN_JWT_SECRET ||= "k".repeat(48);
    const { secretStates, encryptValue } = await import("../tenantsecrets");
    h.rows = [{ key: "LSQ_ACCESS_KEY", tenant_id: "t-other", value_enc: encryptValue("their-key") }];
    expect((await secretStates("t-other")).find(x => x.key === "LSQ_ACCESS_KEY")!.source).toBe("tenant");
    // …and only for the business that saved it.
    expect((await secretStates("t-third")).find(x => x.key === "LSQ_ACCESS_KEY")!.source).toBe("none");
  });

  it("'Connected' comes from the same check the sync uses, on both screens", () => {
    const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
    expect(read("src/app/api/admin/settings/secrets/route.ts")).toMatch(/leadsquared: await lsqConfigured\(\)/);
    expect(read("src/app/api/admin/integrations/route.ts")).toMatch(/const leadsquared = await lsqConfigured\(\)/);
  });
});
