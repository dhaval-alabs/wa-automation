// The OKF library: a fixed spine of subject areas, and the rules that decide
// where an uploaded concept goes and whether it may go live.
//
// The whole point is that anyone can upload anything without the library's
// shape depending on who uploaded it. So: uploads may not invent areas, a
// concept nobody can place is reviewed rather than guessed at, and an upload
// that contradicts a live answer is quarantined instead of published.
import { describe, it, expect } from "vitest";
import {
  KB_AREAS, areaBySlug, areaChoices,
  classifyByKeywords, reconcile, comparableFacts, factsDisagree, sourceRank,
  type LibraryConcept,
} from "@/lib/kblibrary";

const concept = (over: Partial<LibraryConcept> = {}): LibraryConcept => ({
  path: "faq/x.md", type: "faq", title: "X", body: "Body.", tags: [], status: "active",
  source: "Brochure", ...over,
});

describe("the spine", () => {
  it("is a fixed, non-empty list of areas", () => {
    expect(KB_AREAS.length).toBeGreaterThan(5);
  });

  it("gives every area a slug, a title and a description", () => {
    for (const a of KB_AREAS) {
      expect(a.slug, JSON.stringify(a)).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(a.title.trim().length).toBeGreaterThan(0);
      // The description is the classifier's signal AND the portal's help text,
      // so an empty one breaks filing and leaves an uploader with no guidance.
      expect(a.description.trim().length, a.slug).toBeGreaterThan(20);
    }
  });

  it("has no duplicate slugs — the slug is a directory name", () => {
    const slugs = KB_AREAS.map(a => a.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it("covers what leads actually ask about", () => {
    const slugs = KB_AREAS.map(a => a.slug);
    for (const needed of ["courses", "fees", "centres", "admissions", "placements"]) {
      expect(slugs, `no area for ${needed}`).toContain(needed);
    }
  });

  it("offers every area an example, so the portal can show what belongs there", () => {
    for (const a of KB_AREAS) expect(a.examples.length, a.slug).toBeGreaterThan(0);
  });

  it("looks an area up by slug, and refuses an unknown one", () => {
    expect(areaBySlug("fees")?.title).toBeTruthy();
    expect(areaBySlug("not-an-area")).toBeNull();
    expect(areaBySlug("FEES")?.slug).toBe("fees");     // case is not a new area
  });

  it("lists areas for a picker, in a stable order", () => {
    expect(areaChoices().map(c => c.slug)).toEqual(KB_AREAS.map(a => a.slug));
  });
});

describe("filing an uploaded concept", () => {
  const file = (text: string) => classifyByKeywords(text);

  it("files fees talk under fees", () => {
    expect(file("The course fee is 85,000 INR and EMI options are available.").area).toBe("fees");
  });

  it("files a centre question under centres", () => {
    expect(file("Our Noida centre runs weekend classroom batches near Sector 2.").area).toBe("centres");
  });

  it("files placement claims under placements", () => {
    expect(file("90%+ placement record, with dedicated placement support and partner companies.").area).toBe("placements");
  });

  it("files eligibility and batch dates under admissions", () => {
    expect(file("Eligibility: any graduate. The next batch starts on 2 November; apply online.").area).toBe("admissions");
  });

  it("files a course description under courses", () => {
    expect(file("The Data Analytics programme covers SQL, Python and Power BI across its syllabus modules.").area).toBe("courses");
  });

  it("refuses to guess when nothing matches", () => {
    // A concept filed into the wrong area is worse than one a human looks at:
    // it is findable only by accident and nobody knows it is misfiled.
    const r = file("The quick brown fox jumped over the lazy dog.");
    expect(r.area).toBeNull();
    expect(r.confidence).toBe(0);
  });

  it("refuses to guess when two areas tie", () => {
    // Equal evidence for two areas is not a 50/50 bet worth taking silently.
    const r = file("fee fee placement placement");
    expect(r.area).toBeNull();
  });

  it("reports a confidence a caller can threshold on", () => {
    const strong = file("Fees, EMI, instalments, payment plan, scholarship and refund of the course fee.");
    expect(strong.confidence).toBeGreaterThan(0);
    expect(strong.area).toBe("fees");
  });
});

describe("comparing the facts two concepts state", () => {
  it("pulls out the figures a lead would act on", () => {
    const f = comparableFacts("Fee is ₹85,000 for 6 months with 90% placement and 50% refund.");
    expect(f.money).toContain("85000");
    expect(f.months).toContain("6");
    expect(f.percents).toEqual(expect.arrayContaining(["90", "50"]));
  });

  it("reads ₹ and Rs and bare lakh figures alike", () => {
    expect(comparableFacts("Rs. 85,000").money).toContain("85000");
    expect(comparableFacts("₹6 lakh").money).toContain("600000");
    expect(comparableFacts("6 LPA").money).toContain("600000");
  });

  it("sees no disagreement between two phrasings of the same facts", () => {
    expect(factsDisagree(
      "The fee is ₹85,000 and the course runs 6 months.",
      "Course duration 6 months. Fee: Rs 85,000.",
    )).toBe(false);
  });

  it("sees a disagreement when a figure actually changes", () => {
    expect(factsDisagree("The fee is ₹85,000.", "The fee is ₹90,000.")).toBe(true);
  });

  it("does not call it a disagreement when one side simply says less", () => {
    // A short summary that omits the duration is not a contradiction, and
    // treating it as one would fill the review queue with noise.
    expect(factsDisagree("Fee ₹85,000, runs 6 months.", "Fee ₹85,000.")).toBe(false);
  });

  it("ignores prose differences entirely", () => {
    expect(factsDisagree("Our flagship programme costs ₹85,000.", "Price: ₹85,000. Enrol today!")).toBe(false);
  });
});

describe("reconcile — what an upload is allowed to do to a live answer", () => {
  const existing = concept({ path: "fees/tuition.md", body: "The fee is ₹85,000 for 6 months.", tags: ["website"] });

  it("publishes a concept on a subject nothing covers yet", () => {
    const r = reconcile(concept({ path: "fees/new.md", body: "Scholarships are available." }), []);
    expect(r.action).toBe("publish");
    expect(r.concept.status).toBe("active");
  });

  it("merges a restatement that agrees, keeping one canonical concept", () => {
    const incoming = concept({ path: "fees/tuition.md", body: "Fee: Rs 85,000. Duration 6 months.", tags: ["brochure"], source: "Brochure" });
    const r = reconcile(incoming, [existing]);
    expect(r.action).toBe("merge");
    expect(r.concept.status).toBe("active");
  });

  it("unions the tags on a merge, so no channel loses access", () => {
    // wa_channels.kb_tag filters on tags. Dropping one would silently cut a
    // number off from knowledge it can reach today.
    const incoming = concept({ path: "fees/tuition.md", body: "Fee: Rs 85,000.", tags: ["brochure"] });
    const r = reconcile(incoming, [existing]);
    expect(r.concept.tags.sort()).toEqual(["brochure", "website"]);
  });

  it("records every source a merged concept came from", () => {
    const incoming = concept({ path: "fees/tuition.md", body: "Fee: Rs 85,000.", source: "Brochure" });
    const r = reconcile(incoming, [concept({ ...existing, source: "Website export" })]);
    expect(r.concept.sources.sort()).toEqual(["Brochure", "Website export"]);
  });

  it("QUARANTINES an upload that contradicts an EQUALLY trusted live answer", () => {
    // The guarantee the whole design exists for: an upload can never silently
    // change what the bot tells a lead. Where the two sources rank the same,
    // no ranking can settle it and a person decides.
    const sameRank = concept({ ...existing, tags: [], source: "Brochure", sources: ["Brochure"] });
    const incoming = concept({ path: "fees/tuition.md", body: "The fee is ₹90,000 for 6 months.", source: "Brochure" });
    const r = reconcile(incoming, [sameRank]);
    expect(r.action).toBe("quarantine");
    expect(r.concept.status).toBe("pending");
  });

  it("never lets a contradiction go live on a lower-ranked source", () => {
    // existing is website-tagged; the incoming brochure is outranked, so the
    // published answer stands and the newcomer is filed away, not queued.
    const incoming = concept({ path: "fees/tuition.md", body: "The fee is ₹90,000 for 6 months.", source: "Brochure" });
    const r = reconcile(incoming, [existing]);
    expect(r.concept.status).not.toBe("active");
    expect(r.supersede).toEqual([]);
  });

  it("leaves the live answer live while the conflict waits", () => {
    const incoming = concept({ path: "fees/tuition.md", body: "The fee is ₹90,000." });
    const r = reconcile(incoming, [existing]);
    expect(r.supersede).toEqual([]);                 // nothing is retired on a conflict
    expect(existing.status).toBe("active");          // untouched
  });

  it("explains the conflict in terms a person can act on", () => {
    const incoming = concept({ path: "fees/tuition.md", body: "The fee is ₹90,000." });
    const r = reconcile(incoming, [existing]);
    expect(r.reason).toMatch(/85000/);
    expect(r.reason).toMatch(/90000/);
  });

  it("holds a concept nobody could file, rather than dumping it somewhere", () => {
    const r = reconcile(concept({ path: "", body: "Lorem ipsum." }), [], { area: null });
    expect(r.action).toBe("quarantine");
    expect(r.reason).toMatch(/could not be filed|area/i);
  });

  it("never returns a pending concept as indexable", () => {
    const incoming = concept({ path: "fees/tuition.md", body: "The fee is ₹90,000." });
    expect(reconcile(incoming, [existing]).concept.status).not.toBe("active");
  });
});

describe("which source wins when two disagree", () => {
  // Priority set by Priyesh, 6 Oct 2026: the website is maintained and public,
  // so it is the most current; the brochure is a snapshot that goes stale;
  // everything else is older still.
  it("ranks website above brochure above the rest", () => {
    expect(sourceRank("knowledge-base-export-website.md")).toBeLessThan(sourceRank("Brochure"));
    expect(sourceRank("Brochure")).toBeLessThan(sourceRank("analytixlabs_knowledge_base_mail.md"));
  });

  it("recognises the website whether it is named in the title or the tag", () => {
    expect(sourceRank("AnalytixLabs FAQ (website)")).toBe(sourceRank("knowledge-base-export-website.md"));
    expect(sourceRank("KNOWLEDGE_BASE_MASTER.pdf", ["Website"])).toBe(sourceRank("knowledge-base-export-website.md"));
  });

  it("gives an unknown source the lowest rank rather than refusing it", () => {
    expect(sourceRank("Some file nobody listed.docx")).toBeGreaterThan(sourceRank("Brochure"));
  });

  it("publishes a better-sourced contradiction and retires the old answer", () => {
    const livePrice = concept({ path: "fees/tuition.md", body: "The programme fee is ₹85,000 for 6 months.", source: "Brochure", sources: ["Brochure"] });
    const incoming = concept({ path: "fees/tuition.md", body: "The programme fee is ₹87,320 for 6 months.", source: "knowledge-base-export-website.md" });
    const r = reconcile(incoming, [livePrice]);
    expect(r.action).toBe("publish");
    expect(r.supersede).toEqual(["fees/tuition.md"]);
    expect(r.reason).toMatch(/website/i);
  });

  it("refuses a worse-sourced contradiction outright, leaving the live answer alone", () => {
    const liveWeb = concept({ path: "fees/tuition.md", body: "The programme fee is ₹87,320 for 6 months.", source: "knowledge-base-export-website.md", sources: ["knowledge-base-export-website.md"] });
    const stale = concept({ path: "fees/tuition.md", body: "The programme fee is ₹85,000 for 6 months.", source: "Brochure" });
    const r = reconcile(stale, [liveWeb]);
    expect(r.action).toBe("supersede-incoming");
    expect(r.supersede).toEqual([]);
    expect(r.reason).toMatch(/lower priority|outranked/i);
  });

  it("still asks a person when two EQUAL sources disagree", () => {
    // Precedence can only settle a conflict between different sources. Two
    // brochures disagreeing is a question about the content, not the ranking.
    const live = concept({ path: "fees/tuition.md", body: "Fee ₹85,000 for 6 months.", source: "Brochure", sources: ["Brochure"] });
    const other = concept({ path: "fees/tuition.md", body: "Fee ₹90,000 for 6 months.", source: "Brochure" });
    expect(reconcile(other, [live]).action).toBe("quarantine");
  });

  it("does not let precedence override agreement — a restatement still merges", () => {
    const live = concept({ path: "fees/tuition.md", body: "Fee ₹85,000 for 6 months.", source: "Brochure", sources: ["Brochure"], tags: ["brochure"] });
    const web = concept({ path: "fees/tuition.md", body: "The fee is Rs 85,000, over 6 months.", source: "knowledge-base-export-website.md", tags: ["website"] });
    const r = reconcile(web, [live]);
    expect(r.action).toBe("merge");
    expect(r.concept.tags.sort()).toEqual(["brochure", "website"]);
  });
})

describe("a keyword is a word, not a run of letters", () => {
  // Found by auditing the classifier against ordinary English. Both of these
  // filed with FULL confidence, which is the worst combination: wrong and
  // certain. "fee" sits inside "coffee"; "emi" sits inside "academic".
  it("does not find a fee inside coffee", () => {
    expect(classifyByKeywords("We serve free coffee in the lounge.").area).not.toBe("fees");
  });

  it("does not find EMI inside academic", () => {
    expect(classifyByKeywords("Our academic standards are high.").area).not.toBe("fees");
  });

  it("does not find a job inside jobbing or a role inside enrolled", () => {
    expect(classifyByKeywords("The student enrolled last week.").area).not.toBe("placements");
  });

  it("still matches the words it is meant to", () => {
    expect(classifyByKeywords("The course fee is ₹85,000 with EMI available.").area).toBe("fees");
    expect(classifyByKeywords("Our Noida centre has a classroom at that address.").area).toBe("centres");
  });

  it("still matches an inflection of a longer stem", () => {
    // "eligib" has to reach "eligibility" without every form being listed.
    expect(classifyByKeywords("Eligibility: any graduate may apply for admission to the batch.").area).toBe("admissions");
    expect(classifyByKeywords("We are accredited and our accreditation is current since 2011.").area).toBe("company");
  });
});
