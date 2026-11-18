import { describe, it, expect } from "vitest";
import { parseLsqWebhook } from "../lsqwebhook";

describe("parseLsqWebhook", () => {
  it("parses the recommended explicit mail-merge payload", () => {
    const ev = parseLsqWebhook({
      event: "owner_changed",
      Phone: "+91-83688 72108",
      FirstName: "Asha",
      LastName: "Verma",
      EmailAddress: "asha@example.com",
      OwnerEmail: "Counselor.One@AnalytixLabs.co.in",
      OwnerName: "Counselor One",
      ProspectStage: "Future Interest",
      ProspectID: "abc-123",
      Source: "PPC",
    });
    expect(ev).toEqual({
      event: "owner_changed",
      phone: "918368872108",
      name: "Asha Verma",
      email: "asha@example.com",
      ownerEmail: "counselor.one@analytixlabs.co.in",
      ownerName: "Counselor One",
      stage: "Future Interest",
      // Absent from this payload, and null rather than missing: a stage-change
      // automation posts no score, and treating that as a re-grading would
      // fire a nurture nobody asked for.
      leadScore: null,
      leadId: "abc-123",
      source: "PPC",
      // Same reasoning: absent from the payload, null rather than missing.
      // These two decide whether the lead sees days 7, 12 and 18 at all.
      course: null,
      city: null,
      pageUrl: null,
      campaign: null,
      fbclid: null,
      gclid: null,
    });
  });

  it("parses LSQ's standard flat lead JSON (OwnerIdEmailAddress)", () => {
    const ev = parseLsqWebhook({
      ProspectID: "guid-1",
      FirstName: "Ravi",
      Mobile: "8368872108",
      OwnerIdEmailAddress: "owner@org.in",
      OwnerIdName: "Owner Person",
      ProspectStage: "New",
    });
    expect(ev.event).toBe("unknown");            // no explicit marker
    expect(ev.phone).toBe("8368872108");
    expect(ev.name).toBe("Ravi");
    expect(ev.ownerEmail).toBe("owner@org.in");
    expect(ev.ownerName).toBe("Owner Person");
    expect(ev.stage).toBe("New");
    expect(ev.leadId).toBe("guid-1");
  });

  it("unwraps Before/After update shapes — After wins over the root", () => {
    const ev = parseLsqWebhook({
      ProspectID: "guid-2",
      Before: { ProspectStage: "New", Phone: "918368872108" },
      After: { ProspectStage: "Qualified", Phone: "918368872108" },
    });
    expect(ev.stage).toBe("Qualified");
    expect(ev.phone).toBe("918368872108");
  });

  it("never mistakes owner fields for the lead's phone/email; skips unresolved merge tokens and 'null'", () => {
    const ev = parseLsqWebhook({
      OwnerPhone: "9999999999",
      Phone: "@{Lead:Phone,}",           // unresolved mail-merge → absent
      EmailAddress: "null",
      OwnerEmail: "owner@org.in",
      Mobile: "83688 72108",
    });
    expect(ev.phone).toBe("8368872108");   // from Mobile, not OwnerPhone
    expect(ev.email).toBeNull();
    expect(ev.ownerEmail).toBe("owner@org.in");
  });

  it("tolerates junk: empty body, arrays, short phones", () => {
    expect(parseLsqWebhook(null).phone).toBeNull();
    expect(parseLsqWebhook([1, 2]).phone).toBeNull();
    expect(parseLsqWebhook({ Phone: "12345" }).phone).toBeNull();   // <10 digits
    expect(parseLsqWebhook({ Phone: "12345678901234567890" }).phone).toBeNull();   // >15
  });

  it("owner given as a bare name lands in ownerName, not ownerEmail", () => {
    const ev = parseLsqWebhook({ Owner: "Jahnabi", Phone: "918368872108" });
    expect(ev.ownerEmail).toBeNull();
    expect(ev.ownerName).toBe("Jahnabi");
  });

  it("exact Phone/Mobile beats fuzzy phone-ish fields regardless of key order", () => {
    const ev = parseLsqWebhook({ AlternatePhone: "911111111111", Phone: "918368872108" });
    expect(ev.phone).toBe("918368872108");
    // fuzzy fallback still works when no exact field carries a usable number
    const ev2 = parseLsqWebhook({ Phone: "", AlternatePhone: "911111111111" });
    expect(ev2.phone).toBe("911111111111");
  });

  it("reads the lead score a counsellor set", () => {
    const ev = parseLsqWebhook({ Phone: "918368872108", mx_Lead_Score: "Hot" });
    expect(ev.leadScore).toBe("Hot");
    expect(parseLsqWebhook({ Phone: "918368872108", Lead_Score: "Warm" }).leadScore).toBe("Warm");
  });

  it("does NOT mistake LeadSquared's automatic scores for the counsellor's", () => {
    // The load-bearing one. EngagementScore and QualityScore01 move on their
    // own as the lead browses, so a fuzzy /score/ match would fire a nurture
    // nobody configured, at a moment nobody chose. Only the hand-set field
    // counts.
    const ev = parseLsqWebhook({ Phone: "918368872108", EngagementScore: "72", QualityScore01: "40", Score: "15" });
    expect(ev.leadScore).toBeNull();
  });

  it("carries no score when the payload does not include the field", () => {
    // A stage-change automation posts no score, and must not be read as one —
    // an empty value would look like a re-grading to Junk-or-nothing.
    expect(parseLsqWebhook({ Phone: "918368872108", ProspectStage: "Enquiry" }).leadScore).toBeNull();
  });
});

// Three of the five drip steps are addressed by the lead's course and city.
// `attrIn` reads a missing value as "no" — deliberately, because day 12 makes
// a salary and refund claim — so a lead arriving without them receives day 3
// and day 28 and nothing in between. Until these fields existed, that was
// every lead the stage poll created.
describe("the course and city the drip is addressed by", () => {
  it("reads mx_Course_Interested, the field this instance actually fills", () => {
    const ev = parseLsqWebhook({
      Phone: "8368872108",
      mx_Course_Interested: "Adv. Cert. in Data Analytics & AI",
      mx_City: "Gurgaon",
    });
    expect(ev.course).toBe("Adv. Cert. in Data Analytics & AI");
    expect(ev.city).toBe("Gurgaon");
  });

  it("falls back to mx_Course_Suggested, but prefers what the LEAD asked for", () => {
    // Suggested is the counsellor's recommendation; Interested is the
    // enquiry. Addressing someone by a course they never asked about reads
    // worse than not addressing them at all.
    const ev = parseLsqWebhook({
      Phone: "8368872108",
      mx_Course_Interested: "Certified Business Analytics",
      mx_Course_Suggested: "Full Stack AI",
    });
    expect(ev.course).toBe("Certified Business Analytics");
  });

  it("treats LeadSquared's empties as absent, not as a course", () => {
    for (const junk of ["", "   ", "null", "@{Lead:mx_Course_Interested,}"]) {
      const ev = parseLsqWebhook({ Phone: "8368872108", mx_Course_Interested: junk });
      expect(ev.course, junk).toBeNull();
    }
  });

  it("picks them out of the Before/After/Current shape too", () => {
    // The shape the live Automation actually posts.
    const ev = parseLsqWebhook({
      Before: { ProspectStage: "RNR", mx_City: "Delhi" },
      After: { Phone: "8368872108", ProspectStage: "Not Reachable", mx_Course_Interested: "Data Science", mx_City: "Noida" },
    });
    expect(ev.stage).toBe("Not Reachable");
    expect(ev.course).toBe("Data Science");
    expect(ev.city).toBe("Noida");      // After wins over Before
  });
});
