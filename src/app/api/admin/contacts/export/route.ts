import { NextResponse } from "next/server";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import { callerTenantId } from "@/lib/tenantstore";
import { exportPerson } from "@/lib/personexport";
import { logActivity } from "@/lib/team";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// POST { phone } — download everything this business holds about one person,
// as one JSON file (DPDP s.11 and the Gulf access rights; see personexport.ts).
// Admins only, like Erase. The business comes from the session, never the
// request. Logged with the last four digits only.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can download a person's data." }, { status: 403 });
  const tenantId = callerTenantId();
  if (!tenantId) return NextResponse.json({ error: "Could not tell which business you are signed in to. Sign in again." }, { status: 401 });

  let body: { phone?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const phone = typeof body.phone === "string" ? body.phone.trim() : "";
  if (!phone) return NextResponse.json({ error: "Whose data should be downloaded?" }, { status: 400 });

  try {
    const file = await exportPerson({ tenantId, phone });
    const last4 = phone.replace(/\D/g, "").slice(-4);
    logActivity(await currentUser(), "contact.export",
      `downloaded the data held on …${last4}: ${Object.entries(file.summary).map(([k, n]) => `${k} ${n}`).join(", ") || "nothing found"}${file.unreadable.length ? ` (could not read: ${file.unreadable.join(", ")})` : ""}`);
    return new NextResponse(JSON.stringify(file, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="person-data-${last4}-${file.about.madeAt.slice(0, 10)}.json"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return NextResponse.json(errorBody(e instanceof Error ? e.message : String(e)), { status: 400 });
  }
});
