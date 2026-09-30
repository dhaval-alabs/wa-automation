// What the operator sees in the preview bubble.
//
// The point of a preview is that a mistake is visible BEFORE a real message
// reaches a real phone. So the cases that matter are the ones where the
// preview could lie: a blank where a value will appear, a value where a
// blank will appear, or a button that is not really there.
import { describe, it, expect } from "vitest";
import { fillBody, previewParts, componentOf, isToken, type PreviewTemplate } from "@/lib/templatepreview";

/** T3, as Meta returns it after approval. */
const T3: PreviewTemplate = {
  name: "rnr_03_about_us", language: "en_US", status: "APPROVED",
  components: [
    {
      type: "BODY",
      text: "Hi {{1}}, greetings from AnalytixLabs.\n\nCan we help you find the right course?",
      example: { body_text: [["Rahul"]] },
    },
    { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "Request a callback" }, { type: "QUICK_REPLY", text: "Chat on WhatsApp" }] },
  ],
};

describe("fillBody — which value lands in {{1}}", () => {
  it("shows Meta's approved sample for a per-lead token", () => {
    // "Hi Rahul" tells an operator what the lead reads. "Hi {first_name}"
    // tells them what the code does — which is not what they are checking.
    expect(fillBody("Hi {{1}}, hello", ["{first_name}"], ["Rahul"])).toBe("Hi Rahul, hello");
  });

  it("shows a literal param exactly as typed — that IS what will be sent", () => {
    expect(fillBody("Hi {{1}}, hello", ["Diwali"], ["Rahul"])).toBe("Hi Diwali, hello");
  });

  it("falls back to the token when Meta has no sample", () => {
    // Better a visible {first_name} than a gap the operator reads as "this
    // sentence has a missing word".
    expect(fillBody("Hi {{1}}", ["{first_name}"], [])).toBe("Hi {first_name}");
  });

  it("leaves {{1}} visible when there is nothing at all", () => {
    // A bare {{1}} is a legible sign that nothing will fill it. A blank is
    // a sentence with a hole the operator may not notice.
    expect(fillBody("Hi {{1}}", [], [])).toBe("Hi {{1}}");
  });

  it("fills several blanks independently, in order", () => {
    expect(fillBody("{{1}} · {{2}} · {{3}}", ["{a}", "lit", "{c}"], ["S1", "S2", "S3"]))
      .toBe("S1 · lit · S3");
  });

  it("repeats a value wherever its number appears", () => {
    expect(fillBody("{{1}} and {{1}}", ["{n}"], ["Rahul"])).toBe("Rahul and Rahul");
  });

  it("treats a whitespace-only param as absent", () => {
    expect(fillBody("Hi {{1}}", ["   "], ["Rahul"])).toBe("Hi Rahul");
  });

  it("does not touch text that only looks like a placeholder", () => {
    expect(fillBody("Use {braces} and {{x}} as-is", ["A"], ["S"])).toBe("Use {braces} and {{x}} as-is");
  });

  it("survives an empty body", () => {
    expect(fillBody("", ["A"], ["S"])).toBe("");
  });
});

describe("isToken", () => {
  it("recognises a per-lead token", () => {
    for (const t of ["{first_name}", "{course}", " {min_ctc} "]) expect(isToken(t)).toBe(true);
  });

  it("rejects literal text, including text containing braces", () => {
    for (const t of ["Rahul", "{a} {b}", "x{a}", "", "{}"]) expect(isToken(t)).toBe(false);
  });
});

describe("previewParts — the whole bubble", () => {
  it("fills the body and lists the buttons", () => {
    const p = previewParts(T3, ["{first_name}"]);
    expect(p.body).toContain("Hi Rahul, greetings from AnalytixLabs.");
    expect(p.buttons).toEqual(["Request a callback", "Chat on WhatsApp"]);
  });

  it("keeps the line breaks, which are half the layout", () => {
    expect(previewParts(T3, ["{first_name}"]).body).toContain("\n\n");
  });

  it("reports no header or footer when the template has none", () => {
    const p = previewParts(T3, []);
    expect(p.headerText).toBeNull();
    expect(p.headerMedia).toBeNull();
    expect(p.footer).toBeNull();
  });

  it("fills a text header from its own samples", () => {
    const t: PreviewTemplate = { name: "x", language: "en_US", components: [
      { type: "HEADER", format: "TEXT", text: "Your {{1}} update", example: { header_text: ["Data Science"] } },
      { type: "BODY", text: "Body" },
    ] };
    expect(previewParts(t, []).headerText).toBe("Your Data Science update");
  });

  it("reports a media header by format, so the bubble can show a placeholder", () => {
    const t: PreviewTemplate = { name: "x", language: "en_US", components: [
      { type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Body" },
    ] };
    const p = previewParts(t, []);
    expect(p.headerMedia).toBe("IMAGE");
    expect(p.headerText).toBeNull();
  });

  it("drops a button with no text rather than drawing a blank row", () => {
    // A blank row looks like a button and cannot be tapped. Meta should
    // never return one, but the bubble must not invent one either.
    const t: PreviewTemplate = { name: "x", language: "en_US", components: [
      { type: "BODY", text: "Body" },
      { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "Yes" }, { type: "QUICK_REPLY", text: "  " }, { type: "QUICK_REPLY" }] },
    ] };
    expect(previewParts(t, []).buttons).toEqual(["Yes"]);
  });

  it("survives a template with no components at all", () => {
    const p = previewParts({ name: "x", language: "en_US" }, []);
    expect(p).toEqual({ headerText: null, headerMedia: null, body: "", footer: null, buttons: [] });
  });

  it("survives null", () => {
    expect(previewParts(null, []).body).toBe("");
    expect(previewParts(undefined, []).buttons).toEqual([]);
  });

  it("shows a footer when there is one", () => {
    const t: PreviewTemplate = { name: "x", language: "en_US", components: [
      { type: "BODY", text: "Body" }, { type: "FOOTER", text: "Reply STOP to opt out" },
    ] };
    expect(previewParts(t, []).footer).toBe("Reply STOP to opt out");
  });
});

describe("componentOf", () => {
  it("finds a component by type", () => {
    expect(componentOf(T3, "BODY")?.text).toContain("greetings");
  });

  it("returns undefined rather than throwing on a missing one", () => {
    expect(componentOf(T3, "FOOTER")).toBeUndefined();
    expect(componentOf(null, "BODY")).toBeUndefined();
  });
});
