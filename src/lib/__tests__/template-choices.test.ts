// The template dropdown: only the selected number's APPROVED templates, and a
// template already saved on a rule/flow that this number does not have is kept
// visible (marked) rather than silently dropped from the screen.
import { describe, it, expect } from "vitest";
import { templateChoices } from "../template-choices";

const T = (name: string, language = "en_US", status = "APPROVED", category = "MARKETING") => ({ name, language, status, category });

describe("templateChoices", () => {
  it("lists approved templates only, sorted by name", () => {
    const out = templateChoices([T("welcome"), T("draft", "en_US", "PENDING"), T("alpha"), T("old", "en_US", "REJECTED")], null);
    expect(out.map(o => o.key)).toEqual(["alpha|en_US", "welcome|en_US"]);
    expect(out.every(o => !o.missing)).toBe(true);
  });

  it("keeps one option per name + language", () => {
    const out = templateChoices([T("welcome", "en_US"), T("welcome", "hi"), T("welcome", "en_US")], null);
    expect(out.map(o => o.key)).toEqual(["welcome|en_US", "welcome|hi"]);
  });

  it("keeps a saved template this number does not have, marked missing, first", () => {
    const out = templateChoices([T("welcome")], { name: "masterclass_reminder", language: "en" });
    expect(out[0]).toMatchObject({ key: "masterclass_reminder|en", missing: true });
    expect(out).toHaveLength(2);
  });

  it("matches a saved template with no language to the number's template of that name", () => {
    const out = templateChoices([T("welcome", "en_US")], { name: "welcome", language: "" });
    expect(out).toHaveLength(1);
    expect(out[0].missing).toBe(false);
  });
});
