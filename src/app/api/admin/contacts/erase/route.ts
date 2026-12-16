import { NextResponse } from "next/server";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import { callerTenantId } from "@/lib/tenantstore";
import { erasePerson, eraseSummary } from "@/lib/personerase";
import { logActivity } from "@/lib/team";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// POST { phone, keepDoNotContact } — erase one person from this business
// (DPDP Act s.12; see personerase.ts). Admins only. The business comes from
// the session, never from the request: a body naming another business is
// simply ignored.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can erase a person's data." }, { status: 403 });
  const tenantId = callerTenantId();
  if (!tenantId) return NextResponse.json({ error: "Could not tell which business you are signed in to, so nothing was erased. Sign in again." }, { status: 401 });

  let body: { phone?: unknown; keepDoNotContact?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const phone = typeof body.phone === "string" ? body.phone.trim() : "";
  if (!phone) return NextResponse.json({ error: "Which number should be erased?" }, { status: 400 });
  const keepDoNotContact = body.keepDoNotContact !== false;

  let report;
  try {
    report = await erasePerson({ tenantId, phone, keepDoNotContact });
  } catch (e) {
    return NextResponse.json({ ...errorBody(e instanceof Error ? e.message : String(e)), erased: false }, { status: 502 });
  }
  logActivity(await currentUser(), "contact.erase", eraseSummary(phone, report));
  if (report.failed.length) {
    return NextResponse.json({
      erased: false, report,
      error: report.stoppedBeforeRows
        ? "Some of their files could not be removed, so nothing else was erased yet. Try again in a minute."
        : "Most of their data was erased, but some records could not be. Try again to finish.",
    }, { status: 502 });
  }
  return NextResponse.json({ erased: true, report });
});
