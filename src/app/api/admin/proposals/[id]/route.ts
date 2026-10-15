// Deciding a proposal an agent prepared.
//
// This is the only place the two gated actions can actually happen, which is
// the whole point of the gate — an agent can compose a broadcast, and a
// person dispatches it.
//
// The audience is RECOUNTED here rather than taken from the proposal's
// preview. The preview is what the agent saw when it proposed, possibly
// yesterday; between then and now contacts opt out, tags change and people
// are imported. Sending to a stale count would be sending to a list nobody
// approved.
import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import { loadProposal, decideProposal } from "@/lib/mcp/proposals";
import { runBroadcast } from "@/lib/broadcast";
import { enroll, listSequences } from "@/lib/sequences";
import { listContacts } from "@/lib/store";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export const GET = scoped(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const { id } = await ctx.params;
  const p = await loadProposal(id);
  if (!p) return NextResponse.json({ error: "No such proposal." }, { status: 404 });
  return NextResponse.json({ proposal: p });
});

export const POST = scoped(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const { id } = await ctx.params;
  let body: { outcome?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const outcome = body.outcome === "dispatched" ? "dispatched" : "declined";
  const user = await currentUser();
  const who = user?.email ?? "unknown";

  // Mark it first. decideProposal refuses an expired or already-decided
  // proposal, and doing that BEFORE the work is what stops a double-click
  // sending twice — a broadcast that goes twice cannot be recalled either.
  const decided = await decideProposal(id, outcome, who);
  if (!decided.ok) return NextResponse.json({ error: decided.reason }, { status: 409 });
  const p = decided.proposal!;

  if (outcome === "declined") {
    logActivity(user, "mcp.proposal.declined", p.tool);
    return NextResponse.json({ ok: true, outcome, detail: "Declined. Nothing was sent." });
  }

  try {
    if (p.tool === "broadcasts_create") {
      const a = p.args as { template?: string; channel_id?: string; tag?: string };
      const result = await runBroadcast({
        mode: "audience",
        templateName: a.template,
        channelId: a.channel_id ?? null,
        audience: a.tag ? { mode: "tag", tag: a.tag } : { mode: "all" },
      });
      logActivity(user, "mcp.proposal.dispatched", `${p.tool} · ${a.template}`);
      return NextResponse.json({ ok: true, outcome, result });
    }

    if (p.tool === "sequences_enroll_segment") {
      const a = p.args as { sequence_id?: string; tag?: string; source?: string };
      const seq = (await listSequences()).find(s => s.id === a.sequence_id);
      if (!seq) return NextResponse.json({ error: "That journey no longer exists." }, { status: 409 });
      // Recounted, not read from the preview.
      const { data } = await listContacts({ tag: a.tag ?? null, source: a.source ?? null, limit: 1000 });
      let enrolled = 0;
      for (const c of data) {
        try { await enroll(seq.id, { phone: c.phone }); enrolled += 1; } catch { /* one bad row must not stop the rest */ }
      }
      logActivity(user, "mcp.proposal.dispatched", `${p.tool} · ${seq.name} · ${enrolled}`);
      return NextResponse.json({ ok: true, outcome, result: { enrolled, matched: data.length } });
    }

    return NextResponse.json({ error: `Nothing knows how to dispatch "${p.tool}".` }, { status: 400 });
  } catch (err) {
    // The proposal is already marked dispatched and must stay that way: the
    // send may have partly happened, and re-running it is the one outcome
    // worse than reporting a failure.
    return NextResponse.json({ error: errorMessage(err), outcome, partial: true }, { status: 500 });
  }
});
