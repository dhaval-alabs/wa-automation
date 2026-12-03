// The menu by job (4 Dec, approach B).
//
// The portal had 25 screens in the sidebar with names like "Sequences",
// "Growth Tools" and "AI Hub", and people had to guess which one did what they
// wanted. The sidebar now asks "what do you want to do?": a handful of jobs in
// plain words. Every screen stays, inside the job it serves, shown as a row of
// tabs above the page once you are in that job. Nothing the portal does is
// lost; who may open what is still portal-tabs.ts.

import type { Tab } from "./portal-tabs";

export type JobKey = "home" | "chats" | "send" | "people" | "results" | "auto" | "settings";
export interface Screen { tab: Tab; label: string }
export interface Job { key: JobKey; label: string; help: string; screens: Screen[] }

export const JOBS: Job[] = [
  { key: "home", label: "Home", help: "Where to start, and what needs you today.",
    screens: [{ tab: "home", label: "Home" }] },
  { key: "chats", label: "Chats", help: "Reply to customers on WhatsApp, your website, Instagram and Facebook, and give people ways to start a chat.",
    screens: [
      { tab: "livechat", label: "Inbox" },
      { tab: "webchat", label: "Website chat" },
      { tab: "instagram", label: "Instagram" },
      { tab: "facebook", label: "Facebook" },
      { tab: "growth", label: "Chat links & QR codes" },
      { tab: "handlehub", label: "Tracked links" },
    ] },
  { key: "send", label: "Send a message", help: "Send one message to many people, and manage the message templates WhatsApp approves.",
    screens: [
      { tab: "broadcast", label: "New broadcast" },
      { tab: "templates", label: "Message templates" },
    ] },
  { key: "people", label: "People", help: "Everyone you talk to: contacts, where each lead stands, and who asked not to be messaged.",
    screens: [
      { tab: "contacts", label: "Contacts" },
      { tab: "pipeline", label: "Sales pipeline" },
      { tab: "optouts", label: "Unsubscribed" },
    ] },
  { key: "results", label: "Results", help: "What happened after you sent something, how the team is doing, and how ads perform.",
    screens: [
      { tab: "campaigns", label: "Broadcast results" },
      { tab: "analytics", label: "Overview" },
      { tab: "team", label: "Team progress" },
      { tab: "ads", label: "Ads" },
    ] },
  { key: "auto", label: "Automatic replies", help: "Let Mindbird answer and follow up for you: AI answers, a chatbot, follow-up messages and forms.",
    screens: [
      { tab: "assistant", label: "AI answers" },
      { tab: "flows", label: "Chatbot" },
      { tab: "sequences", label: "Follow-up messages" },
      { tab: "forms", label: "WhatsApp forms" },
      { tab: "catalog", label: "Product catalog" },
      { tab: "aihub", label: "AI tools" },
    ] },
  { key: "settings", label: "Settings", help: "Your numbers, connections to other tools, and how you sign in.",
    screens: [
      { tab: "settings", label: "General" },
      { tab: "integrations", label: "Connections" },
      { tab: "security", label: "Sign-in security" },
    ] },
];

const BY_TAB = new Map<Tab, Job>(JOBS.flatMap(j => j.screens.map(s => [s.tab, j] as const)));

/** The job a screen belongs to. */
export function jobOf(tab: Tab): Job {
  return BY_TAB.get(tab) ?? JOBS[0];
}

/** The jobs this person can work in, each holding only the screens they can open. */
export function jobsFor(canOpen: (t: Tab) => boolean): Job[] {
  return JOBS.map(j => ({ ...j, screens: j.screens.filter(s => canOpen(s.tab)) })).filter(j => j.screens.length > 0);
}

/** Where opening a job lands: the screen last used in it, else its first screen this person can open. */
export function screenFor(job: JobKey, canOpen: (t: Tab) => boolean, last: Partial<Record<JobKey, Tab>>): Tab {
  const j = JOBS.find(x => x.key === job) ?? JOBS[0];
  const remembered = last[job];
  if (remembered && canOpen(remembered) && j.screens.some(s => s.tab === remembered)) return remembered;
  return j.screens.find(s => canOpen(s.tab))?.tab ?? "home";
}
