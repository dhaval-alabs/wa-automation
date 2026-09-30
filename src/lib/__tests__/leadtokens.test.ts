// What fills {{1}} for this lead.
//
// The lookup tables are transcribed from the message library's own tables
// (sections 3). The tests that matter most are the two that tie an AUDIENCE
// list to the TABLE it gates: a lead who passes the audience but has no
// value in the table receives a template with a blank in it, or none at all,
// and neither failure says why.
import { describe, it, expect } from "vitest";
import {
  leadTokens, missingTokens, firstName, normCourse,
  COURSE_ROLES, MIN_CTC, CENTRES, CITY_CENTRE,
  CTC_COURSE_VALUES, ROLE_COURSE_VALUES, CLASSROOM_COURSES, CENTRE_CITIES,
} from "@/lib/leadtokens";

const lead = (attributes: Record<string, string>, name = "Rahul Sharma") => ({ name, attributes });

describe("the audience lists and the lookup tables agree", () => {
  // The whole point of these two. An audience rule normalises a value by
  // lowercasing and trimming; normCourse also folds "&" into "and" and
  // strips punctuation. A value that passes one and misses the other is a
  // lead who gets the message with an empty variable in it.
  it("every course allowed through R+10 has a min_ctc", () => {
    for (const c of CTC_COURSE_VALUES) {
      expect(MIN_CTC[normCourse(c)], `${c} passes R+10's audience but has no min_ctc`).toBeTruthy();
    }
  });

  it("every course allowed through R+2 has a role pair", () => {
    for (const c of ROLE_COURSE_VALUES) {
      expect(COURSE_ROLES[normCourse(c)], `${c} passes R+2's audience but has no roles`).toBeTruthy();
    }
  });

  it("every classroom course also has a role pair — R+15 names the course", () => {
    for (const c of CLASSROOM_COURSES) expect(COURSE_ROLES[normCourse(c)]).toBeTruthy();
  });

  it("every centre city maps to a real centre", () => {
    for (const c of CENTRE_CITIES) {
      const key = CITY_CENTRE[normCourse(c)];
      expect(key, `${c} passes R+15's audience but maps to no centre`).toBeTruthy();
      expect(CENTRES[key]).toBeTruthy();
    }
  });

  it("'Executive Data Science & AI' resolves — the ampersand case", () => {
    // This is the spelling that breaks if the two normalisers drift: an
    // audience keeps the "&", the table key does not.
    expect(MIN_CTC[normCourse("Executive Data Science & AI")]).toBe("₹10 lakh");
    expect(MIN_CTC[normCourse("Executive Certification in Data Science & AI")]).toBe("₹10 lakh");
  });

  it("AI for Managers has no roles, so it cannot pass R+2", () => {
    expect(COURSE_ROLES[normCourse("AI for Managers")]).toBeUndefined();
    expect(ROLE_COURSE_VALUES as readonly string[]).not.toContain("AI for Managers");
  });

  it("courses without the terms have no min_ctc", () => {
    for (const c of ["GenAI", "Agentic AI", "Business Analytics", "AI for Managers"]) {
      expect(MIN_CTC[normCourse(c)], `${c} must not carry a CTC figure`).toBeUndefined();
    }
  });
});

describe("firstName", () => {
  it("takes the first word", () => {
    expect(firstName("Rahul Sharma")).toBe("Rahul");
  });

  it("tidies shouting and sloppiness", () => {
    expect(firstName("RAHUL SHARMA")).toBe("Rahul");
    expect(firstName("rahul")).toBe("Rahul");
    expect(firstName("  Rahul  ")).toBe("Rahul");
  });

  it("keeps names that are not plain ASCII", () => {
    expect(firstName("José García")).toBe("José");
    expect(firstName("प्रिया शर्मा")).toBe("प्रिया");
  });

  it("keeps a hyphen or apostrophe", () => {
    expect(firstName("Anne-Marie Dubois")).toBe("Anne-marie");
    expect(firstName("O'Brien")).toBe("O'brien");
  });

  it("returns nothing for a phone number — 'Hi 9876543210' is worse than silence", () => {
    expect(firstName("9876543210")).toBe("");
    expect(firstName("+91 98765 43210")).toBe("");
  });

  it("returns nothing for nothing", () => {
    expect(firstName("")).toBe("");
    expect(firstName(null)).toBe("");
    expect(firstName(undefined)).toBe("");
  });
});

