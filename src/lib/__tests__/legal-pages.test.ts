// The legal surface, checked as a whole.
//
// These pages carry statutory obligations, and the failure mode they actually
// had was not a crash — it was publishing successfully while saying nothing.
// Every fallback in operator() renders fine with the environment empty, so
// "Contact the operator of this service" went live and stayed live.
//
// So most of what is tested here is presence and wiring: does the page exist,
// is it reachable from the others, does the identity gap get reported.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync, existsSync } from "fs";
import { join } from "path";

const page = (p: string) => join(process.cwd(), "src/app/legal", p);
const read = (p: string) => readFileSync(page(p), "utf-8");

describe("every legal page exists and is reachable", () => {
  const PAGES = ["privacy/page.tsx", "terms/page.tsx", "cookies/page.tsx", "refunds/page.tsx", "data-deletion/page.tsx"];

  for (const p of PAGES) {
    it(`${p} exists`, () => expect(existsSync(page(p))).toBe(true));
  }

  it("the shared footer links to all five", () => {
    const shell = read("_shell.tsx");
    for (const href of ["/legal/privacy", "/legal/terms", "/legal/cookies", "/legal/refunds", "/legal/data-deletion"]) {
      expect(shell).toContain(href);
    }
  });

  it("every page renders through the shared shell, so the footer is never missing", () => {
    for (const p of PAGES) {
      expect(read(p)).toContain("LegalPage");
    }
  });

  it("every page declares a title for the browser tab and search results", () => {
    for (const p of PAGES) {
      expect(read(p)).toMatch(/metadata|title:/);
    }
  });
});

describe("missingLegalIdentity — the gap that shipped", () => {
  const VARS = ["NEXT_PUBLIC_LEGAL_ENTITY", "NEXT_PUBLIC_LEGAL_ADDRESS", "LEGAL_CONTACT_EMAIL", "LEGAL_GRIEVANCE_OFFICER"];
  const ALSO = ["PUBLIC_CONTACT_EMAIL", "PUBLIC_CONTACT_PHONE", "LEGAL_CONTACT_PHONE", "LEGAL_GRIEVANCE_EMAIL"];
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = Object.fromEntries([...VARS, ...ALSO].map(v => [v, process.env[v]]));
    for (const v of ALSO) delete process.env[v];
    vi.resetModules();
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  async function missing(): Promise<string[]> {
    const { missingLegalIdentity } = await import("@/lib/legalidentity");
    return missingLegalIdentity();
  }

  it("reports EVERY identity variable when the environment is empty", async () => {
    for (const v of VARS) delete process.env[v];
    expect(await missing()).toEqual(VARS);
  });

  it("reports nothing once they are all set", async () => {
    for (const v of VARS) process.env[v] = "x";
    expect(await missing()).toEqual([]);
  });

  it("treats whitespace as unset — a space is not a company name", async () => {
    for (const v of VARS) process.env[v] = "   ";
    expect(await missing()).toEqual(VARS);
  });

  it("reports only the ones actually missing", async () => {
    for (const v of VARS) process.env[v] = "x";
    delete process.env.LEGAL_GRIEVANCE_OFFICER;
    expect(await missing()).toEqual(["LEGAL_GRIEVANCE_OFFICER"]);
  });

  it("the legal contact is its own setting — the company bot's approved inbox is not borrowed", async () => {
    // PUBLIC_CONTACT_EMAIL is what the AnalytixLabs assistant may give out.
    // The platform's legal inbox must not have to change it.
    process.env.PUBLIC_CONTACT_EMAIL = "info@company.example";
    process.env.LEGAL_CONTACT_EMAIL = "privacy@platform.example";
    process.env.LEGAL_CONTACT_PHONE = "+91 00000 00000";
    const { operatorIdentity } = await import("@/lib/legalidentity");
    expect(operatorIdentity()).toMatchObject({ email: "privacy@platform.example", phone: "+91 00000 00000", grievanceEmail: "privacy@platform.example" });
  });

  it("an existing setup with only PUBLIC_CONTACT_EMAIL still counts and still shows", async () => {
    for (const v of VARS) process.env[v] = "x";
    delete process.env.LEGAL_CONTACT_EMAIL;
    process.env.PUBLIC_CONTACT_EMAIL = "info@company.example";
    expect(await missing()).toEqual([]);
    const { operatorIdentity } = await import("@/lib/legalidentity");
    expect(operatorIdentity().email).toBe("info@company.example");
  });
});

