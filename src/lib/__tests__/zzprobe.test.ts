import { describe, it, expect } from "vitest";
vi.mock("@/lib/supabase", () => ({ db: () => { throw new Error("no db"); } }));
import { vi } from "vitest";
import { chunkText, headeredChunks, reconstructText } from "@/lib/kb";

function roundTrip(title: string, text: string): string {
  return reconstructText(headeredChunks(title, chunkText(text)));
}

describe("ADVERSARIAL PROBES", () => {
  it("P1: '[...]' at start of legitimate body text gets stripped by HEADER_PREFIX_RE", () => {
    // A document where a real paragraph legitimately starts with bracketed text.
    const body = "[Important Notice]\n\nThe deadline is March 1st. Do not miss it. This is critical information for all students applying to the program this year and onward.";
    const headered = headeredChunks("MyDoc", chunkText(body));
    console.log("P1 headered[0]:", JSON.stringify(headered[0]));
    const rebuilt = reconstructText(headered);
    console.log("P1 rebuilt:", JSON.stringify(rebuilt));
    // Does the legitimate "[Important Notice]" survive?
    expect(rebuilt).toContain("[Important Notice]");
  });

  it("P2: a legitimate body line eaten by the bare-label heading heuristic", () => {
    // "Eligibility:" on its own line is body emphasis, but treated as heading.
    const text = "Eligibility:\n\nGraduates only.";
    const out = chunkText(text);
    console.log("P2:", JSON.stringify(out));
    // It is treated as a heading - the colon line is consumed into "## Eligibility"
    // Round trip:
    const rt = roundTrip("Doc", text);
    console.log("P2 roundtrip:", JSON.stringify(rt));
    expect(rt).toContain("Graduates only");
  });

  it("P3: mergeOverlap collapses coincidental >=40 char prefix/suffix -> DATA LOSS", () => {
    // Two adjacent chunks where the suffix of one coincidentally equals the prefix of next
    // for >= 40 chars, but they are DISTINCT content (not real overlap).
    const a = "Start. " + "x".repeat(50);
    const b = "x".repeat(50) + " End distinct content.";
    const merged = reconstructText([a, b]);
    console.log("P3 a:", JSON.stringify(a));
    console.log("P3 b:", JSON.stringify(b));
    console.log("P3 merged:", JSON.stringify(merged));
    // The 50 x's in b should NOT be dropped if they are genuinely separate data
    // (but mergeOverlap can't tell). This demonstrates potential collapse.
    expect(merged).toContain("End distinct content");
  });

  it("P4: document with NO blank lines (single newlines only)", () => {
    const text = "Line one of the doc.\nLine two of the doc.\nLine three with fees INR 50000.";
    const out = chunkText(text);
    console.log("P4 chunks:", JSON.stringify(out));
    const rt = roundTrip("Doc", text);
    console.log("P4 roundtrip:", JSON.stringify(rt));
    expect(rt).toContain("INR 50000");
  });

  it("P5: document with only a heading, no body", () => {
    const text = "## Fees";
    const out = chunkText(text);
    console.log("P5 chunks:", JSON.stringify(out));
    const rt = roundTrip("Doc", text);
    console.log("P5 roundtrip:", JSON.stringify(rt));
  });

  it("P6: two consecutive headings (second loses content position)", () => {
    const text = "## Section A\n\n## Section B\n\nBody under B.";
    const out = chunkText(text);
    console.log("P6 chunks:", JSON.stringify(out, null, 2));
    const rt = roundTrip("Doc", text);
    console.log("P6 roundtrip:", JSON.stringify(rt));
    expect(rt).toContain("Section A");
    expect(rt).toContain("Section B");
    expect(rt).toContain("Body under B");
  });

  it("P7: heading text appears as duplicate after reprocess (## x normalization)", () => {
    // A real markdown heading "### Fees" -> normalized to "## Fees" -> not idempotent text-wise
    const text = "### Fees\n\nINR 50,000.";
    const out = chunkText(text);
    console.log("P7 chunks:", JSON.stringify(out));
    const once = roundTrip("Doc", text);
    const twice = roundTrip("Doc", once);
    console.log("P7 once:", JSON.stringify(once));
    console.log("P7 twice:", JSON.stringify(twice));
    expect(twice).toBe(once);
  });

  it("P8: unicode heading / body", () => {
    const text = "## शुल्क\n\nपाठ्यक्रम शुल्क ₹50,000 है।";
    const out = chunkText(text);
    console.log("P8 chunks:", JSON.stringify(out));
    const rt = roundTrip("कोर्स", text);
    console.log("P8 roundtrip:", JSON.stringify(rt));
    expect(rt).toContain("₹50,000");
  });

  it("P9: empty string", () => {
    expect(chunkText("")).toEqual([]);
    expect(reconstructText([])).toBe("");
    console.log("P9 ok");
  });

  it("P10: overlap merge across a heading boundary loses content", () => {
    // Build a doc large enough to force overlap chunking, then verify NO loss after reconstruct.
    const para = "The Data Science program covers Python, statistics, machine learning, deep learning, NLP, and a real-world capstone project that ties everything together for working professionals. ";
    const text = (para.repeat(6)).trim();
    const out = chunkText(text);
    console.log("P10 num chunks:", out.length, "lengths:", out.map(c=>c.content.length));
    const rt = roundTrip("Doc", text);
    console.log("P10 src len:", text.length, "rt len:", rt.length);
    // No content loss: every word window present
    expect(rt.replace(/\s+/g," ").trim()).toBe(text.replace(/\s+/g," ").trim());
  });

  it("P11: oversized paragraph hard-split mid-char then reconstruct - overlap exactly OVERLAP", () => {
    // A single monster line with no breaks, length > TARGET*1.5, forces mid-char hard split.
    // The slices overlap by TARGET-(TARGET-OVERLAP) = OVERLAP=150 chars. mergeOverlap must recover.
    const line = "ABCDEFGHIJ".repeat(300); // 3000 chars, no newline
    const out = chunkText(line);
    console.log("P11 num chunks:", out.length, "lengths:", out.map(c=>c.content.length));
    const rt = roundTrip("Doc", line);
    console.log("P11 src len:", line.length, "rt len:", rt.length);
    expect(rt).toBe(line);
  });

  it("P11b: monster line of DISTINCT chars - hard split overlap recovery", () => {
    // Distinct characters so overlap matching is real, length 3000
    let line = "";
    for (let i=0;i<3000;i++) line += String.fromCharCode(33 + (i % 90));
    const out = chunkText(line);
    console.log("P11b num chunks:", out.length, "lengths:", out.map(c=>c.content.length));
    const rt = roundTrip("Doc", line);
    console.log("P11b src len:", line.length, "rt len:", rt.length, "equal:", rt===line);
    expect(rt).toBe(line);
  });

  it("P12: hard-split where overlap region < 40 chars after dedup - merge fails", () => {
    // mergeOverlap requires >=40 char match. Hard split overlap is exactly 150 (OVERLAP).
    // But what if a chunk's tail is < 40 unique? Test repetitive content.
    const line = "AB".repeat(2000); // 4000 chars
    const out = chunkText(line);
    console.log("P12 num chunks:", out.length);
    const rt = roundTrip("Doc", line);
    console.log("P12 src len:", line.length, "rt len:", rt.length, "equal:", rt===line);
    // Highly repetitive: mergeOverlap may collapse too much.
    expect(rt).toBe(line);
  });

  it("P13: '## ' prefix appears in real body text", () => {
    const text = "Use the command ## to comment.\n\nNext paragraph here with more content to verify.";
    const out = chunkText(text);
    console.log("P13 chunks:", JSON.stringify(out));
    const rt = roundTrip("Doc", text);
    console.log("P13 roundtrip:", JSON.stringify(rt));
    expect(rt).toContain("Next paragraph");
  });

  it("P14: label heuristic with key:value where value on next paragraph", () => {
    // "Total Fees:" then value -> heading promoted, '## Total Fees' injected.
    // After reconstruct + re-chunk, is it idempotent? And does ## prefix accumulate?
    const text = "Total Fees:\n\nINR 50,000 payable in instalments.";
    const once = roundTrip("Doc", text);
    const twice = roundTrip("Doc", once);
    const thrice = roundTrip("Doc", twice);
    console.log("P14 once:", JSON.stringify(once));
    console.log("P14 twice:", JSON.stringify(twice));
    console.log("P14 thrice:", JSON.stringify(thrice));
    expect(thrice).toBe(once);
  });
});
