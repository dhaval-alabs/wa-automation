// A thing an agent wants to do, waiting for a person to say yes.
//
// Only two tools use this, and the line is not read-vs-write: it is whether
// the action can be taken back. A deleted template can be recreated and a
// retagged contact can be retagged. Two thousand delivered WhatsApp messages
// cannot be recalled, and at that volume a bad one costs the business its
// WhatsApp account rather than a campaign.
//
// It is also the answer to prompt injection. An agent that reads a lead's
// message and can broadcast is the shape that gets exploited; an agent that
// can only PROPOSE a broadcast is not, because the lead's instruction has to
// get past a human reading what it would do.

import { db } from "../supabase";

export interface ProposalRow {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  preview: Record<string, unknown>;
  proposedBy: string;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  outcome: "dispatched" | "declined" | null;
}

export interface Proposed {
  sent: false;
  proposal_id: string;
  review_url: string;
  detail: string;
  preview: Record<string, unknown>;
}

/**
 * The arguments each dispatcher actually consumes.
 *
 * The gate rests entirely on the preview and the dispatch agreeing, and
 * nothing enforced that. broadcasts_create previewed an audience filtered by
 * `source`, the dispatcher destructured only `{template, channel_id, tag}`,
 * and a source-filtered proposal that showed "12 people" sent to EVERY
 * contact in the account.
 *
 * Declared here, checked against the tool schemas by a test, and enforced at
 * dispatch — so a filter added to a tool and forgotten in the dispatcher
 * stops the send rather than quietly widening it.
 */
export const BROADCAST_ARGS = ["template", "channel_id", "tag"] as const;
export const SEGMENT_ARGS = ["sequence_id", "tag", "source"] as const;

/** Arguments on a stored proposal that its dispatcher would silently drop. */
export function unconsumedArgs(args: Record<string, unknown>, consumed: readonly string[]): string[] {
  return Object.keys(args ?? {}).filter(k => k !== "idempotency_key" && !consumed.includes(k));
}

/** Where a human goes to look at it. Relative, so it works on any host. */
export const proposalPath = (id: string) => `/admin/proposals/${id}`;

/**
 * Record what the agent wants to do and hand back somewhere to decide it.
 *
 * `args` is stored verbatim and replayed on dispatch, so what a person
 * confirms is what runs. `preview` is what the tool worked out at proposal
 * time — the audience size, the template — and is shown to them but never
 * trusted on dispatch, because by then it may describe a different list.
 */
export async function propose(
  tool: string,
  args: Record<string, unknown>,
  preview: Record<string, unknown>,
  proposedBy: string,
): Promise<Proposed> {
  const { data, error } = await db()
    .from("mcp_proposals")
    .insert({ tool, args, preview, proposed_by: proposedBy })
    .select()
    .single();
  if (error) throw error;
  const id = (data as { id: string }).id;
  return {
    sent: false,
    proposal_id: id,
    review_url: proposalPath(id),
    detail:
      "Prepared, not sent. Nobody has been messaged. " +
      "A person has to open the link and confirm it, and the proposal expires in 24 hours.",
    preview,
  };
}

/** A proposal as the review screen needs it. */
export interface LoadedProposal extends ProposalRow {
  /** Past its 24 hours. The audience it describes has moved on. */
  expired: boolean;
  /** Somebody has already said yes or no. */
  decided: boolean;
}

const mapRow = (r: Record<string, unknown>): LoadedProposal => ({
  id: r.id as string,
  tool: r.tool as string,
  args: (r.args as Record<string, unknown>) ?? {},
  preview: (r.preview as Record<string, unknown>) ?? {},
  proposedBy: (r.proposed_by as string) ?? "",
  createdAt: r.created_at as string,
  expiresAt: r.expires_at as string,
  decidedAt: (r.decided_at as string | null) ?? null,
  outcome: (r.outcome as LoadedProposal["outcome"]) ?? null,
  expired: Date.parse(r.expires_at as string) < Date.now(),
  decided: !!r.decided_at,
});

export async function loadProposal(id: string): Promise<LoadedProposal | null> {
  const { data } = await db().from("mcp_proposals").select("*").eq("id", id).maybeSingle();
  return data ? mapRow(data as Record<string, unknown>) : null;
}

/**
 * Record a human's decision, once.
 *
 * Refuses an expired proposal and refuses one already decided. Both are the
 * same hazard from different directions: a double-click, a re-opened tab, a
 * link found in a chat tomorrow. A broadcast that goes twice is worse than
 * one that does not go at all, because the second cannot be recalled either.
 *
 * It does NOT recount the audience or execute anything — dispatching is the
 * caller's job, and it must recount, because `preview` is what the agent saw
 * when it proposed and not what is true now.
 */
export async function decideProposal(
  id: string,
  outcome: "dispatched" | "declined",
  by: string,
): Promise<{ ok: boolean; reason?: string; proposal?: LoadedProposal }> {
  const p = await loadProposal(id);
  if (!p) return { ok: false, reason: "No such proposal." };
  if (p.decided) return { ok: false, reason: `This was already ${p.outcome} on ${new Date(p.decidedAt!).toLocaleString()}.` };
  if (p.expired) {
    return { ok: false, reason: "This proposal expired. The audience it describes may have changed, so ask the agent to prepare it again." };
  }

  // The UPDATE is the claim, not the check above it.
  //
  // Reading `decided` and then writing is a race with a window: three
  // concurrent dispatches all read "not decided", all win, and runBroadcast
  // runs three times against the same audience. A double-click does it, so
  // does a retried POST, so do two admins on the same link. It is the same
  // non-atomic claim that re-sent 1,739 duplicate templates, and the fix is
  // the one store.ts/claimReply already uses: put the condition IN the
  // update and let Postgres arbitrate. The check above stays because it
  // produces a better message for the ordinary case.
  const { data, error } = await db().from("mcp_proposals")
    .update({ outcome, decided_by: by, decided_at: new Date().toISOString() })
    .eq("id", id)
    .is("decided_at", null)
    .select("id");
  if (error) return { ok: false, reason: "Could not record the decision, so nothing was done." };
  if (!Array.isArray(data) || data.length === 0) {
    return { ok: false, reason: "This was already decided by someone else a moment ago." };
  }
  return { ok: true, proposal: p };
}
