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
import { loadProposal, decideProposal, unconsumedArgs, BROADCAST_ARGS, SEGMENT_ARGS } from "@/lib/mcp/proposals";
import { enforcementEnabled } from "@/lib/tenantcontext";
import { runBroadcast } from "@/lib/broadcast";
import { enroll, listSequences } from "@/lib/sequences";
import { listContacts } from "@/lib/store";
import { logActivity } from "@/lib/team";
import { errorBody } from "@/lib/plainerror";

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
  // The MCP endpoint refuses to serve when tenant isolation is off; this is
  // where those proposals are ACTED on, so it must refuse too. Without it,
  // scoped() falls through unconfined and a proposal UUID would be enough to
  // dispatch another tenant's broadcast.
  if (!enforcementEnabled()) {
    return NextResponse.json({
      error: "Tenant isolation is not enabled on this deployment, so proposals cannot be dispatched. Set MINDBIRD_TENANT_DB=on and SUPABASE_JWT_SECRET.",
    }, { status: 503 });
  }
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
  if (!decided.ok) return NextResponse.json({ ...errorBody(decided.reason) }, { status: 409 });
  const p = decided.proposal!;

  if (outcome === "declined") {
    logActivity(user, "mcp.proposal.declined", p.tool);
    return NextResponse.json({ ok: true, outcome, detail: "Declined. Nothing was sent." });
  }

  // What a person confirmed must be what runs. An argument the dispatcher
  // does not read is an argument the preview counted and the send ignores —
  // which is how a source-filtered proposal showing 12 people sent to every
  // contact in the account. Refusing is the safe direction: the proposal is
  // already marked decided, so nothing sends, and somebody has to look.
  const consumed = p.tool === "broadcasts_create" ? BROADCAST_ARGS
    : p.tool === "sequences_enroll_segment" ? SEGMENT_ARGS : null;
  const dropped = consumed ? unconsumedArgs(p.args, consumed) : [];
  if (dropped.length) {
    return NextResponse.json({
      error: `This proposal carries ${dropped.join(", ")}, which the sender cannot apply — so sending it would reach a different audience than the one you were shown. Nothing was sent. Ask the agent to prepare it again.`,
    }, { status: 409 });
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
      // Recounted, not read from the preview — and PAGED.
      //
      // listContacts clamps limit to 500 (store.ts), so asking for 1000 got
      // 500 and reported success: a 2,412-person proposal enrolled 500 and
      // told the admin it had worked. Same family as the PostgREST 1000-row
      // cap that has bitten this codebase before.
      const PAGE = 500;
      let enrolled = 0, matched = 0, offset = 0;
      for (;;) {
        const { data } = await listContacts({ tag: a.tag ?? null, source: a.source ?? null, limit: PAGE, offset });
        if (!data.length) break;
        matched += data.length;
        for (const c of data) {
          try { await enroll(seq.id, { phone: c.phone }); enrolled += 1; } catch { /* one bad row must not stop the rest */ }
        }
        if (data.length < PAGE) break;
        offset += PAGE;
      }
      logActivity(user, "mcp.proposal.dispatched", `${p.tool} · ${seq.name} · ${enrolled}`);
      return NextResponse.json({ ok: true, outcome, result: { enrolled, matched } });
    }

    return NextResponse.json({ error: `Nothing knows how to dispatch "${p.tool}".` }, { status: 400 });
  } catch (err) {
    // The proposal is already marked dispatched and must stay that way: the
    // send may have partly happened, and re-running it is the one outcome
    // worse than reporting a failure.
    return NextResponse.json({ ...errorBody(err), outcome, partial: true }, { status: 500 });
  }
});
