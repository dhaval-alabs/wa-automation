// An automatic message per round (4 Dec): a rule that picks its image per round
// (creative mode) logs each round's sends under its own hidden campaign, so a
// masterclass reminder that runs every month reports W014 and W015 apart. The
// rule itself is unchanged; a new round's campaign appears the first time a
// message goes out for it.
//
// Which campaign belongs to which rule and round is kept in a per-business
// setting, so this needs no database change.

import { getSetting, setSetting, createCampaign } from "./store";

const SETTING = "rule_round_campaigns";
type RoundMap = Record<string, { campaignId: string; ruleId: string; label: string }>;

export interface RoundRule { id: string; name: string; headerImageMode: "fixed" | "creative"; creativeRefField: string | null; templateName?: string; languageCode?: string; channelId?: string | null }

/** The round this send belongs to: payload[refField], labelled by the same field without "_id". */
export function roundOf(rule: Pick<RoundRule, "headerImageMode" | "creativeRefField">, payload: Record<string, unknown>): { id: string; label: string } | null {
  if (rule.headerImageMode !== "creative" || !rule.creativeRefField) return null;
  const id = String(payload?.[rule.creativeRefField] ?? "").trim();
  if (!id) return null;
  const labelField = rule.creativeRefField.replace(/_id$/i, "");
  const label = labelField !== rule.creativeRefField ? String(payload?.[labelField] ?? "").trim() : "";
  return { id, label: (label || id).slice(0, 60) };
}

export const roundCampaignName = (ruleName: string, roundLabel: string): string => `API rule: ${ruleName} · ${roundLabel}`;
export const roundKey = (ruleId: string, roundId: string): string => `${ruleId}|${roundId}`;

async function readMap(): Promise<RoundMap> {
  return ((await getSetting<RoundMap>(SETTING, {})) ?? {}) as RoundMap;
}

/** The round's campaign for this send, created the first time; null when the send has no round. */
export async function roundCampaignId(rule: RoundRule, payload: Record<string, unknown>): Promise<string | null> {
  const round = roundOf(rule, payload);
  if (!round) return null;
  const map = await readMap();
  const key = roundKey(rule.id, round.id);
  if (map[key]) return map[key].campaignId;
  const c = await createCampaign({
    name: roundCampaignName(rule.name, round.label),
    templateName: rule.templateName ?? "rule",
    languageCode: rule.languageCode ?? "en_US",
    status: "sent",                 // not sendable, just what this round's sends belong to
    audience: { mode: "recipients" },
    channelId: rule.channelId ?? null,
  });
  await setSetting(SETTING, { ...map, [key]: { campaignId: c.id, ruleId: rule.id, label: round.label } });
  return c.id;
}

/** The rule behind any of these round campaigns, or null. */
export async function ruleIdForRoundCampaigns(campaignIds: string[]): Promise<string | null> {
  if (!campaignIds.length) return null;
  const want = new Set(campaignIds);
  const hit = Object.values(await readMap()).find(v => want.has(v.campaignId));
  return hit?.ruleId ?? null;
}

/** Round campaign id → its rule id, for everything that reads a rule's sends. */
export async function roundCampaignRules(): Promise<Map<string, string>> {
  return new Map(Object.values(await readMap()).map(v => [v.campaignId, v.ruleId]));
}
