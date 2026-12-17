import { NextResponse } from "next/server";
import { isPlatformOwner, currentUser } from "@/lib/auth";
import { recordTenantAudit } from "@/lib/tenantadmin";
import { errorBody } from "@/lib/plainerror";
import { findMessages, orderProblem, takedownFile, takedownMessage } from "@/lib/takedown";

export const dynamic = "force-dynamic";

// Removing content on a legal order (lib/takedown.ts). Owner only — checked
// here, not just by the owner layout, because a route is addressable directly.
// Every call needs the order's reference and lands in the owner audit trail.
//
// POST { order, find: { tenantId, phone } }   → that number's messages in that business
// POST { order, fileUrl }                     → take a stored file down everywhere
// POST { order, tenantId, messageId }         → replace one message and take its file down

export async function POST(req: Request) {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  const actor = (await currentUser())?.email ?? "";
  let body: { order?: unknown; find?: { tenantId?: unknown; phone?: unknown }; fileUrl?: unknown; tenantId?: unknown; messageId?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const problem = orderProblem(body.order);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  const order = String(body.order).trim();
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

  try {
    if (body.find) {
      const tenantId = str(body.find.tenantId), phone = str(body.find.phone);
      const messages = await findMessages(tenantId, phone);
      await recordTenantAudit(actor, "takedown.lookup", tenantId || null, { order, number: `…${phone.replace(/\D/g, "").slice(-4)}`, found: messages.length });
      return NextResponse.json({ messages });
    }
    if (str(body.fileUrl)) {
      const r = await takedownFile(str(body.fileUrl));
      for (const t of r.tenants.length ? r.tenants : [null]) {
        await recordTenantAudit(actor, "takedown.file", t, { order, path: r.path, files: r.files, messagesCleared: r.messages });
      }
      return NextResponse.json({ done: true, ...r });
    }
    const tenantId = str(body.tenantId), messageId = str(body.messageId);
    if (tenantId && messageId) {
      const r = await takedownMessage(tenantId, messageId);
      await recordTenantAudit(actor, "takedown.message", tenantId, { order, messageId, file: r.file?.path ?? null });
      return NextResponse.json({ done: true, ...r });
    }
    return NextResponse.json({ error: "Paste a file link, or find the message first." }, { status: 400 });
  } catch (e) {
    return NextResponse.json(errorBody(e instanceof Error ? e.message : String(e)), { status: 400 });
  }
}
