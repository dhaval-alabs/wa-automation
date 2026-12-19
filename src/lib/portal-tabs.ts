// Which screens a person's portal shows.
//
// Members work conversations; they do not configure the platform, so the
// Features group (knowledge base, flows, sequences, templates…) and General
// (opt-outs, settings) are admin-only for every team. Admins see everything.
//
// A team LEAD sits between the two: their team's inbox plus the Team progress
// screen over their team's numbers, and nothing that configures the platform.
// Seniority is not the axis here — scope is.
//
// Lives here rather than in the admin page so the rule is testable on its own —
// it is a policy, not markup.
//
// NOTE: this governs the PORTAL, not the API. Most /api/admin/* routes are
// gated to "signed in" by the middleware and never check role, so hiding a tab
// is presentation plus a render guard, not access control. The chat data itself
// IS enforced server-side — see teams.ts.

import type { Team } from "./teams";

export type Tab =
  | "home" | "livechat" | "broadcast" | "ads" | "instagram" | "facebook" | "webchat"
  | "assistant" | "flows" | "sequences" | "catalog" | "growth" | "handlehub" | "aihub"
  | "templates" | "forms" | "analytics" | "contacts" | "pipeline" | "campaigns"
  | "team" | "optouts" | "settings" | "security" | "integrations";

// Handling a lead end to end — every member gets these.
// "security" is  everyone's own account — their passkeys, their second factor,
// their recovery number. It is NOT an admin screen: Settings is admin-only, and
// putting sign-in security there meant a member could never add the recovery
// number that a password reset depends on, so the reset silently did nothing
// for exactly the people least able to fix it themselves.
export const BASE_MEMBER_TABS: Tab[] = [
  "home", "livechat", "broadcast", "contacts", "pipeline", "campaigns", "analytics", "security",
];

// Two teams own channel screens, for different reasons.
//
// Marketing works the top of the funnel — cold DM, PPC and organic — which is
// where Instagram and Facebook traffic actually lands, so those two inboxes are
// theirs. Sales keeps the whole Main Menu group: they run the ads and answer
// every social inbox as leads convert, and the social screens are shared rather
// than handed over, because a lead can still be mid-conversation on Instagram
// when sales picks it up.
//
// Ops services already-converted customers and needs none of the social
// screens. It does get Templates (asked for 19 Dec 2026): ops sends updates to
// enrolled customers from approved templates, and needs to see what each one
// says before using it. READ-ONLY for anyone but an admin — the screen hides
// create, edit, copy and delete, and the API refuses them (requireRoleAdmin),
// because a template, once approved, can be sent unattended to a whole list.
//
// api and unassigned members sit on the base set — that is the absence of a
// stated requirement, not a considered decision about what they need.
export const TEAM_TABS: Record<Team, readonly Tab[]> = {
  marketing: [...BASE_MEMBER_TABS, "instagram", "facebook"],
  sales: [...BASE_MEMBER_TABS, "ads", "instagram", "facebook", "webchat"],
  ops: [...BASE_MEMBER_TABS, "templates"],
  api: BASE_MEMBER_TABS,
};

// A team lead works their team's inbox like anyone on it, and additionally
// watches the team: one extra screen, not a different portal. Everything a lead
// does NOT get — settings, numbers, tokens, team management — is admin-only and
// enforced server-side by requireRoleAdmin, not by this list.
export function tabsForLead(team: Team | null | undefined): ReadonlySet<Tab> {
  return new Set<Tab>([...tabsForMember(team), "team"]);
}

// A member with no team gets the smallest set — the same "restricted until
// proven otherwise" rule the admin shell uses while the role is still loading.
export function tabsForMember(team: Team | null | undefined): ReadonlySet<Tab> {
  return new Set<Tab>((team && TEAM_TABS[team]) || BASE_MEMBER_TABS);
}

// The single question the shell asks: may this person open this screen?
export function canOpenTab(
  user: { role?: string; team?: Team | null } | null | undefined,
  tab: Tab,
): boolean {
  if (user?.role === "admin") return true;
  if (user?.role === "lead") return tabsForLead(user?.team).has(tab);
  return tabsForMember(user?.team).has(tab);
}

// What the nav should show this person. Kept next to canOpenTab so the two can
// never disagree — a visible tab that refuses to open, or an openable screen
// with no way in, are both bugs the shell used to be able to produce.
export function tabsFor(user: { role?: string; team?: Team | null } | null | undefined): ReadonlySet<Tab> | null {
  if (user?.role === "admin") return null;          // null = no restriction
  return user?.role === "lead" ? tabsForLead(user?.team) : tabsForMember(user?.team);
}
