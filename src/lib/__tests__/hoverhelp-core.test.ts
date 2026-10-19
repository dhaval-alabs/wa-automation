// What the four-second help bubble is allowed to say, and about what.
//
// The risky half of contextual help is not the timer — it is choosing what
// to describe. A naive "show the element's text" leaks whatever is on
// screen, which here includes phone numbers, message bodies and the value
// somebody is typing into a token field.
import { describe, it, expect } from "vitest";
import { helpFor, HELP_DELAY_MS } from "../tour/helptext";

const el = (attrs: Record<string, string>, text = "") => ({
  getAttribute: (k: string) => attrs[k] ?? null,
  textContent: text,
  tagName: attrs.__tag ?? "BUTTON",
  type: attrs.type,
});

describe("the delay", () => {
  it("is four seconds, as specified", () => {
    expect(HELP_DELAY_MS).toBe(4000);
  });
});

describe("what it explains", () => {
  it("prefers guidance written for that control", () => {
    expect(helpFor(el({ "data-help": "Send one message to many people at once." }, "Broadcast")))
      .toBe("Send one message to many people at once.");
  });

  it("falls back to sensible guidance from a clear label", () => {
    const t = helpFor(el({ "aria-label": "Delete template" }));
    expect(t).toBeTruthy();
    expect(String(t).toLowerCase()).toContain("delete");
  });

  it("says nothing for an unlabelled control", () => {
    expect(helpFor(el({}))).toBe(null);
  });

  it("says nothing about whitespace", () => {
    expect(helpFor(el({ __tag: "DIV" }, "   \n  "))).toBe(null);
  });
});

describe("what it must never say", () => {
  it("never reads back the value of an input", () => {
    expect(helpFor(el({ __tag: "INPUT", value: "919876543210" }))).toBe(null);
  });

  it("never describes a password or a token field", () => {
    const cases: Record<string, string>[] = [
      { __tag: "INPUT", type: "password", "aria-label": "Password" },
      { __tag: "INPUT", "aria-label": "API token" },
      { __tag: "INPUT", "aria-label": "Access key" },
      { __tag: "INPUT", "aria-label": "Webhook secret" },
    ];
    for (const a of cases) {
      expect(helpFor(el(a)), JSON.stringify(a)).toBe(null);
    }
  });

  it("does not repeat a native tooltip", () => {
    // Two bubbles saying the same thing, one of them the browser's.
    expect(helpFor(el({ title: "Delete", "aria-label": "Delete" }))).toBe(null);
  });

  it("does not describe a control that opts out", () => {
    expect(helpFor(el({ "data-help": "", "aria-label": "Close" }))).toBe(null);
  });

  it("never emits raw HTML from a label", () => {
    // The label reaches Driver.js's HTML field downstream.
    const t = helpFor(el({ "aria-label": '<img src=x onerror=alert(1)>' }));
    expect(String(t ?? "")).not.toContain("<img");
  });
});
