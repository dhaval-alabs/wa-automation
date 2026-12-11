// Which personal lines are linked to which LeadSquared user, for the "Personal
// chat" button (personalchat.ts). Kept apart from the tap itself
// (personalchattap.ts) so the screens that only read or save the links do not
// pull in the public route's tenant-context machinery.
import { listChannels } from "./channels";
import { getSetting } from "./store";
import { isPersonalLine, parseLines, type PersonalLine } from "./personalchat";

/** { channelId: { email, number } } — which LeadSquared user each personal line belongs to. */
export const LINES_SETTING = "personal_chat_lines";
/** Whose turn it is to take a lead nobody owns. */
export const TURN_SETTING = "personal_chat_turn";

/** The linked personal lines, in the order the numbers were added. Only lines that still qualify. */
export async function loadPersonalLines(): Promise<PersonalLine[]> {
  const linked = parseLines(await getSetting<unknown>(LINES_SETTING, {}));
  if (!Object.keys(linked).length) return [];
  return (await listChannels())
    .filter(c => linked[c.id] && isPersonalLine(c))
    .map(c => ({ channelId: c.id, name: c.name, email: linked[c.id].email, number: linked[c.id].number, team: c.team }));
}
