import { NextRequest, NextResponse } from "next/server";
import { requireRoleAdmin } from "@/lib/auth";
import { listRecentEnrollments } from "@/lib/sequences";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — paginated enrollments across all sequences (who's in a drip, which step,
// when it next runs, any error). Powers the Sequences monitor. Admin only.
//
// Query params:
//   limit  – page size, 1–100, default 50
//   offset – zero-based row offset, default 0
export const GET = scoped(async (req: NextRequest) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  try {
    const url = new URL(req.url);
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 50));
    const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
    const sequenceId = url.searchParams.get("sequenceId") || undefined;
    const status = url.searchParams.get("status") || undefined;
    const platform = url.searchParams.get("platform") || undefined;
    const search = url.searchParams.get("search") || undefined;
    const range = url.searchParams.get("range") || undefined;

    const { data, total } = await listRecentEnrollments(limit, offset, {
      sequenceId,
      status,
      platform,
      search,
      range,
    });
    return NextResponse.json({ enrollments: data, total });
  } catch (err) {
    return NextResponse.json({ enrollments: [], total: 0, error: errorMessage(err) });
  }
});
