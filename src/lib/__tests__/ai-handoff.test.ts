// When the AI hands a chat to a person, the CRM hears about it.
//
// Before: the chat was marked Escalated inside Mindbird and the hand-off line
// was logged on the CRM timeline, and that was all. Nobody working from the CRM
// was told a customer was waiting. Now, if the business switches it on, a CRM
// task is created for the right person.
//
// Pinned here:
//   · off by default — nothing new happens until a business chooses it;
//   · one task per hand-off: a chat already Escalated does not get another;
//   · WhatsApp only: the number is verified by Meta, so the CRM record really
//     is this person's (an Instagram visitor's typed number is not proof);
//   · the task goes to the rule's hand-off person, else the lead's owner;
//   · the task text is plain, names the channel, and carries the customer's
//     last message cut to a sensible length.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { handoffTaskText, handoffTarget, parseAiHandoff, AI_HANDOFF_DEFAULT } from "@/lib/aihandoff";

describe("off by default", () => {
  it("a business that never chose it gets no CRM tasks", () => {
    expect(AI_HANDOFF_DEFAULT).toEqual({ enabled: false });
    expect(parseAiHandoff(undefined)).toEqual({ enabled: false });
    expect(parseAiHandoff({ enabled: "yes" })).toEqual({ enabled: false });
    expect(parseAiHandoff({ enabled: true })).toEqual({ enabled: true });
  });
});

describe("who gets the task, and whether there is one", () => {
  const crm = { ok: true, leads: [{ ProspectID: "p1", OwnerIdEmailAddress: "owner@x.com" }] };

  it("a chat already handed over gets no second task", () => {
    expect(handoffTarget({ platform: "whatsapp", status: "escalated" }, { handoffTo: null, crm })).toEqual({ create: false, why: "already handed over" });
  });

  it("only WhatsApp, where the number is verified", () => {
    expect(handoffTarget({ platform: "instagram", status: "active" }, { handoffTo: null, crm })).toEqual({ create: false, why: "not a verified number" });
  });

  it("the rule's hand-off person wins over the lead's owner", () => {
    expect(handoffTarget({ platform: "whatsapp", status: "active" }, { handoffTo: "ops@x.com", crm }))
      .toEqual({ create: true, leadId: "p1", ownerEmail: "ops@x.com" });
  });

  it("no rule person → the lead's owner; no saved record → look it up", () => {
    expect(handoffTarget({ platform: "whatsapp", status: "active" }, { handoffTo: null, crm }))
      .toEqual({ create: true, leadId: "p1", ownerEmail: "owner@x.com" });
    expect(handoffTarget({ platform: "whatsapp", status: "active" }, null))
      .toEqual({ create: true, leadId: null, ownerEmail: null });
  });
});

describe("the task text", () => {
  it("says what happened in plain words and quotes the last message", () => {
    const t = handoffTaskText({ platform: "whatsapp", reason: "asked", question: "Can someone call me about my order?" });
    expect(t.name).toBe("Customer needs a person (WhatsApp)");
    expect(t.notes).toContain("asked to speak to a person");
    expect(t.notes).toContain("\"Can someone call me about my order?\"");
    expect(t.notes).toContain("Reply from Live Chat in Mindbird.");
  });

  it("an AI hand-off says the AI couldn't answer, and a long message is cut", () => {
    const t = handoffTaskText({ platform: "whatsapp", reason: "ai", question: "x".repeat(900) });
    expect(t.notes).toContain("The AI couldn't answer");
    expect(t.notes.length).toBeLessThan(700);
  });
});

describe("wired into every place the AI hands over", () => {
  it("the WhatsApp reply pipeline calls it on each hand-off path", () => {
    const src = readFileSync("src/lib/assistant.ts", "utf8");
    expect((src.match(/onAiHandoff\(/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
});
