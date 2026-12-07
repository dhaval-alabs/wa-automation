// A reply to a campaign on a shared number reached nobody (7 Dec 2026).
//
// Campaigns go out from shared numbers (Organic, PPC SM, Masterclass). A lead
// replying there — "Connect with Counselor" — was logged to LeadSquared's
// WhatsApp chat log and flagged inside the portal, and that was all. Nobody
// works those inboxes: counsellors live in LeadSquared and on their own
// WhatsApp lines. So the reply sat unanswered.
//
// Now any reply within 7 days of a send from us, or any explicit ask for a
// person, raises ONE LeadSquared task per lead per day, owned by the lead's
// LeadSquared owner (their counsellor), and the chat is flagged for a person.
//
// The task call itself never worked: it sent {Task:{...}} with no TaskType, no
// RelatedEntity and no owner, and an ISO due date LeadSquared does not read.
// Leads who tapped "call me" on 7 Dec had no task at all.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { lsqDateTime, taskBody, taskAccepted } from "../lsqtask";
import { shouldAlertCounsellor, counsellorAlertKey, replyTask, REPLY_WINDOW_DAYS } from "../counsellorreply";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

describe("the LeadSquared task request", () => {
  it("dates go in UTC as YYYY-MM-DD HH:MM:SS, whatever they arrive as", () => {
    expect(lsqDateTime("2026-12-07T10:35:12.345Z")).toBe("2026-12-07 10:35:12");
    expect(lsqDateTime(new Date("2026-12-07T16:05:00+05:30"))).toBe("2026-12-07 10:35:00");
    expect(lsqDateTime("2026-12-07 10:35:00")).toBe("2026-12-07 10:35:00");
    expect(lsqDateTime("not a date")).toBeNull();
  });

  it("is the documented flat body: linked to the lead, a real task type, assigned to the owner, owner notified", () => {
    const body = taskBody("lead-1", { name: "Call back", notes: "They asked", dueDate: "2026-12-07T10:35:00.000Z", ownerEmail: "Counsellor@Example.com" });
    expect(body).toEqual({
      Name: "Call back", Description: "They asked",
      RelatedEntity: "1", RelatedEntityId: "lead-1",
      DueDate: "2026-12-07 10:35:00",
      NotifyBy: "1100",
      TaskType: { Name: "Follow-Up" },
      OwnerEmailAddress: "counsellor@example.com",
    });
    expect(body).not.toHaveProperty("Task");
  });

  it("no owner known: the owner field is left out rather than sent blank", () => {
    expect(taskBody("lead-1", { name: "x", dueDate: "2026-12-07T10:35:00Z" })).not.toHaveProperty("OwnerEmailAddress");
    expect(taskBody("lead-1", { name: "x", dueDate: "2026-12-07T10:35:00Z", ownerEmail: "  " })).not.toHaveProperty("OwnerEmailAddress");
  });

  it("a bad due date falls back to the given now, never to garbage", () => {
    expect(taskBody("lead-1", { name: "x", dueDate: "soon" }, new Date("2026-12-07T10:00:00Z")).DueDate).toBe("2026-12-07 10:00:00");
  });

  it("counts as created only when LeadSquared says Success", () => {
    expect(taskAccepted(200, { Status: "Success", Message: { Id: "t-1" } })).toBe(true);
    expect(taskAccepted(200, { Status: "Error", ExceptionMessage: "Invalid TaskType" })).toBe(false);
    expect(taskAccepted(200, null)).toBe(false);
    expect(taskAccepted(500, { Status: "Success" })).toBe(false);
  });
});

