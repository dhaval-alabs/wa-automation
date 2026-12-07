// "Talk to a person" — the one rule for spotting it.
//
// Used by the bot (assistant.ts), which hands the chat to the team instead of
// answering, and by counsellorreply.ts, which raises a LeadSquared task for
// the lead's counsellor when the ask arrives on a number nobody watches.
// One regex, so the bot and the alert can never disagree about what counts.
export const HUMAN_REQUEST_RE = /\b(?:(?:talk|speak|chat|connect|transfer)\s+(?:(?:to|with|me)\s+)*(?:a\s+|an\s+|the\s+)?(?:human|agent|person|someone|representative|executive|counsell?or|advisor|team\s+member|live\s+agent)|(?:human|live|real)\s+(?:agent|person|support)|customer\s+care|call\s+me\s+back)\b/i;
