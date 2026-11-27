// The simple rule editor's two-way mapping (rulesimple.ts). The guarantee that
// matters most: every live rule opens in the dropdown panel and saves back
// exactly as it was stored.
import { describe, it, expect } from "vitest";
import live from "./fixtures/live-masterclass-rules.json";
import { ruleToForm, formToRule, pickFromValue, valueFromPick, describeRule, formProblem, type StoredRule, type SlotPick } from "../rulesimple";

const base: StoredRule = {
  name: "Test rule", active: true, eventKey: "", conditions: [], templateName: "", languageCode: "en",
  variables: [], headerImageUrl: null, delayValue: 0, delayUnit: "minutes",
  windowStartHour: null, windowEndHour: null, frequencyCapHours: 0, channelId: null,
  anchorField: null, anchorDirection: null, recheckAtSend: false,
  headerImageMode: "fixed", creativeSet: null, creativeRefField: null,
};
const rules = live as unknown as StoredRule[];

describe("existing rules are safe", () => {
  it.each(rules.map(r => [r.name, r] as const))("%s opens and saves back unchanged", (_n, r) => {
    expect(formToRule(ruleToForm(r, r.variables.length))).toEqual(r);
  });
  it("also when the template's blank count is not known yet", () => {
    for (const r of rules) expect(formToRule(ruleToForm(r, null))).toEqual(r);
  });
});

describe("template values", () => {
  it("each value kind maps to a pick and back", () => {
    const cases: [string, SlotPick][] = [
      ["{{contact.name}}", { kind: "name" }], ["{{contact.phone}}", { kind: "phone" }], ["{{contact.email}}", { kind: "email" }],
      ["{{payload.mc_join_url}}", { kind: "event", field: "mc_join_url" }], ["{{contact.attr.city}}", { kind: "contact", key: "city" }],
      ["Hello", { kind: "fixed", text: "Hello" }], ["", { kind: "fixed", text: "" }],
      ["Dear {{contact.name}}", { kind: "custom", raw: "Dear {{contact.name}}" }],
      ["{{ contact.name }}", { kind: "custom", raw: "{{ contact.name }}" }],
    ];
    for (const [raw, pick] of cases) {
      expect(pickFromValue(raw)).toEqual(pick);
      expect(valueFromPick(pick)).toBe(raw);
    }
  });
  it("a template with more blanks than stored values gets empty slots, and saving untouched adds nothing", () => {
    const f = ruleToForm({ ...base, variables: ["{{contact.name}}"] }, 3);
    expect(f.slots).toEqual([{ kind: "name" }, { kind: "fixed", text: "" }, { kind: "fixed", text: "" }]);
    expect(formToRule(f).variables).toEqual(["{{contact.name}}"]);
    expect(formToRule({ ...f, slots: [{ kind: "name" }, { kind: "fixed", text: "" }, { kind: "event", field: "date" }] }).variables)
      .toEqual(["{{contact.name}}", "", "{{payload.date}}"]);
  });
  it("a template with fewer blanks keeps the extra stored values as Custom", () => {
    const f = ruleToForm({ ...base, variables: ["a", "b", "c"] }, 2);
    expect(f.slots).toEqual([{ kind: "fixed", text: "a" }, { kind: "fixed", text: "b" }, { kind: "custom", raw: "c" }]);
    expect(formToRule(f).variables).toEqual(["a", "b", "c"]);
  });
});

describe("timing and repeat", () => {
  it("right away / after the event / before or after a time field", () => {
    expect(ruleToForm({ ...base, delayValue: 0 }, 0).timing).toEqual({ mode: "now" });
    expect(ruleToForm({ ...base, delayValue: 2, delayUnit: "hours" }, 0).timing).toEqual({ mode: "after_event", value: 2, unit: "hours" });
    expect(ruleToForm({ ...base, delayValue: 48, delayUnit: "hours", anchorField: "mc_session_at", anchorDirection: "before" }, 0).timing)
      .toEqual({ mode: "before_field", field: "mc_session_at", value: 48, unit: "hours" });
    expect(ruleToForm({ ...base, delayValue: 1, delayUnit: "days", anchorField: "due", anchorDirection: "after" }, 0).timing)
      .toEqual({ mode: "after_field", field: "due", value: 1, unit: "days" });
  });
  it("choosing a timing writes the matching stored values", () => {
    const f = ruleToForm(base, 0);
    expect(formToRule({ ...f, timing: { mode: "before_field", field: "start_at", value: 1, unit: "hours" } }))
      .toMatchObject({ delayValue: 1, delayUnit: "hours", anchorField: "start_at", anchorDirection: "before" });
    expect(formToRule({ ...f, timing: { mode: "after_event", value: 30, unit: "minutes" } }))
      .toMatchObject({ delayValue: 30, delayUnit: "minutes", anchorField: null, anchorDirection: null });
  });
  it("repeat presets", () => {
    expect([0, 24, 72, 168, 5].map(h => ruleToForm({ ...base, frequencyCapHours: h }, 0).repeat))
      .toEqual([{ preset: "every" }, { preset: "day" }, { preset: "3days" }, { preset: "week" }, { preset: "custom", hours: 5 }]);
    expect(formToRule({ ...ruleToForm(base, 0), repeat: { preset: "week" } }).frequencyCapHours).toBe(168);
  });
});

