// What Home says (4 Dec). Home answers three questions for anyone, with no
// training: what needs me now, what can I do here, and (for a business still
// setting up) what is left to do. Pure, so the wording is testable.

import type { Tab } from "./portal-tabs";

export interface HomeItem {
  key: string;
  tone: "warn" | "bad";
  text: string;
  action: string;
  tab: Tab;
  intent?: { filter: "needs_reply" | "escalated" };
}

export interface NeedsInput {
  /** Chats waiting for a person, as the bell counts them. */
  waiting: number;
  isAdmin: boolean;
  rejectedTemplates?: number;
  crm?: { configured: boolean; state: string; detail: string } | null;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** The things that need a person today, most urgent first. Empty when all is well. */
export function needsYou(i: NeedsInput): HomeItem[] {
  const out: HomeItem[] = [];
  if (i.waiting > 0) {
    out.push({ key: "waiting", tone: "warn", text: `${i.waiting} ${plural(i.waiting, "chat is", "chats are")} waiting for a person to reply.`, action: "Reply now", tab: "livechat", intent: { filter: "needs_reply" } });
  }
  if (!i.isAdmin) return out;
  if (i.crm?.configured && i.crm.state === "failing") {
    out.push({ key: "crm", tone: "bad", text: i.crm.detail, action: "Check", tab: "integrations" });
  }
  if ((i.rejectedTemplates ?? 0) > 0) {
    const n = i.rejectedTemplates!;
    out.push({ key: "templates", tone: "bad", text: `${n} message ${plural(n, "template was", "templates were")} rejected by Meta.`, action: "See why", tab: "templates" });
  }
  return out;
}

export interface SetupInput { hasNumber: boolean; approvedTemplates: number; contacts: number; broadcasts: number; knowledgeDocs: number }
export interface SetupStep { label: string; help: string; tab: Tab; done: boolean }

/** The steps to get a new business going, in the order they depend on each other. */
export function setupSteps(i: SetupInput): SetupStep[] {
  return [
    { label: "Connect your WhatsApp number", help: "So Mindbird can send and receive messages for you.", tab: "settings", done: i.hasNumber },
    { label: "Get a message template approved", help: "WhatsApp only lets you message people first with a template Meta has approved.", tab: "templates", done: i.approvedTemplates > 0 },
    { label: "Add your contacts", help: "Upload a spreadsheet, or let contacts build up as people message you.", tab: "contacts", done: i.contacts > 0 },
    { label: "Send your first broadcast", help: "One message to many people. You see who gets it before it goes.", tab: "broadcast", done: i.broadcasts > 0 },
    { label: "Teach the AI about your business", help: "Add your brochures or website so the AI can answer questions for you.", tab: "assistant", done: i.knowledgeDocs > 0 },
  ];
}

/** "Good morning, Asha". `hour` is the viewer's own local hour. With no name
 *  saved (an owner account often has none), the email's first word stands in:
 *  "asha.rao@…" greets "Asha". Digits and punctuation are never a name. */
export function greeting(hour: number, name: string, email = ""): string {
  const part = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  let first = (name ?? "").trim().split(/\s+/)[0] ?? "";
  if (first.includes("@")) first = "";
  if (!first) {
    const word = (email ?? "").split("@")[0].split(/[^A-Za-z]+/).find(w => w.length > 1) ?? "";
    first = word ? word[0].toUpperCase() + word.slice(1).toLowerCase() : "";
  }
  return first ? `${part}, ${first}` : part;
}
