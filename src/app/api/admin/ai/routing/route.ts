import { NextResponse } from "next/server";
import { isAutoRouteEnabled, setAutoRoute, isToneEnabled, setToneEnabled } from "@/lib/aihub";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";
import { requireRoleAdmin } from "@/lib/auth";

export const dynamic = "force-dynamic";

export const GET = scoped(async () => {
  try {
    const [auto, tone] = await Promise.all([isAutoRouteEnabled(), isToneEnabled()]);
    return NextResponse.json({ auto, tone });
  } catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
});

// POST — AI behavior toggles. Body: { auto?: boolean, tone?: boolean }
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { auto?: boolean; tone?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  try {
    if (typeof body.auto === "boolean") await setAutoRoute(body.auto);
    if (typeof body.tone === "boolean") await setToneEnabled(body.tone);
    const [auto, tone] = await Promise.all([isAutoRouteEnabled(), isToneEnabled()]);
    return NextResponse.json({ auto, tone });
  } catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
});
