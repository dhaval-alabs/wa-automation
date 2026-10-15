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
