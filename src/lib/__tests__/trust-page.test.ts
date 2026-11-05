// The public Security page (/legal/trust) makes promises prospects will hold
// us to. Each promise is pinned here to the code that keeps it, so removing a
// safeguard fails this suite instead of quietly turning the page into a lie.
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const PAGE = read("src/app/legal/trust/page.tsx");

describe("every promise on the Security page is backed by code", () => {
  it("support access is read-only, and its start and stop are recorded", () => {
    expect(PAGE).toMatch(/read-only/);
    expect(read("src/lib/routescope.ts")).toMatch(/if \(impersonating\)[\s\S]{0,400}method !== "GET"[\s\S]{0,600}status: 403/);
    const imp = read("src/app/api/owner/impersonate/route.ts");
    expect(imp).toMatch(/recordTenantAudit\([^)]*"impersonation\.start"/);
    expect(imp).toMatch(/recordTenantAudit\([^)]*"impersonation\.stop"/);
  });

  it("Meta's signature is checked on every channel's webhook", () => {
    expect(PAGE).toMatch(/signature/);
    for (const ch of ["whatsapp", "instagram", "messenger"]) {
      expect(read(`src/app/api/webhooks/${ch}/route.ts`), ch).toMatch(/if \(!verifyMetaSignature\(/);
    }
  });

  it("the AI only reads the business's own knowledge, and invented contacts are scrubbed", () => {
    expect(PAGE).toMatch(/searches only your own knowledge base/);
    expect(read("src/lib/ai-tenant.ts")).toMatch(/export function aiTenantId/);
    expect(read("src/lib/router/index.ts")).toMatch(/isCompanyTenant\(p\.tenantId\)/);
    expect(existsSync(`${process.cwd()}/src/lib/guard/grounding.ts`)).toBe(true);
  });

  it("a 'team will confirm' reply alerts the team", () => {
    expect(PAGE).toMatch(/your team is alerted/);
    for (const f of ["src/app/api/widget/message/route.ts", "src/app/api/webhooks/instagram/route.ts", "src/app/api/webhooks/messenger/route.ts"]) {
      expect(read(f), f).toMatch(/if \(deferredToTeam\(r\)\) await escalateConversation/);
    }
    expect(read("src/lib/assistant.ts")).toMatch(/deferredToTeam/);
  });

  it("knowledge-base URLs can't reach private addresses", () => {
    expect(PAGE).toMatch(/private or internal addresses/);
    expect(read("src/lib/kb.ts")).toMatch(/ssrf/i);
  });

  it("STOP opts a contact out", () => {
    expect(PAGE).toMatch(/replies STOP is opted out/);
    expect(read("src/lib/store.ts")).toMatch(/export async function addOptout[\s\S]{0,400}status: "optedout"/);
  });

  it("sending follows Meta's tier with headroom", () => {
    expect(PAGE).toMatch(/limit Meta sets for your number/);
    expect(read("src/lib/quota.ts")).toMatch(/WA_SAFETY_PCT/);
  });

  it("tests, including the security ones, run before every release", () => {
    expect(PAGE).toMatch(/automated checks run on every change/);
    const ci = read(".github/workflows/ci.yml");
    expect(ci).toMatch(/ai-isolation\.test\.ts/);
    expect(ci).toMatch(/ai-routes-authz\.test\.ts/);
    expect(ci).toMatch(/npm test/);
  });

  it("makes no claim the code can't show", () => {
    expect(PAGE).not.toMatch(/ISO ?27001|SOC ?2|HIPAA|encrypted at rest|99\.9|data (centre|center) in/i);
  });

  it("is linked from every legal page", () => {
    expect(read("src/app/legal/_shell.tsx")).toMatch(/href="\/legal\/trust"/);
  });
});
