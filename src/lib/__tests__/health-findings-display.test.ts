// 15 Dec 2026: three red Platform rows on System health all read "Something
// went wrong on our side. Try again in a minute. If it keeps happening, contact
// support" — for the owner, who IS support, and about things that had not gone
// wrong at all. The real findings were instructions: set these legal details,
// attribute these 102 rows.
//
// plainError is for thrown errors. A health finding is a sentence the check
// wrote on purpose, and when it names a setting or a table that is what the
// owner has to act on. It only looked like code, so the generic fallback threw
// the instruction away. plainFinding keeps every real translation (a raw Meta
// or network error still becomes plain words) and drops only that fallback.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { plainFinding, plainError } from "../plainerror";

const LEGAL = 'The published privacy policy and terms do not say who operates this service. Set NEXT_PUBLIC_LEGAL_ENTITY, NEXT_PUBLIC_LEGAL_ADDRESS, LEGAL_CONTACT_EMAIL, LEGAL_GRIEVANCE_OFFICER in the environment — until then the pages read "the operator of this service" and name no Grievance Officer, which the DPDP Act requires.';
const ROWS = "102 row(s) belong to nobody, in wa_email_log (102), and 3 businesses are live. 0098 will REFUSE rather than guess — attribute them by hand first. Until then a null is read as the company, which may show one business another's data.";
const TERMS = "The legal pages do not name the operating company or a contact address. Set NEXT_PUBLIC_LEGAL_ENTITY and LEGAL_CONTACT_EMAIL (and optionally NEXT_PUBLIC_LEGAL_ADDRESS) before submitting the privacy policy URL to Meta.";

describe("a health finding is shown as the check wrote it", () => {
  it("the three Platform findings from 15 Dec keep their instructions", () => {
    for (const d of [LEGAL, ROWS, TERMS]) {
      expect(plainError(d)).toMatch(/^Something went wrong on our side/);   // what the card showed
      expect(plainFinding(d)).toBe(d);
    }
  });

  it("a raw error inside a finding is still put in plain words", () => {
    expect(plainFinding("Meta unreachable: fetch failed")).toBe(plainError("Meta unreachable: fetch failed"));
    expect(plainFinding("Meta unreachable: fetch failed")).toMatch(/^Couldn't reach the service/);
    const notSetUp = 'Could not be checked: relation "wa_x" does not exist';
    expect(plainFinding(notSetUp)).toBe(plainError(notSetUp));
    expect(plainFinding(notSetUp)).not.toContain("wa_x");
  });

  it("a plain finding is untouched, and empty stays empty", () => {
    const s = "UNRECOGNISED APP ON THIS WABA — AnalytixLabs (481783677132218). It can send as this number.";
    expect(plainFinding(s)).toBe(s);
    expect(plainFinding("")).toBe("");
    expect(plainFinding(null)).toBe("");
  });

  it("the System health card uses it for failing rows", () => {
    const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
    expect(page).toContain("c.ok ? c.detail : plainFinding(c.detail)");
    expect(page).not.toContain("c.ok ? c.detail : plainError(c.detail)");
  });
});
