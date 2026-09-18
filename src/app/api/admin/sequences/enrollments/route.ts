import { NextResponse } from "next/server";
import { requireRoleAdmin } from "@/lib/auth";
import { listRecentEnrollments } from "@/lib/sequences";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — recent enrollments across all sequences (who's in a drip, which step,
// when it next runs, any error). Powers the Sequences monitor. Admin only.
export const GET = scoped(async () => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  try {
    return NextResponse.json({ enrollments: await listRecentEnrollments(100) });
  } catch (err) {
    return NextResponse.json({ enrollments: [], error: errorMessage(err) });
  }
});
