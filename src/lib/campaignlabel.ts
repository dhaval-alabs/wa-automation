// How a campaign is named in a dropdown: what it is, then its name. No imports,
// so the browser page can use it without pulling in server code.

export type CampaignKind = "broadcast" | "drip" | "automatic";

export function campaignKind(name: string): CampaignKind {
  if (name.startsWith("Drip: ")) return "drip";
  if (name.startsWith("API rule: ")) return "automatic";
  return "broadcast";
}

/** "Drip · RNR follow-up", "Automatic · …", "Broadcast · …". */
export function campaignOptionLabel(name: string): string {
  if (name.startsWith("Drip: ")) return `Drip · ${name.slice(6)}`;
  if (name.startsWith("API rule: ")) return `Automatic · ${name.slice(10)}`;
  return `Broadcast · ${name}`;
}