describe("which replies reach a counsellor", () => {
  const now = new Date("2026-12-07T12:00:00Z");
  const sent = (daysAgo: number) => ({ sentAt: new Date(now.getTime() - daysAgo * 86_400_000).toISOString(), campaign: "christmas_offer" });
  const base = { channelMode: "full", text: "What is the fee?", lastSend: sent(1), now, rnrTaskCreated: false, optedIn: false };

  it("a reply on a shared number within 7 days of a send: yes, naming the campaign", () => {
    expect(REPLY_WINDOW_DAYS).toBe(7);
    expect(shouldAlertCounsellor(base)).toEqual({ alert: true, campaign: "christmas_offer" });
    expect(shouldAlertCounsellor({ ...base, channelMode: "broadcast" }).alert).toBe(true);
    expect(shouldAlertCounsellor({ ...base, channelMode: null }).alert).toBe(true);   // the company's env number
  });

  it("an ask for a person counts even with no campaign behind it", () => {
    expect(shouldAlertCounsellor({ ...base, text: "Connect with Counselor", lastSend: null })).toEqual({ alert: true, campaign: null });
    expect(shouldAlertCounsellor({ ...base, text: "please call me back", lastSend: sent(30) }).alert).toBe(true);
  });

  it("an ordinary message long after any send is an ordinary chat", () => {
    expect(shouldAlertCounsellor({ ...base, lastSend: sent(8) }).alert).toBe(false);
    expect(shouldAlertCounsellor({ ...base, lastSend: null }).alert).toBe(false);
  });

  it("never on a counsellor's own line: they are already looking at it", () => {
    expect(shouldAlertCounsellor({ ...base, channelMode: "manual", text: "Connect with Counselor" }).alert).toBe(false);
  });

  it("never twice for one message, never for an Opt-In tap, never for nothing", () => {
    expect(shouldAlertCounsellor({ ...base, rnrTaskCreated: true }).alert).toBe(false);
    expect(shouldAlertCounsellor({ ...base, optedIn: true }).alert).toBe(false);
    expect(shouldAlertCounsellor({ ...base, text: "  " }).alert).toBe(false);
  });

  it("a send dated after the message does not count", () => {
    expect(shouldAlertCounsellor({ ...base, lastSend: { sentAt: "2026-12-07T13:00:00Z", campaign: "x" } }).alert).toBe(false);
  });

  it("one task per lead per business day (IST), whatever the number format", () => {
    expect(counsellorAlertKey("919800000001", new Date("2026-12-07T19:00:00Z"))).toBe("counsellor-alert:9800000001:2026-12-08");
    expect(counsellorAlertKey("+91 98000 00001", new Date("2026-12-07T10:00:00Z"))).toBe("counsellor-alert:9800000001:2026-12-07");
  });

  it("the task says what they wrote, to which campaign, on which number", () => {
    const t = replyTask({ text: "Connect with Counselor", campaign: "christmas_offer", numberName: "Organic", name: "Asha" }, now);
    expect(t.name).toBe("WhatsApp reply to christmas_offer: Asha");
    expect(t.notes).toContain("Connect with Counselor");
    expect(t.notes).toContain("Organic");
    expect(t.notes).toContain("christmas_offer");
    expect(t.dueDate).toBe("2026-12-07T12:30:00.000Z");
    expect(replyTask({ text: "x".repeat(2000), campaign: null, numberName: null, name: null }, now).notes.length).toBeLessThanOrEqual(1000);
    expect(replyTask({ text: "hi", campaign: null, numberName: null, name: null }, now).name).toBe("WhatsApp reply: lead asked for a person");
  });
});

describe("wiring", () => {
  const lsq = read("src/lib/leadsquared.ts");
  const hook = read("src/app/api/webhooks/whatsapp/route.ts");
  it("createLeadTask sends taskBody and trusts only a Success answer", () => {
    expect(lsq).toContain("body: JSON.stringify(taskBody(leadId, { ...p, ownerEmail }))");
    expect(lsq).toContain("taskAccepted(res.status, json)");
    expect(lsq).not.toContain("JSON.stringify({ Task: {");
  });
  it("with no owner given, the task goes to the lead's owner, looked up by id", () => {
    expect(lsq).toContain("Leads.GetById");
  });
  it("the WhatsApp webhook raises the alert after the RNR hand-off, and never duplicates its task", () => {
    expect(hook).toContain("alertCounsellorOnReply({");
    expect(hook).toContain("rnrTaskCreated: handoff.taskCreated");
  });
  it("the ask-for-a-person rule is the bot's own, not a copy", () => {
    expect(read("src/lib/assistant.ts")).toContain('import { HUMAN_REQUEST_RE } from "./humanrequest"');
    expect(read("src/lib/assistant.ts")).not.toContain("const HUMAN_REQUEST_RE =");
    expect(read("src/lib/counsellorreply.ts")).toContain('import { HUMAN_REQUEST_RE } from "./humanrequest"');
  });
});