describe("in plain words", () => {
  it("the confirmation rule", () => {
    const confirmed = rules.find(r => r.name.endsWith("registration confirmed"))!;
    expect(describeRule(ruleToForm(confirmed, 4), { event: k => (k === "mc_verified" ? "Mc verified" : k), field: f => f, channel: "Masterclass" }))
      .toBe('When "Mc verified" happens and mc_join_url is filled in, send mc_registration_confirmed from Masterclass 1 minute later, at most once a day per person.');
  });
  it("a reminder timed before a field, within send hours", () => {
    const f = ruleToForm({ ...base, eventKey: "booked", templateName: "remind", delayValue: 1, delayUnit: "hours", anchorField: "start_at", anchorDirection: "before", windowStartHour: 9, windowEndHour: 21 }, 0);
    expect(describeRule(f, { event: () => "Booked", field: () => "Start at", channel: "Default number" }))
      .toBe('When "Booked" happens, send remind from Default number 1 hour before Start at, only between 9 AM and 9 PM IST, every time it happens.');
  });
});

describe("checks before saving", () => {
  it("asks for the event first, then the template", () => {
    const f = ruleToForm(base, 0);
    expect(formProblem(f, true)).toMatch(/when should it send/i);
    expect(formProblem({ ...f, eventKey: "e" }, true)).toMatch(/template/i);
  });
  it("campaign images on a new rule need the field that names the round", () => {
    const f = ruleToForm({ ...base, eventKey: "e", templateName: "t", headerImageMode: "creative", creativeSet: "x", creativeRefField: null }, 0);
    expect(formProblem(f, true)).toMatch(/which field says which round/i);
    expect(formProblem(f, false)).toBeNull();   // an existing rule keeps working as stored
  });
  it("a timing counted from a field needs the field", () => {
    const f = ruleToForm({ ...base, eventKey: "e", templateName: "t" }, 0);
    expect(formProblem({ ...f, timing: { mode: "before_field", field: "", value: 1, unit: "hours" } }, true)).toMatch(/date or time field/i);
  });
});

describe("review fixes (27 Nov)", () => {
  it("fitting slots to a template with fewer blanks keeps every extra value exactly", async () => {
    const { fitSlots } = await import("../rulesimple");
    const slots = [{ kind: "name" }, { kind: "event", field: "a" }, { kind: "event", field: "b" }, { kind: "fixed", text: "x" }] as SlotPick[];
    expect(fitSlots(slots, 2)).toEqual([{ kind: "name" }, { kind: "event", field: "a" }, { kind: "custom", raw: "{{payload.b}}" }, { kind: "custom", raw: "x" }]);
    expect(fitSlots([{ kind: "name" }] as SlotPick[], 3)).toEqual([{ kind: "name" }, { kind: "fixed", text: "" }, { kind: "fixed", text: "" }]);
    const r = { ...base, variables: ["{{contact.name}}", "{{payload.a}}", "{{payload.b}}"] };
    expect(formToRule({ ...ruleToForm(r, null), slots: fitSlots(ruleToForm(r, null).slots, 2) }).variables).toEqual(r.variables);
  });
  it("every blank of the template must be filled before saving", () => {
    const f = { ...ruleToForm({ ...base, eventKey: "e", templateName: "t" }, 3) };
    expect(formProblem(f, true, 3)).toMatch(/fill in blank 1/i);
    expect(formProblem({ ...f, slots: [{ kind: "name" }, { kind: "fixed", text: "" }, { kind: "name" }] }, true, 3)).toMatch(/fill in blank 2/i);
    expect(formProblem({ ...f, slots: [{ kind: "name" }, { kind: "event", field: "" }, { kind: "name" }] }, true, 3)).toMatch(/fill in blank 2/i);
    expect(formProblem({ ...f, slots: [{ kind: "name" }, { kind: "name" }, { kind: "contact", key: "" }] }, true, 3)).toMatch(/fill in blank 3/i);
    expect(formProblem({ ...f, slots: [{ kind: "name" }, { kind: "name" }, { kind: "name" }] }, true, 3)).toBeNull();
    expect(formProblem({ ...f, slots: [] }, false, null)).toBeNull();   // blanks unknown yet: not judged
  });
  it("an existing rule switched to campaign images must also name the round field", () => {
    const fixed = ruleToForm({ ...base, eventKey: "e", templateName: "t", headerImageMode: "fixed", headerImageUrl: "https://x/y.png" }, 0);
    expect(formProblem({ ...fixed, image: { mode: "creative", set: "promo", field: "" } }, false)).toMatch(/which field says which round/i);
    const already = ruleToForm({ ...base, eventKey: "e", templateName: "t", headerImageMode: "creative", creativeSet: "x", creativeRefField: null }, 0);
    expect(formProblem(already, false)).toBeNull();
  });
  it("a field box shows only when the person chose to type one, or the field is not in the list", async () => {
    const { showFieldInput } = await import("../rulesimple");
    expect(showFieldInput(false, "mc_session_at", ["mc_session_at"])).toBe(false);   // choices arrived after opening
    expect(showFieldInput(false, "not_listed", ["a"])).toBe(true);
    expect(showFieldInput(false, "", ["a"])).toBe(false);                            // a new check: the placeholder, no box
    expect(showFieldInput(true, "", ["a"])).toBe(true);
  });
});
