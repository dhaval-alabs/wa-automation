// What the tour actually points at.
//
// Every step names a control that EXISTS in the admin shell and is tagged
// with `data-tour`. A step whose target is missing is skipped rather than
// shown against the page body, because a popup in the corner pointing at
// nothing teaches somebody the product is broken.
//
// Steps are filtered by what the signed-in person can reach: a member with
// no access to Settings is not told about Settings.

export type Role = "admin" | "lead" | "member";

export interface TourStep {
  /** Matches a `data-tour="…"` attribute in the shell. */
  target: string;
  title: string;
  description: string;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  /** Omit to show to everyone. */
  roles?: Role[];
}

export const TOUR_STEPS: TourStep[] = [
  // The menu is a handful of jobs (portal-jobs.ts); each step names one.
  {
    target: "nav-chats",
    title: "Every conversation, one place",
    description: "Reply to WhatsApp, Instagram, Facebook and website chats here. Replies you send from your phone show up too.",
    side: "right", align: "start",
  },
  {
    target: "nav-send",
    title: "Reach many people at once",
    description: "Send one message to many people. You see exactly who will get it before anything goes out.",
    side: "right", align: "start",
  },
  {
    target: "nav-people",
    title: "Everyone you talk to",
    description: "Contacts build themselves from real conversations. Tag them, and those tags become the groups you send to.",
    side: "right", align: "start",
  },
  {
    target: "nav-results",
    title: "See what happened",
    description: "Who got your message, who read it, who replied, and how the team is keeping up.",
    side: "right", align: "start",
  },
  {
    target: "nav-auto",
    title: "Let Mindbird reply for you",
    description: "AI answers, a chatbot with buttons, and follow-up messages that stop as soon as someone replies.",
    side: "right", align: "start",
    roles: ["admin"],
  },
  {
    target: "nav-settings",
    title: "Numbers and connections",
    description: "Connect WhatsApp numbers, link your other tools, and check that everything is working.",
    side: "right", align: "start",
    roles: ["admin"],
  },
  {
    target: "topbar-broadcast",
    title: "Start here when you are ready",
    description: "The quickest route to a send. Nothing leaves until you confirm the audience on the next screen.",
    side: "bottom", align: "end",
  },
  {
    target: "topbar-tour",
    title: "This tour lives here",
    description: "Run it again whenever you like — it changes nothing in your account.",
    side: "bottom", align: "end",
  },
];

/** The steps this person can actually follow. */
export const stepsForRole = (role: Role | null | undefined): TourStep[] =>
  TOUR_STEPS.filter(s => !s.roles || (role ? s.roles.includes(role) : false));
