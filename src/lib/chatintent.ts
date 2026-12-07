// What another screen asks Live Chat to show when it sends you there
// ("open this person", "show chats that need a reply", "this campaign's
// replies"), and how Live Chat turns that into its own filters.
//
// Kept pure so the decision is tested directly (replies-open-chat.test.ts).

export type ChatIntent = {
  /** Open this chat by its id. Works even when it is not on the first page of the list. */
  openConversationId?: string;
  /** Fallback: find the person by number once the list loads. */
  openPhone?: string;
  /** Show only people this campaign (or History series ref) reached. */
  campaign?: { id: string; name: string };
  /** With a campaign: only the people who replied to it. */
  repliedOnly?: boolean;
  filter?: "all" | "needs_reply" | "escalated" | "bot_off";
  platform?: "all" | "whatsapp" | "instagram" | "messenger" | "webchat";
  view?: "chats" | "comments";
};

export type ChatIntentState = {
  selectId: string | null;
  pendingPhone: string | null;
  /** null = turn the campaign filter off; undefined = leave it alone. */
  campaign: { id: string; name: string } | null | undefined;
  repliedOnly: boolean | undefined;
  /** Clear the number, team, stage and search filters so the chat can't be hidden. */
  clearFilters: boolean;
  view: ChatIntent["view"];
  platform: ChatIntent["platform"];
  filter: ChatIntent["filter"];
};

export function chatIntentState(intent: ChatIntent): ChatIntentState {
  const id = intent.openConversationId?.trim() || null;
  const phone = intent.openPhone?.trim() || null;
  const campaign = intent.campaign?.id?.trim() ? intent.campaign : null;

  // Opening a person or a campaign: start from a clean list, so nothing
  // left over from earlier (another number, a stage, a search) hides them.
  if (id || phone || campaign) {
    return {
      selectId: id,
      pendingPhone: id ? null : phone,
      campaign,
      repliedOnly: !!campaign && !!intent.repliedOnly,
      clearFilters: true,
      view: "chats",
      platform: "all",
      filter: "all",
    };
  }

  // Just a filter or a view: apply what was asked, leave the rest as it is.
  return {
    selectId: null,
    pendingPhone: null,
    campaign: undefined,
    repliedOnly: undefined,
    clearFilters: false,
    view: intent.view,
    platform: intent.platform,
    filter: intent.filter,
  };
}
