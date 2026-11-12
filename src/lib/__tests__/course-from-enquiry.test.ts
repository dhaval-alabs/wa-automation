// The course a lead enquired about, read from where they enquired.
//
// On 12 November one of the 180 leads in the RNR drip had a course on record,
// so the two course-specific messages were skipped for everybody and the log
// in LeadSquared sat on "about us" for four weeks. LeadSquared's course field
// is junk ("66", "Select"), but the page the lead filled the form on is not.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { courseFromPageUrl, courseFromCampaign, programmeFor } from "../leadtokens";

describe("courseFromPageUrl", () => {
  it("reads the programme from a course page or a landing page", () => {
    expect(courseFromPageUrl("https://www.analytixlabs.co.in/data-analyst-certification-courses/")).toBe("Adv. Cert. in Data Analytics & AI");
    expect(courseFromPageUrl("https://careersuccess.analytixlabs.co.in/lp/data-analyst-ai-course-gurgaon/?utm_source=x")).toBe("Adv. Cert. in Data Analytics & AI");
    expect(courseFromPageUrl("https://www.analytixlabs.co.in/data-analyst-training-course-in-noida")).toBe("Adv. Cert. in Data Analytics & AI");
    expect(courseFromPageUrl("https://careersuccess.analytixlabs.co.in/lp/data-science-ai-course-noida")).toBe("Adv. Cert. in Data Science & GenAI");
    expect(courseFromPageUrl("https://www.analytixlabs.co.in/data-science-specialization-course/lg-ncr")).toBe("Adv. Cert. in Data Science & GenAI");
    expect(courseFromPageUrl("analytixlabs.co.in/business-analytics-course")).toBe("Certified Business Analytics");
    expect(courseFromPageUrl("https://www.analytixlabs.co.in/agentic-ai-course-2")).toBe("Agentic AI");
    expect(courseFromPageUrl("https://www.analytixlabs.co.in/generative-ai-course")).toBe("GenAI");
  });

  it("every answer is a programme the messages can actually speak for", () => {
    for (const u of ["/data-analyst-certification-courses", "/lp/data-science-ai-course-delhi", "/business-analyst-course-in-delhi", "/agentic-ai-course", "/generative-ai-course", "/artificial-intelligence-for-managers-leaders"]) {
      const c = courseFromPageUrl(`https://www.analytixlabs.co.in${u}`);
      expect(c, u).toBeTruthy();
      expect(programmeFor(c), u).toBeTruthy();
    }
  });

  it("never guesses from a page that is not about one programme", () => {
    for (const u of [
      "https://www.analytixlabs.co.in/contact-us/", "https://www.analytixlabs.co.in/", "https://lms.analytixlabs.co.in",
      "https://www.analytixlabs.co.in/free-resources", "https://www.analytixlabs.co.in/pg-in-data-analytics",
      "https://www.analytixlabs.co.in/data-science-using-python", "https://www.analytixlabs.co.in/artificial-intelligence-certification-courses-online",
      "https://www.analytixlabs.co.in/executive-certification-in-data-science-with-ai-specialization",
      "https://www.analytixlabs.co.in/machine-learning-course-certification-training", "not a url at all ::", "", null, undefined,
    ]) expect(courseFromPageUrl(u), String(u)).toBeNull();
  });
});

describe("courseFromCampaign", () => {
  it("reads a search campaign's course code", () => {
    expect(courseFromCampaign("DS-Noida-Leads-Search-18/5/22")).toBe("Adv. Cert. in Data Science & GenAI");
    expect(courseFromCampaign("DA_Bangaluru-Leads-Search-18/5/22")).toBe("Adv. Cert. in Data Analytics & AI");
  });
  it("a masterclass names an event, not a programme the lead asked about", () => {
    expect(courseFromCampaign("AI_Excel_Masterclass_Oct25")).toBeNull();
    expect(courseFromCampaign("AI_DataAnalytics_Masterclass_Oct4")).toBeNull();
    expect(courseFromCampaign("Brand-Leads-Search-16/11/23")).toBeNull();
    expect(courseFromCampaign("")).toBeNull();
  });
});

describe("the stage poll hands both to the drip", () => {
  const read = (p: string) => readFileSync(`${process.cwd()}/src/lib/${p}`, "utf8");
  it("asks LeadSquared for the enquiry page and campaign", () => {
    const lsq = read("leadsquared.ts");
    expect(lsq).toMatch(/"mx_Page_Url", "mx_mx_UTM_Campaign", "SourceCampaign"/);
    expect(lsq).toMatch(/pageUrl: \(lead\.mx_Page_Url/);
  });
  it("uses them only after the lead's own record and our tracked link, and still fill-if-empty", () => {
    const apply = read("lsqapply.ts");
    expect(apply).toMatch(/courseFromLabel\(existingAttrs\.handle_source\)\s*\?\? courseFromPageUrl\(ev\.pageUrl\)\s*\?\? courseFromCampaign\(ev\.campaign\)/);
    expect(apply).toMatch(/if \(programme && !String\(existingAttrs\["Product Name"\] \?\? ""\)\.trim\(\)\)/);
  });
  it("reports an enrolment only when one really started", () => {
    expect(read("lsqapply.ts")).toMatch(/if \(r\?\.enrolled\) enrolled = t\.enroll/);
  });
});
