// Team scoping — which NUMBERS a person is allowed to work.
//
// The lead lifecycle runs across separate numbers, and each number belongs to
// exactly one team (0073). A member is pinned to one team and the inbox refuses
// anything outside it; admins see everything.
//
// This file is the ONLY place a team is named or a scope is decided. Routes ask
// visibleChannelIds() and pass the answer down — they never re-derive it, so
// there is one rule to audit rather than one per endpoint.

import { db } from "./supabase";
import type { SessionUser } from "./auth";

export const TEAMS = ["marketing", "sales", "ops", "api"] as const;
export type Team = (typeof TEAMS)[number];

// Phase wording the business actually uses, so the portal reads like the org.
export const TEAM_LABELS: Record<Team, string> = {
  marketing: "Marketing — cold / PPC / organic",
  sales: "Sales — conversion",
  ops: "Operations — post-conversion",
  api: "API only — no human inbox",
};

// Short form for chips and pickers where the long label won't fit.
export const TEAM_SHORT: Record<Team, string> = {
  marketing: "Marketing",
  sales: "Sales",
  ops: "Ops",
  api: "API",
};

export function isTeam(v: unknown): v is Team {
  return typeof v === "string" && (TEAMS as readonly string[]).includes(v);
}

// Normalise anything arriving from a form/JSON body into a Team or null.
// An unrecognised string becomes null rather than throwing: a stale client
// sending a removed team name should leave the number unassigned (visible to
// everyone) instead of failing the whole save.
export function asTeam(v: unknown): Team | null {
  return isTeam(v) ? v : null;
}

// The channel ids this user may see, or null for "no restriction".
//
// null (not an empty array) is the unrestricted signal, because an empty array
// is a real and different answer: a member on a team that owns no numbers yet
// must see NOTHING, and `.in("channel_id", [])` correctly returns nothing.
// Collapsing the two would hand that member the entire inbox.
export async function visibleChannelIds(user: SessionUser | null): Promise<string[] | null> {
  if (!user) return [];                    // unauthenticated → nothing
  if (user.role === "admin") return null;  // owner + admins see every number
  const team = user.team ?? null;
  if (!team) return null;                  // unassigned member → legacy full access
  const { data } = await db().from("wa_channels").select("id").eq("team", team);
  return (data ?? []).map(r => (r as { id: string }).id);
}

// Narrow a requested channel filter to what the user is allowed to see.
//
// Returns the ids to query, or "denied" when the user asked for a number
// outside their team — the caller turns that into a 403 rather than silently
// showing them their own team's chats, which would look like data loss.
export function resolveChannelScope(
  allowed: string[] | null,
  requested: string | null,
): { ids: string[] | null; denied: boolean } {
  if (!requested) return { ids: allowed, denied: false };
  if (allowed === null) return { ids: [requested], denied: false };
  return allowed.includes(requested)
    ? { ids: [requested], denied: false }
    : { ids: [], denied: true };
}

// Whether a single conversation is inside the user's scope. Conversations with
// a null channel_id are env-era rows that belong to no number; a team-scoped
// member must not see them, but an unrestricted user still can.
export function canSeeConversation(allowed: string[] | null, channelId: string | null): boolean {
  if (allowed === null) return true;
  return !!channelId && allowed.includes(channelId);
}

// The funnel, in order. Marketing works the cold lead, sales converts it, ops
// takes it after conversion. `api` is not a phase — it is machine traffic with
// no human inbox, so it never appears as a hand-off destination.
export const TEAM_FLOW: readonly Team[] = ["marketing", "sales", "ops"] as const;

// The team a lead moves to next. null when the current team is unknown, `api`,
// or already at the end of the funnel — the caller then offers a free choice
// instead of a one-click push.
export function nextTeam(team: Team | null | undefined): Team | null {
  if (!team) return null;
  const i = TEAM_FLOW.indexOf(team);
  return i >= 0 && i < TEAM_FLOW.length - 1 ? TEAM_FLOW[i + 1] : null;
}
