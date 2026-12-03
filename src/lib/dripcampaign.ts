// Each drip (sequence) has a hidden History campaign, as each rule does
// (apirules.ts), so its sends name what sent them: Live Chat labels them
// "Drip · <name>", History shows the drip, and chats and contacts can be
// filtered by it (4 Dec).
//
// Which campaign belongs to which drip is kept in a per-business setting rather
// than a new column, so it needs no database change.

import { getSetting, setSetting, createCampaign } from "./store";

const SETTING = "drip_campaigns";

export const dripCampaignName = (sequenceName: string): string => `Drip: ${sequenceName}`;

/** The drip's campaign id, created the first time it is needed. */
export async function dripCampaignId(seq: { id: string; name: string; channelId?: string | null }): Promise<string | null> {
  const map = (await getSetting<Record<string, string>>(SETTING, {})) ?? {};
  if (map[seq.id]) return map[seq.id];
  const c = await createCampaign({
    name: dripCampaignName(seq.name),
    templateName: "drip",
    status: "sent",                 // not a sendable campaign, just what its sends belong to
    audience: { mode: "recipients" },
    channelId: seq.channelId ?? null,
  });
  await setSetting(SETTING, { ...map, [seq.id]: c.id });
  return c.id;
}
