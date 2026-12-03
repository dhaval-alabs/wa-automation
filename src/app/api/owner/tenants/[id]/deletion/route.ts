import { NextResponse } from "next/server";
import { isPlatformOwner, currentUser } from "@/lib/auth";
import { requestDeletion, cancelDeletion, purgeTenant, DELETION_WINDOW_DAYS } from "@/lib/tenantdelete";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// Offboarding a business, in two stages.
//
// Owner-only, like every /api/owner route, and deliberately NOT wrapped in
// scoped(): this is cross-tenant by purpose, and a tenant-confined client
// could not read the row it is acting on.
//
// Three actions rather than three routes, because they are one decision made
// at different points in time and splitting them would hide that "purge" is
// reachable only after "request".
//
//   request  go dark. Nothing is destroyed. Reversible for DELETION_WINDOW_DAYS.
//   cancel   undo a request. The reason the window exists.
//   purge    destroy every row. Irreversible. Guarded in SQL (0096), which
//            refuses the company tenant outright, refuses a tenant that was
//            never marked, and refuses one still inside its window unless
//            forced.
//
// There is no scheduled job that calls purge. The window makes a tenant
// eligible; a person still decides.

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  const { id } = await params;
  const actor = (await currentUser())?.email ?? "";

  let body: { action?: string; reason?: string; force?: boolean; confirm?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  try {
    switch (body.action) {
      case "request": {
        const { purgeAfter } = await requestDeletion(id, actor, (body.reason ?? "").trim());
        return NextResponse.json({ ok: true, purgeAfter, windowDays: DELETION_WINDOW_DAYS });
      }

      case "cancel": {
        await cancelDeletion(id, actor);
        return NextResponse.json({ ok: true });
      }

      case "purge": {
        // The typed confirmation is checked HERE as well as in the dialog. A
        // UI confirmation protects somebody using the UI; it does nothing
        // about a mistaken script, a replayed request, or the next screen
        // somebody builds against this endpoint. For the one irreversible
        // action on the platform, the server asks too.
        if ((body.confirm ?? "").trim() !== id) {
          return NextResponse.json(
            { error: "Confirm by sending the tenant id in `confirm`." },
            { status: 400 },
          );
        }
        const report = await purgeTenant(id, actor, !!body.force);
        return NextResponse.json({ ok: true, ...report });
      }

      default:
        return NextResponse.json({ error: "action must be request, cancel or purge" }, { status: 400 });
    }
  } catch (err) {
    // The messages here are written to be read by the person who clicked —
    // "not due for purge until …", "already marked for deletion" — so they go
    // through rather than being flattened into a generic failure.
    return NextResponse.json(
      { ...errorBody(err) },
      { status: 400 },
    );
  }
}
