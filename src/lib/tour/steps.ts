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
  {
    target: "nav-livechat",
    title: "Every conversation, one inbox",
    description: "WhatsApp, Instagram, Messenger and your website chat all land here. Replies you send from your phone show up too.",
    side: "right", align: "start",
  },
  {
    target: "nav-contacts",
    title: "Everyone who has messaged you",
    description: "Contacts build themselves from real conversations. Tag them, and those tags become broadcast audiences.",
    side: "right", align: "start",
  },
  {
    target: "nav-broadcast",
    title: "Reach many people at once",
    description: "Pick an approved template, choose who gets it, and send. You see the audience count before anything goes out.",
    side: "right", align: "start",
  },
  {
    target: "nav-sequences",
    title: "Follow-ups that run themselves",
    description: "A sequence sends a series of messages over days. Anyone who replies is taken out automatically.",
    side: "right", align: "start",
  },
  {
    target: "nav-flows",
    title: "Answer without typing",
    description: "Build a chat with buttons that handles the common questions, then hands anything unusual to a person.",
    side: "right", align: "start",
  },
  {
    target: "nav-templates",
    title: "What WhatsApp lets you send",
    description: "Outside a 24-hour conversation only approved templates may go out. Submit them here and watch for approval.",
    side: "right", align: "start",
    roles: ["admin", "lead"],
  },
  {
    target: "nav-settings",
    title: "Numbers, health and keys",
    description: "Connect WhatsApp numbers, check what is working, and create API keys for your own systems.",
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
