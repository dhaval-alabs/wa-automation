// The simple rule editor rendered for real, once per live rule: it must draw
// without throwing and show the rule's choices and its plain-words summary.
import { describe, it, expect, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import live from "./fixtures/live-masterclass-rules.json";
import type { StoredRule } from "../rulesimple";

vi.mock("@/components/template-select", () => ({ TemplateSelect: () => createElement("select", { "data-template": "" }) }));
const { RuleEditor } = await import("../../components/rule-editor");

const choices = {
  events: [
    { key: "mc_verified", label: "Mc verified", source: "seen" as const, fields: [
      { name: "mc_join_url", kind: "link" as const, label: "Mc join url" },
      { name: "mc_session_at", kind: "datetime" as const, label: "Mc session at" },
      { name: "mc_session_title", kind: "text" as const, label: "Mc session title" },
      { name: "mc_session_id", kind: "text" as const, label: "Mc session id" }] },
  ],
  contactAttributes: ["mc_verified"],
};
const render = (rule: StoredRule) => renderToStaticMarkup(createElement(RuleEditor, {
  rule, isNew: false, choices,
  channelSelect: () => createElement("select"), imageUpload: () => createElement("button"),
  channelName: () => "Masterclass", onSave: async () => null, onCancel: () => {},
}));

describe("the simple rule editor draws every live rule", () => {
  it.each((live as unknown as StoredRule[]).map(r => [r.name, r] as const))("%s", (_n, r) => {
    const html = render(r);
    expect(html).toContain("In plain words:");
    expect(html).toContain(r.templateName);
    expect(html).not.toContain("undefined");
  });
  it("the confirmation rule reads as intended", () => {
    const r = (live as unknown as StoredRule[]).find(x => x.name.endsWith("registration confirmed"))!;
    const text = render(r).replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/\s+/g, " ");
    expect(text).toContain('When "Mc verified" happens and Mc join url is filled in, send mc_registration_confirmed from Masterclass 1 minute later, at most once a day per person.');
  });
  it("a just-added check shows the placeholder, not a field-name box", () => {
    const r = (live as unknown as StoredRule[])[0];
    const html = render({ ...r, conditions: [...r.conditions, { source: "payload", key: "", op: "exists", value: "" }] });
    expect(html).not.toContain('placeholder="field_name"');
  });
  it("a new rule draws with nothing chosen", () => {
    const html = render({ name: "", active: true, eventKey: "", conditions: [], templateName: "", languageCode: "en", variables: [],
      headerImageUrl: null, delayValue: 0, delayUnit: "minutes", windowStartHour: null, windowEndHour: null, frequencyCapHours: 0, channelId: null });
    expect(html).toContain("Choose what happens");
  });
});
