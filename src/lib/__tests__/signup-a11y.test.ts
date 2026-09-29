// The sign-up form is the only form a stranger fills in, and it was the least
// accessible thing on the site.
//
// Three defects, each failing a different person:
//
//   • no <form> element — both buttons were onClick handlers on a <div>, so
//     pressing Enter in a field did nothing. Keyboard-only users had to Tab to
//     the button; anyone who expected Enter to work concluded the form was
//     broken.
//   • no aria-invalid / aria-describedby / role="alert" — a rejected field
//     read to a screen reader exactly like an accepted one, and the error text
//     beside it was never announced.
//   • no consent notice — personal data (name, work email, WhatsApp number)
//     was collected with no link to the terms or privacy policy and no notice
//     at the point of collection, which is what India's DPDP Act asks for.
//
// Source-level, and the trade-off is stated plainly: this catches the wiring
// being removed, not every rendering nuance. There is no jsdom in this suite,
// so a full render test would be a bigger change than the fix.
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const RAW = readFileSync(join(process.cwd(), "src/app/signup/_form.tsx"), "utf-8");
// Comments are stripped before the contrast checks: the comment explaining
// WHY ink-400 was removed obviously mentions ink-400, and a test that cannot
// tell an explanation from a usage is a test that forbids documenting the fix.
const FORM = RAW;
const CODE = RAW.split("\n").filter(l => !l.trim().startsWith("//")).join("\n");

describe("keyboard: the form can be submitted without a mouse", () => {
  it("uses real <form> elements, one per step", () => {
    expect((FORM.match(/<form\b/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it("submits through onSubmit rather than a click handler on the button", () => {
    expect(FORM).toMatch(/onSubmit=\{/);
  });

  it("the primary buttons are type=submit", () => {
    expect((FORM.match(/type="submit"/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it("the secondary buttons are type=button, so they cannot submit by accident", () => {
    // 'Change my details' and 'Send a new code' sit INSIDE the form. Without
    // an explicit type they default to submit and would fire the wrong action.
    expect((FORM.match(/type="button"/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it("calls preventDefault so the page does not reload and lose the state", () => {
    expect(FORM).toMatch(/preventDefault\(\)/);
  });

  it("does not submit while a request is already in flight", () => {
    expect(FORM).toMatch(/if \(!busy\)/);
  });
});

describe("screen readers: a rejected field says so", () => {
  it("marks invalid fields with aria-invalid", () => {
    expect(FORM).toMatch(/aria-invalid=/);
  });

  it("associates the error text with its input via aria-describedby", () => {
    expect(FORM).toMatch(/aria-describedby=/);
  });

  it("announces errors with role=alert", () => {
    // CODE, not FORM: the comment above Field() explains why role="alert" is
    // needed and therefore contains the string. Counting it let the real
    // attribute be deleted while the count still looked right — which is
    // exactly what a mutation run caught.
    expect((CODE.match(/role="alert"/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it("the FIELD error specifically is announced, not just the form-level one", () => {
    // Two different errors reach two different places. A per-field validation
    // failure is the common case and was the one that went unannounced.
    expect(CODE).toMatch(/<span id=\{errId\} role="alert"/);
  });

  it("the FORM-level error is announced too", () => {
    expect(CODE).toMatch(/<p role="alert"/);
  });

  it("every input has an id its label points at with htmlFor", () => {
    expect(FORM).toMatch(/htmlFor=\{id\}/);
    expect(FORM).toMatch(/id=\{id\}/);
  });

  it("hides decorative icons from the accessibility tree", () => {
    expect((FORM.match(/aria-hidden="true"/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
});

describe("contrast: hint text is readable", () => {
  it("no longer uses ink-400 for text", () => {
    // #a3a3a3 on white is 2.5:1. WCAG AA wants 4.5:1 for body text, and the
    // hints were the instructions for avoiding the errors.
    expect(CODE).not.toMatch(/text-ink-400/);
  });

  it("placeholders are not the lightest token either", () => {
    expect(CODE).not.toMatch(/placeholder:text-ink-400/);
  });
});

describe("button labels say what will happen", () => {
  it("the first button names the action and the channel", () => {
    expect(FORM).toContain("Send the code to my WhatsApp");
  });

  it("buttons report their busy state instead of only spinning", () => {
    expect(FORM).toMatch(/Sending the code…/);
    expect(FORM).toMatch(/Creating your workspace…/);
  });
});

describe("consent: notice is given before the data is taken", () => {
  it("links the terms and the privacy policy from the form itself", () => {
    expect(FORM).toContain("/legal/terms");
    expect(FORM).toContain("/legal/privacy");
  });

  it("offers the deletion route at the point of collection", () => {
    expect(FORM).toContain("/legal/data-deletion");
  });

  it("states what each piece of data is used for", () => {
    expect(FORM).toMatch(/verification code/i);
    expect(FORM).toMatch(/secure your account/i);
  });

  it("says consent can be withdrawn", () => {
    expect(FORM).toMatch(/withdraw consent/i);
  });

  it("uses no pre-ticked checkbox", () => {
    // A pre-ticked box is not consent under the DPDP Act. Proceeding is the
    // affirmative act here, and the notice sits directly above the button.
    expect(FORM).not.toMatch(/defaultChecked|checked=\{true\}/);
  });
});