describe("leadTokens", () => {
  it("derives the roles from the course", () => {
    const t = leadTokens(lead({ course: "Data Science" }));
    expect(t.role_1).toBe("Data Scientist");
    expect(t.role_2).toBe("Machine Learning Engineer");
  });

  it("derives the CTC from the course", () => {
    expect(leadTokens(lead({ course: "Full Stack AI" })).min_ctc).toBe("₹6 lakh");
    expect(leadTokens(lead({ course: "Executive Data Science & AI" })).min_ctc).toBe("₹10 lakh");
  });

  it("derives the nearest centre from the city", () => {
    expect(leadTokens(lead({ city: "Bengaluru" })).centre_name).toBe("Bangalore");
    expect(leadTokens(lead({ city: "Gurugram" })).centre_name).toBe("Gurgaon");
    expect(leadTokens(lead({ city: "Ghaziabad" })).centre_name).toBe("Noida");
    expect(leadTokens(lead({ city: "Bengaluru" })).centre_address).toMatch(/HSR Layout/);
  });

  it("reads attributes whatever case the CRM used", () => {
    expect(leadTokens(lead({ Course: "Data Science" })).role_1).toBe("Data Scientist");
    expect(leadTokens(lead({ CITY: "noida" })).centre_name).toBe("Noida");
  });

  it("passes plain attributes through, lowercased", () => {
    expect(leadTokens(lead({ Source: "Google Ads" })).source).toBe("Google Ads");
  });

  it("a derived value cannot be shadowed by an attribute of the same name", () => {
    // A stale CRM field called min_ctc must not outrank the table — that is
    // how an unverified figure reaches a lead.
    const t = leadTokens(lead({ course: "Data Science", min_ctc: "₹99 lakh" }));
    expect(t.min_ctc).toBe("₹6 lakh");
  });

  it("leaves a derived value empty when the course is unknown", () => {
    const t = leadTokens(lead({ course: "Underwater Basket Weaving" }));
    expect(t.role_1).toBe("");
    expect(t.min_ctc).toBe("");
  });

  it("survives a lead with nothing on it", () => {
    const t = leadTokens(null);
    expect(t.first_name).toBe("");
    expect(t.min_ctc).toBe("");
  });
});

describe("missingTokens — an empty variable must never be sent", () => {
  it("names the tokens that resolve to nothing", () => {
    const t = leadTokens(lead({}, ""));
    expect(missingTokens(["{first_name}"], t)).toEqual(["first_name"]);
  });

  it("is empty when everything resolves", () => {
    const t = leadTokens(lead({ course: "Data Science" }));
    expect(missingTokens(["{first_name}", "{course}", "{role_1}"], t)).toEqual([]);
  });

  it("counts whitespace as missing", () => {
    expect(missingTokens(["{course}"], { course: "   " })).toEqual(["course"]);
  });

  it("reports each token once, however often it appears", () => {
    expect(missingTokens(["{x}", "{x} and {x}"], {})).toEqual(["x"]);
  });

  it("ignores literal text", () => {
    expect(missingTokens(["Hello there"], {})).toEqual([]);
  });

  it("catches the R+10 case: passes the audience, no figure in the table", () => {
    // If the audience list and MIN_CTC ever drift, this is what stops the
    // lead receiving "• minimum CTC on your programme".
    const t = leadTokens(lead({ course: "Business Analytics" }));
    expect(missingTokens(["{min_ctc}"], t)).toEqual(["min_ctc"]);
  });
});
