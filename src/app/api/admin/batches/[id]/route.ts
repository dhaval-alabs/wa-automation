import { NextResponse } from "next/server";
import {
  getBatch, updateBatch, archiveBatch, deleteBatch, transferBatchMembers, addBatchMembers, removeBatchMembers,
  addBatchMembersFromFilter, resolveBatch, consentMissing, batchMembers, grantConsentBulk, type BatchFilter,
} from "@/lib/audience";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET — one batch, its resolved recipients, and how many of them cannot receive
// a marketing template. Showing the consent shortfall next to the membership is
// the point: a batch of 500 with 300 unconsented is a 200-person audience, and
// the person choosing it should see that before sending.
export const GET = scoped(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const url = new URL(req.url);
  const offset = Math.max(0, parseInt(url.searchParams.get("offset") ?? "0", 10) || 0);
  const limit = Math.min(200, Math.max(1, parseInt(url.searchParams.get("limit") ?? "50", 10) || 50));
  try {
    const batch = await getBatch(id);
    if (!batch) return NextResponse.json({ error: "Batch not found" }, { status: 404 });
    const recipients = await resolveBatch(id);
    const page = await batchMembers(id, offset, limit).catch(() => ({ members: [], total: 0 }));
    // Same reasoning as the broadcast preview: a consent-lookup failure must not
    // make a real batch look empty.
    const missing = await consentMissing(recipients.map(r => r.phone)).then(s => s.size).catch(() => null);
    return NextResponse.json({
      batch,
      size: recipients.length,
      noConsent: missing,
      marketingReach: missing === null ? null : Math.max(0, recipients.length - missing),
      members: page.members,
      memberTotal: page.total,
      offset, limit,
    });
  } catch (err) {
    return NextResponse.json({ ...errorBody(err) }, { status: 500 });
  }
});

// PATCH — rename / re-describe / retarget (dynamic only).
export const PATCH = scoped(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  let body: { name?: string; description?: string; filter?: BatchFilter };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  try {
    const batch = await getBatch(id);
    if (!batch) return NextResponse.json({ error: "Batch not found" }, { status: 404 });
    // A static batch has no filter to change — accepting one silently would
    // imply a retarget that never happens.
    if (body.filter !== undefined && batch.kind !== "dynamic") {
      return NextResponse.json({ error: "Only a dynamic batch has a filter. Add members instead." }, { status: 400 });
    }
    await updateBatch(id, body);
    logActivity(await currentUser(), "batch.update", batch.name);
    return NextResponse.json({ success: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ...errorBody(msg) }, { status: /name/i.test(msg) ? 409 : 500 });
  }
});

// POST — membership actions on a static batch, plus archive/restore.
// Body: { action: "addMembers"|"removeMembers"|"addFromFilter"|"archive"|"restore", … }
export const POST = scoped(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  let body: { action?: string; contactIds?: string[]; filter?: BatchFilter };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  try {
    const batch = await getBatch(id);
    if (!batch) return NextResponse.json({ error: "Batch not found" }, { status: 404 });
    const who = await currentUser();
    const actor = who?.name || who?.email || "admin";

    if (body.action === "archive" || body.action === "restore") {
      await archiveBatch(id, body.action === "archive");
      logActivity(who, `batch.${body.action}`, batch.name);
      return NextResponse.json({ success: true });
    }

    // Record an opt-in for everyone in the batch who has none, on a stated
    // basis (wa_consent_log keeps who, when and why). Admins only: it decides
    // who may receive Marketing messages. Works for dynamic batches too: it is
    // about the people the batch resolves to now.
    if (body.action === "recordConsent") {
      if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can record opt-ins." }, { status: 403 });
      const b = body as { reason?: unknown; evidence?: unknown };
      const reason = typeof b.reason === "string" ? b.reason.trim() : "";
      const evidence = typeof b.evidence === "string" ? b.evidence.trim().slice(0, 500) : "";
      if (reason.length < 10) return NextResponse.json({ error: "Say why these people agreed to hear from you (at least 10 characters)." }, { status: 400 });
      const phones = (await resolveBatch(id)).map(r => r.phone);
      const recorded = await grantConsentBulk(phones, {
        source: "batch_declaration", method: reason.slice(0, 500),
        evidence: evidence || `Batch "${batch.name}", recorded by ${actor}`, actor, onlyMissing: true,
      });
      logActivity(who, "batch.recordConsent", `${recorded} in ${batch.name}: ${reason.slice(0, 120)}`);
      return NextResponse.json({ success: true, recorded, members: phones.length });
    }

    if (body.action === "transfer") {
      const targetBatchId = (body as { targetBatchId?: string }).targetBatchId;
      if (!targetBatchId) return NextResponse.json({ error: "targetBatchId required" }, { status: 400 });
      const mode = (body as { mode?: "move" | "copy" }).mode ?? "move";
      const { transferred } = await transferBatchMembers(id, targetBatchId, mode, actor);
      logActivity(who, "batch.transfer", `${transferred} from ${batch.name} (${mode})`);
      return NextResponse.json({ success: true, transferred });
    }

    // Membership only exists for static batches — a dynamic batch's members come
    // from its filter, so adding to one would be a silent no-op at send time.
    if (batch.kind !== "static") {
      return NextResponse.json({ error: "This is a dynamic batch — edit its filter instead of its members." }, { status: 400 });
    }

    if (body.action === "addMembers") {
      const ids = Array.isArray(body.contactIds) ? body.contactIds : [];
      if (!ids.length) return NextResponse.json({ error: "contactIds[] required" }, { status: 400 });
      const added = await addBatchMembers(id, ids, actor);
      logActivity(who, "batch.addMembers", `${added} → ${batch.name}`);
      return NextResponse.json({ success: true, added, requested: ids.length });
    }
    if (body.action === "removeMembers") {
      const ids = Array.isArray(body.contactIds) ? body.contactIds : [];
      if (!ids.length) return NextResponse.json({ error: "contactIds[] required" }, { status: 400 });
      await removeBatchMembers(id, ids);
      logActivity(who, "batch.removeMembers", `${ids.length} from ${batch.name}`);
      return NextResponse.json({ success: true, removed: ids.length });
    }
    if (body.action === "addFromFilter") {
      const added = await addBatchMembersFromFilter(id, body.filter ?? {}, actor);
      logActivity(who, "batch.addFromFilter", `${added} → ${batch.name}`);
      return NextResponse.json({ success: true, added });
    }
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ ...errorBody(err) }, { status: 500 });
  }
});

// DELETE — permanently delete a batch and its memberships.
export const DELETE = scoped(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  // Deleting a batch is an admin's call (audit WABA-022).
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can delete a batch." }, { status: 403 });
  const { id } = await params;
  try {
    const batch = await getBatch(id);
    if (!batch) return NextResponse.json({ error: "Batch not found" }, { status: 404 });
    await deleteBatch(id);
    logActivity(await currentUser(), "batch.delete", batch.name);
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json({ ...errorBody(err) }, { status: 500 });
  }
});
