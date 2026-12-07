// Which template list the Broadcast screen should ask for (7 Dec 2026).
//
// Broadcast used to fetch templates the moment it opened, before the number
// picker had chosen the primary number, and again once it had. Two lists were
// in flight (the default account's short one and the primary's) and whichever
// answered last won, so the template you wanted could be missing until a
// refresh. This decides when to ask, and for which number; the screen also
// drops any answer for a number that is no longer chosen.

export type TemplateListChannel = { id: string; kind?: string; isDefault?: boolean; active?: boolean };

/**
 * The query string for /api/admin/templates, or null to wait.
 * channels: the number list, or null while it is still loading.
 */
export function templateListQuery(channelId: string | null, channels: TemplateListChannel[] | null): string | null {
  if (channelId) return `?channelId=${encodeURIComponent(channelId)}`;
  if (channels === null) return null;                     // the picker may still choose the primary
  const primary = channels.some(c => (c.kind ?? "whatsapp") === "whatsapp" && c.isDefault && c.active);
  return primary ? null : "";                             // primary: the picker is about to choose it
}