describe("DPDP Act requirements appear in the privacy policy", () => {
  const privacy = read("privacy/page.tsx");

  it("names a Grievance Officer section (s.13)", () => {
    // The HEADING, not merely the words. "Grievance Officer" also appears in
    // the contact table and in prose, so asserting the string alone let the
    // section heading be renamed away with the test still green.
    expect(privacy).toContain("<H>Grievance Officer</H>");
  });

  it("publishes the officer's contact details, not just the title", () => {
    const idx = privacy.indexOf("<H>Grievance Officer</H>");
    const block = privacy.slice(idx, idx + 900);
    expect(block).toMatch(/op\.grievance\b/);
    expect(block).toMatch(/op\.grievanceEmail/);
  });

  it("gives the escalation route to the Data Protection Board", () => {
    expect(privacy).toContain("Data Protection Board");
  });

  it("states the right to nominate (s.14)", () => {
    // The substance, not the bold label. "Nominate someone" as a heading
    // survived the sentence being gutted, so both are pinned.
    expect(privacy).toContain("Nominate someone");
    expect(privacy).toMatch(/nominate another person/i);
  });

  it("states that consent can be withdrawn", () => {
    expect(privacy).toMatch(/withdraw/i);
  });

  it("identifies the fiduciary/processor split rather than leaving roles vague", () => {
    expect(privacy).toMatch(/Data Fiduciary/);
    expect(privacy).toMatch(/Data Processor|processor/);
  });

  // 16 Dec 2026 audit: the list said "the only services" but missed four the
  // code really sends data to, and claimed database-level separation that
  // production does not switch on.
  it("names every outside service the code sends personal data to", () => {
    for (const name of ["Meta Platforms", "Vercel", "Supabase", "Cloudflare", "Backblaze", "Resend", "Google", "OpenAI"]) {
      expect(privacy).toContain(`["${name}"`);
    }
  });

  it("does not claim the database separates businesses", () => {
    expect(privacy).not.toMatch(/separated at the database level/);
  });

  it("says a breach is reported so the Board and the people affected can be told (Rule 7)", () => {
    const idx = privacy.indexOf("No system is perfectly secure");
    expect(privacy.slice(idx, idx + 700)).toMatch(/Data Protection Board/);
  });

  it("offers the notice in another scheduled language (s.5(3))", () => {
    expect(privacy).toMatch(/Eighth Schedule/);
  });

  it("publishes a grievance response time", () => {
    expect(privacy).toMatch(/72 hours|30 days/);
  });
});

describe("the cookie policy describes the cookies that actually exist", () => {
  const cookies = read("cookies/page.tsx");

  it("names all three real cookies", () => {
    for (const c of ["wa_admin_session", "wa_pk_challenge", "mb_impersonate"]) {
      expect(cookies).toContain(c);
    }
  });

  it("explains why there is no consent banner rather than staying silent", () => {
    expect(cookies).toMatch(/no cookie banner|no consent|nothing to ask/i);
  });

  it("discloses browser storage that is not a cookie", () => {
    expect(cookies).toMatch(/local storage|localStorage/i);
  });

  it("does not claim analytics or advertising cookies this app does not set", () => {
    // The app genuinely has none. A template that listed them would be a
    // false disclosure, which is its own kind of legal problem.
    expect(cookies).not.toMatch(/Google Analytics is used|we use advertising cookies/i);
  });
});

describe("the refund policy matches the commercial reality in the code", () => {
  const refunds = read("refunds/page.tsx");

  it("says Meta's charges are not ours to refund", () => {
    expect(refunds).toMatch(/Meta/);
    expect(refunds).toMatch(/refund/i);
  });

  it("explains cancellation and the 30-day deletion window", () => {
    expect(refunds).toMatch(/30 days/);
  });

  it("carries the review-before-billing warning for whoever edits it next", () => {
    expect(refunds).toMatch(/BEFORE THE FIRST INVOICE|rewritten before/i);
  });

  it("states the trial and GST the code actually applies", async () => {
    const page = await import("../refundterms");
    expect(page.TRIAL_DAYS).toBe((await import("../signup")).TRIAL_DAYS);
    expect(page.GST_PCT).toBe((await import("../ownerplans")).GST_PCT);
  });

  it("refunds an erroneous charge in full, and never promises a pro-rata refund on cancelling", () => {
    expect(refunds).toMatch(/Charged in error/);
    expect(refunds).toMatch(/refunded in full/);
    expect(refunds).toMatch(/not refunded, in whole or in part/i);
    // What a customer reads, not the editors' notes that explain why it isn't promised.
    const shown = refunds.split("\n").filter(l => !l.trim().startsWith("//")).join("\n");
    expect(shown).not.toMatch(/pro-rata refund|pro rata refund|money-back/i);
  });

  it("does not claim a wallet or message credits the product does not sell", () => {
    expect(refunds).toMatch(/do not sell message credits or hold a wallet balance/);
  });
});

// ── The health row ──────────────────────────────────────────────────────────
//
// missingLegalIdentity() being correct is worth nothing if nothing calls it.
// The whole point of the check is that the pages render fine while unset, so
// the only thing that surfaces the gap is this row.
describe("the Health screen reports an unnamed operator", () => {
  const HEALTH = readFileSync(join(process.cwd(), "src/lib/health.ts"), "utf-8");

  it("calls missingLegalIdentity", () => {
    expect(HEALTH).toContain("missingLegalIdentity()");
  });

  it("pushes a legal-identity check", () => {
    expect(HEALTH).toContain('key: "legal-identity"');
  });

  it("reports it RED, not as a warning", () => {
    // A red row for a legal defect, because an amber one gets lived with.
    const idx = HEALTH.indexOf('key: "legal-identity"');
    expect(idx).toBeGreaterThan(-1);
    const block = HEALTH.slice(idx, idx + 400);
    expect(block).toMatch(/ok:\s*false/);
    expect(block).toMatch(/warn:\s*false/);
  });

  it("names the variables to set, so the row is actionable", () => {
    const idx = HEALTH.indexOf('key: "legal-identity"');
    expect(HEALTH.slice(idx, idx + 600)).toMatch(/missingLegal\.join/);
  });
});
