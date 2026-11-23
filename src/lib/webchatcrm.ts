// What a web chat puts on the lead's CRM timeline, and in what order.
//
// ── The bug this fixes (21 Nov 2026) ────────────────────────────────────────
// A website visitor went through the counselling flow and shared their number.
// The LeadSquared log held only their answers: "Gurgaon", "Live Online", "BA",
// "2", "Mid-career shift". None of the questions were there, and nothing from
// before the number was shared. On WhatsApp the same flow logs every question
// (flowengine realSender), so a counsellor reading LSQ could follow it there and
// not here. Two causes:
//   1. the web chat flow sender saved its messages for the widget only;
//   2. a web visitor is anonymous until they share a number, and lines from
//      before that were never sent once it was known.
//
// ── How ─────────────────────────────────────────────────────────────────────
// The route collects every line of one request in order (the visitor's
// message, each flow message, the AI reply, the hand-off line) and this sends
// them one after another from a single after() callback. Next runs separate
// after() callbacks concurrently, so one callback per line could land in LSQ
// out of order.
//
// The first time a phone becomes known in a request (typed, or captured by a
// flow question), the conversation's earlier messages go first.

import type { ChatActivityInput } from "./leadsquared";

export interface CrmLine { body: string; direction: "inbound" | "outbound"; via: "lead" | "bot" | "agent" }

export interface MirrorDeps {
  /** The lead's phone as known NOW (a flow may have captured it during the request). */
  resolvePhone: () => Promise<string | null>;
  /** The conversation's messages created before `before`, oldest first. */
  earlierMessages: (before: string) => Promise<{ role: string; source: string; body: string; created_at: string }[]>;
  push: (p: ChatActivityInput) => Promise<void>;
}

export async function mirrorChatToCrm(input: {
  channel: string;
  lines: CrmLine[];
  /** Was a phone already known when this request began? If not, earlier lines were never sent. */
  phoneKnownAtStart: boolean;
  /** Created-at of this request's first message: everything before it is "earlier". */
  before: string;
  /** Campaign / channel source, used if the first line creates the CRM lead. */
  source?: string;
}, deps: MirrorDeps): Promise<void> {
  let phone: string | null = null;
  try { phone = await deps.resolvePhone(); } catch { return; }
  if (!phone) return;   // still anonymous: nothing can be matched to a CRM lead yet

  const all: CrmLine[] = [];
  if (!input.phoneKnownAtStart) {
    try {
      for (const m of await deps.earlierMessages(input.before)) {
        if (!String(m.body ?? "").trim()) continue;
        const inbound = m.role === "user";
        all.push({ body: m.body, direction: inbound ? "inbound" : "outbound", via: inbound ? "lead" : m.source === "agent" ? "agent" : "bot" });
      }
    } catch { /* the earlier part is best-effort; this request's lines still go */ }
  }
  all.push(...input.lines.filter(l => String(l.body ?? "").trim()));

  for (const l of all) {
    try {
      await deps.push({ phone, direction: l.direction, body: l.body, via: l.via, channel: input.channel, source: input.source });
    } catch { /* CRM sync must never break chat handling; the next line still goes */ }
  }
}
