// Whose 24-hour window is actually open.
//
// Meta's customer-service window is per NUMBER: it opens on the number the
// customer wrote to, and it says nothing about any other number we own. The
// portal checked it per CONVERSATION — `conv.lastInboundAt`, one column for
// the whole thread — and then sent from `conv.channelId`, the number that
// owns the lead. Those are two different things.
//
// It almost always got away with that, because a customer writing to a
// counsellor's own line hands ownership to that line (store.ts,
// autoHandoverToCounselorLine), so the number that received the inbound
// became the owner and the two agreed.
//
// The RNR plan makes them disagree by design, on every single reply:
//
//   • the counsellor calls and messages from their own line on day 1 and 2,
//     so the lead is owned by that line
//   • the drip goes out from the central number, PPC SM, because that is
//     where the templates are approved
//   • the lead replies to the drip, so the open window is on PPC SM — but
//     PPC SM is a shared line and deliberately never claims a lead
//   • the counsellor opens Live Chat and types. The guard sees an inbound
//     five minutes old and allows it. The send goes out from the
//     counsellor's number, which has no open window with this lead, and Meta
//     refuses it with an error that mentions none of the above.
//
// So the question has to be asked per number. The decision is pure and the
// evidence is one query, because the interesting part is entirely in what to
// do when the evidence is incomplete.

export const WINDOW_MS = 24 * 60 * 60 * 1000;

/** What one query can tell us about the last 24 hours of this conversation. */
export interface WindowEvidence {
  /** Numbers that received an inbound inside the window. */
  openChannelIds: string[];
  /**
   * Inbounds inside the window whose number we did not record.
   *
   * Rows written before 0057 have no channel_id, and so do inbounds on a
   * number the webhook could not resolve. They prove the window is open
   * SOMEWHERE without saying where.
   */
  untaggedInWindow: number;
  /**
   * The conversation's own last_inbound_at says the window is open.
   *
   * A weaker witness than a message row and kept separate from one, because
   * it names no number. It is here so that a conversation whose per-message
   * log is incomplete — a swallowed duplicate, an insert that failed, a
   * channel the webhook could not resolve — keeps the answer it had before
   * this file existed instead of losing its reply box.
   */
  conversationOpen: boolean;
}

export interface WindowVerdict {
  allowed: boolean;
  /** Numbers that are open, when the one we would send from is not. */
  openElsewhere: string[];
  /** Why, in the words the operator should see. Empty when allowed. */
  reason: string;
}

const CLOSED =
  "Outside WhatsApp's 24-hour window — the customer must message again before you can reply, or send an approved template.";

/**
 * May we send a free-form message from `fromChannelId` right now?
 *
 * ── The two ways this is allowed to be generous ────────────────────────────
 *
 * A conversation with no owner (`fromChannelId` null) is an env-era chat that
 * belongs to no number in `wa_channels`. There is nothing to compare against,
 * so it keeps the old conversation-wide answer.
 *
 * An inbound we could not attribute to a number is the same problem in
 * miniature. If EVERY in-window inbound is untagged we cannot tell whose
 * window is open, and refusing on that basis would break Live Chat for every
 * conversation that predates 0057 — a regression far worse than the bug.
 * Untagged evidence therefore permits, and only a positive attribution to a
 * DIFFERENT number refuses.
 *
 * The result: this tightens exactly the case it was written for and leaves
 * every other case behaving as it did.
 */
export function windowVerdict(
  fromChannelId: string | null | undefined,
  ev: WindowEvidence,
): WindowVerdict {
  const open = (ev.openChannelIds ?? []).filter(Boolean);
  const untagged = Math.max(0, ev.untaggedInWindow ?? 0);

  // Nothing arrived in the last 24 hours, on any number, by any witness.
  if (!open.length && !untagged && !ev.conversationOpen) {
    return { allowed: false, openElsewhere: [], reason: CLOSED };
  }

  // No owning number to check against, or no attributable evidence to check
  // with. Either way this is the pre-0103 answer, and the window is open.
  if (!fromChannelId) return { allowed: true, openElsewhere: [], reason: "" };
  if (!open.length) return { allowed: true, openElsewhere: [], reason: "" };

  if (open.includes(fromChannelId)) return { allowed: true, openElsewhere: [], reason: "" };

  // The case this file exists for: open, but not on the number we would send
  // from. Naming the number is the whole value — "outside the 24-hour window"
  // in front of a reply the lead sent four minutes ago reads as a bug.
  return {
    allowed: false,
    openElsewhere: open,
    reason:
      "The customer replied on a different number, so this chat's own number has no open 24-hour window. " +
      "Reply from the number they wrote to, or send an approved template.",
  };
}

export type ReplyNumberChoice =
  | { ok: true; channelId: string | null }
  | { ok: false; verdict: WindowVerdict };

/**
 * Which number may an agent's free-form reply go from?
 *
 * `requested` is the agent's "Reply from <number> instead" pick. It comes from
 * the request body, so it is never trusted on its own: it is allowed only when
 * this chat's own inbound messages POSITIVELY show the lead wrote to that number
 * inside the window. The generous fallbacks in windowVerdict (untagged inbounds,
 * the conversation-wide timestamp) exist to keep the owner's reply box working;
 * they say nothing about a different number, so they never open one.
 *
 * Sending from another number does not move the lead — ownership stays put.
 */
export function chooseReplyNumber(
  ownerChannelId: string | null | undefined,
  requested: string | null | undefined,
  ev: WindowEvidence,
): ReplyNumberChoice {
  const owner = ownerChannelId ?? null;
  if (!requested || requested === owner) {
    const v = windowVerdict(owner, ev);
    return v.allowed ? { ok: true, channelId: owner } : { ok: false, verdict: v };
  }
  const open = (ev.openChannelIds ?? []).filter(Boolean);
  if (open.includes(requested)) return { ok: true, channelId: requested };
  return {
    ok: false,
    verdict: {
      allowed: false,
      openElsewhere: open,
      reason:
        "That number has no open 24-hour window with this customer — they haven't written to it in the last 24 hours. " +
        "Reply from the number they wrote to, or send an approved template.",
    },
  };
}

/** Whether a single timestamp is inside the window — the old, simple question. */
export function withinWindow(lastInboundAt: string | null | undefined, now = Date.now()): boolean {
  if (!lastInboundAt) return false;
  const t = Date.parse(lastInboundAt);
  return Number.isFinite(t) && now - t <= WINDOW_MS;
}
