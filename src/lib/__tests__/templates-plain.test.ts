// Templates in plain words (4 Dec). Same templates, same actions; the words are
// for someone who has never heard of Meta's template categories or statuses.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { templateCategoryWords, templateStatusWords, languageWords, templateMatches } from "../templatewords";

const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
const slice = (name: string) => page.slice(page.indexOf(`function ${name}(`), page.indexOf("\nfunction ", page.indexOf(`function ${name}(`) + 20));
const tab = slice("TemplatesTab"), viewer = slice("TemplateViewer");

describe("template words", () => {
  it("names a category by what it is for", () => {
    expect(templateCategoryWords("MARKETING")).toBe("Promotional");
    expect(templateCategoryWords("UTILITY")).toBe("Update");
    expect(templateCategoryWords("AUTHENTICATION")).toBe("Login code");
    expect(templateCategoryWords("SOMETHING_NEW")).toBe("Something new");
  });
  it("says where a template is in review", () => {
    expect(templateStatusWords("APPROVED")).toBe("Approved");
    expect(templateStatusWords("PENDING")).toBe("Waiting for review");
    expect(templateStatusWords("REJECTED")).toBe("Rejected");
    expect(templateStatusWords("DISABLED")).toBe("Turned off");
    expect(templateStatusWords("IN_APPEAL")).toBe("Appealed");
    expect(templateStatusWords("PENDING_DELETION")).toBe("Pending deletion");
  });
  it("names a language", () => {
    expect(languageWords("en_US")).toBe("English (US)");
    expect(languageWords("en")).toBe("English");
    expect(languageWords("hi")).toBe("Hindi");
    expect(languageWords("")).toBe("");
  });
  it("finds a template by the name people read, or the exact one", () => {
    const t = { name: "order_update_v2", status: "APPROVED", category: "UTILITY" };
    expect(templateMatches(t, "order update")).toBe(true);
    expect(templateMatches(t, "ORDER_UPDATE")).toBe(true);
    expect(templateMatches(t, "update")).toBe(true);
    expect(templateMatches(t, "approved")).toBe(true);
    expect(templateMatches(t, "promotional")).toBe(false);
    expect(templateMatches(t, "  ")).toBe(true);
  });
});

describe("the Templates list", () => {
  it("has a plain title and intro, without Meta jargon", () => {
    expect(tab).not.toContain(">Template Messages<");
    expect(tab).not.toContain("Only APPROVED templates can be broadcast");
    expect(tab).toContain(">Templates</h2>");
  });
  it("checks for updates instead of syncing status", () => {
    expect(tab).not.toContain("Sync Status");
    expect(tab).toContain("Check for updates");
  });
  it("uses words for tabs, category, status and language", () => {
    expect(tab).not.toContain('"Action Required"');
    expect(tab).toContain('"Needs a fix"');
    expect(tab).toContain("templateCategoryWords(t.category)");
    expect(tab).toContain("templateStatusWords(t.status)");
    expect(tab).toContain("languageWords(t.language)");
    expect(tab).toContain("friendlyTemplateName(t.name)");
    expect(tab).toContain("templateMatches(t, query)");
  });
  it("every icon button says what it does to a screen reader", () => {
    const row = tab.slice(tab.indexOf("visibleTemplates.map("), tab.indexOf("visibleTemplates.length === 0"));
    const buttons = row.match(/<button [^\n]*/g) ?? [];
    expect(buttons.length).toBeGreaterThanOrEqual(5);
    for (const b of buttons) expect(b).toContain("aria-label=");
  });
});

describe("writing a template", () => {
  it("labels name, language and type, and explains the types", () => {
    expect(tab).not.toContain("name (lowercase_underscores)");
    expect(tab).toContain(">Name<");
    expect(tab).toContain(">Language<");
    expect(tab).toContain(">Type<");
    expect(tab).toContain('<option value="MARKETING">Promotional</option>');
    expect(tab).toContain('<option value="UTILITY">Update</option>');
  });
  it("sends for approval to WhatsApp, not to Meta", () => {
    expect(tab).not.toMatch(/Submit to Meta|Submit changes to Meta|Send these changes to Meta/);
    expect(tab).toContain("Send for approval");
    expect(tab).toContain("Send changes for approval");
  });
  it("examples are not from one industry", () => {
    expect(tab + viewer).not.toMatch(/class starts|batch|course|masterclass/i);
  });
});

describe("an opened template", () => {
  it("is named in words, with its state in words", () => {
    expect(viewer).toContain("friendlyTemplateName(t.name)");
    expect(viewer).toContain("templateStatusWords(t.status)");
    expect(viewer).toContain("templateCategoryWords(t.category)");
    expect(viewer).not.toContain("Rejected by Meta");
  });
});

// 10 Dec: MindBird.in's Templates screen said "Could not load templates:
// Missing META_WA_ACCESS_TOKEN / META_WA_WABA_ID" — the portal's own setting
// names, shown to a business. Every "no number" refusal reads as a next step.
describe("no number chosen, in plain words", () => {
  it("the missing-credentials refusals become one sentence with what to do", async () => {
    const { plainError } = await import("../plainerror");
    for (const raw of [
      "Could not load templates: Missing META_WA_ACCESS_TOKEN / META_WA_WABA_ID",
      "Missing META_WA_ACCESS_TOKEN",
      "Missing META_WA_ACCESS_TOKEN / META_WA_PHONE_NUMBER_ID",
    ]) {
      const s = plainError(raw);
      expect(s).not.toMatch(/META_|TOKEN|WABA/);
      expect(s).toMatch(/Pick your number/);
    }
    expect(plainError("Could not load templates: Missing META_WA_ACCESS_TOKEN / META_WA_WABA_ID")).toMatch(/^Could not load templates\./);
  });
  it("the templates route sends the notice through plainError", () => {
    const route = readFileSync(`${process.cwd()}/src/app/api/admin/templates/route.ts`, "utf8");
    expect(route).toMatch(/notice: plainError\(`Could not load templates: \$\{message\}`\)/);
    expect(route).not.toMatch(/error: `Could not load templates:/);
  });
});
