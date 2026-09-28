// Which lead fields come back from LeadSquared, and why it matters.
//
// fetchLeads sends ONE condition to LeadSquared as the anchor and evaluates
// every other condition here, against the columns it asked for. So a field
// missing from that list does not go unfiltered — matchesCond reads it as
// empty and refuses the lead, and the query returns nobody with nothing on
// screen to explain it.
//
// That is exactly how the score fields behaved. A counsellor grades a lead
// Hot, somebody adds "Lead Score equals Hot" as a second condition, and the
// preview says zero. As the single anchor it worked, because LeadSquared did
// the filtering; combined with anything else it could not.
import { describe, it, expect } from "vitest";
import { LEAD_COLUMNS } from "../leadsquared";

describe("the columns fetched for condition matching", () => {
  it("includes the score a counsellor sets by hand", () => {
    // Hot / Warm / Cold / Junk, set in LeadSquared by the person on the call.
    // This is the field the drip audience is meant to be built from.
    expect(LEAD_COLUMNS).toContain("mx_Lead_Score");
  });

  it("includes LeadSquared's own numeric scores", () => {
    for (const f of ["Score", "EngagementScore", "QualityScore01"]) {
      expect(LEAD_COLUMNS, f).toContain(f);
    }
  });

  it("still includes everything the audience builder already relied on", () => {
    // Dropping one of these would silently empty an existing saved audience,
    // the same way the score fields were empty.
    for (const f of ["ProspectID", "Phone", "Mobile", "ProspectStage", "Source", "OwnerIdName", "mx_City", "CreatedOn"]) {
      expect(LEAD_COLUMNS, f).toContain(f);
    }
  });

  it("names each column once", () => {
    expect(new Set(LEAD_COLUMNS).size).toBe(LEAD_COLUMNS.length);
  });

  it("carries the two fields a phone can come from", () => {
    // fetchLeads reads Mobile first, then Phone. Losing either loses leads
    // that only have the other one.
    expect(LEAD_COLUMNS).toContain("Mobile");
    expect(LEAD_COLUMNS).toContain("Phone");
  });
});
