// Mindbird is for any business, not one industry.
//
// The portal grew up inside a training company, and its AI instructions, its
// example text and some whole screens assumed every business sells courses to
// students through counsellors. A clinic's assistant was told how to answer
// "what is data science?", and every workspace's Sequences tab offered to build
// the company's own templates. These checks keep that from creeping back.
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";

const root = process.cwd();
const src = (p: string) => readFileSync(`${root}/${p}`, "utf8");
// Code only: comments may explain history, and do.
const code = (p: string) => src(p).split("\n").filter(l => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join("\n");

const EDUCATION = /\b(data science|syllabus|placements?|counsell?ors?|counsell?ing|admissions?|masterclass|students?|learners?|tuition|batch timings)\b/i;

describe("the AI's instructions are the same for every kind of business", () => {
  it("the shared reply instructions carry no education wording", () => {
    // The system prompt is built from string literals in llm.ts; the regexes
    // that RECOGNISE such words in a customer's message are fine, so only
    // quoted prose is checked.
    const prose = (code("src/lib/llm.ts").match(/"[^"\n]{40,}"/g) ?? []).join("\n");
    expect(prose).not.toMatch(EDUCATION);
  });

  it("the behaviour guidance never tells a shop to offer a counsellor or quote placements", async () => {
    const { behaviorBlock } = await import("../behavior");
    for (const stage of ["greeting", "browsing", "evaluating", "high_intent", "objection", "support"] as const) {
      expect(behaviorBlock({ sentiment: "neutral", stage, urgent: false })).not.toMatch(EDUCATION);
    }
  });
});

describe("the portal's examples suit any business", () => {
  it("no placeholder or example text in the admin screens assumes courses or students", () => {
    for (const file of ["src/app/admin/page.tsx", "src/app/admin/flows/[id]/page.tsx"]) {
      const placeholders = (code(file).match(/placeholder=(\{?["'`][^"'`]*["'`]\}?)/g) ?? []).join("\n");
      expect(placeholders, file).not.toMatch(EDUCATION);
      expect(placeholders, file).not.toMatch(/AnalytixLabs/);
    }
  });

  it("the integration catalog's sample values are neutral too", () => {
    expect(code("src/lib/integrations/catalog.ts")).not.toMatch(EDUCATION);
  });

  it("other businesses get a general knowledge-base structure, not the company's", async () => {
    const { GENERAL_GUIDE } = await import("../kblibrary");
    expect(GENERAL_GUIDE.length).toBeGreaterThanOrEqual(6);
    expect(JSON.stringify(GENERAL_GUIDE)).not.toMatch(EDUCATION);
    expect(JSON.stringify(GENERAL_GUIDE)).not.toMatch(/AnalytixLabs/);
  });
});

describe("the company's own journey stays the company's", () => {
  it("another business can't preview or build the RNR follow-up, which names AnalytixLabs", async () => {
    vi.resetModules();
    vi.doMock("@/lib/ai-tenant", () => ({ aiTenantId: () => "t-other", isCompanyTenant: (t: string) => t === "00000000-0000-0000-0000-000000000001" }));
    vi.doMock("@/lib/auth", () => ({ requireRoleAdmin: async () => true, currentUser: async () => ({ id: "u1" }) }));
    vi.doMock("@/lib/routescope", () => ({ scoped: <T,>(fn: T) => fn }));
    const { GET, POST } = await import("../../app/api/admin/sequences/seed-rnr/route");
    expect((await GET(new Request("http://x/api/admin/sequences/seed-rnr?channelId=ch-1"))).status).toBe(404);
    expect((await POST(new Request("http://x/api/admin/sequences/seed-rnr", { method: "POST", body: JSON.stringify({ channelId: "ch-1" }) }))).status).toBe(404);
    vi.doUnmock("@/lib/ai-tenant");
  });
});
