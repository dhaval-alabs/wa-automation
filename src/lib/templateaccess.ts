// Who may create, edit, copy or delete templates, enforced where requests land
// (the rule itself: teams.ts canManageTemplates / canManageTemplatesOn).
//
// Two steps, because the number is only known once the request body is read:
//   1. templateManager()      — before the body: an admin, or a member/lead of a
//                               template team. Anyone else is refused outright.
//   2. templateNumberRefusal() — after it: admins may use any number; a team
//                               member their own team's numbers and the shared
//                               ones (api / no team), never another team's. The
//                               number is looked up here, in this business — its
//                               team is never taken from the request.

import { currentUser, type SessionUser } from "./auth";
import { getChannel } from "./channels";
import { canManageTemplates, canManageTemplatesOn, isSuperAdmin } from "./teams";

export async function templateManager(): Promise<SessionUser | null> {
  const user = await currentUser();
  return user && canManageTemplates(user) ? user : null;
}

export const NOT_A_MANAGER = "Only an admin or the ops team can create or change templates.";

/** A plain refusal for this number, or null when allowed. */
export async function templateNumberRefusal(user: SessionUser, channelId: string | null | undefined): Promise<string | null> {
  if (isSuperAdmin(user)) return null;
  if (!channelId) return "Pick the number to create the template on.";
  const channel = await getChannel(channelId).catch(() => null);
  if (!channel) return "That number is not connected to this workspace.";
  return canManageTemplatesOn(user, channel) ? null : "That number belongs to another team. You can create and change templates on your team's numbers and the shared ones.";
}
