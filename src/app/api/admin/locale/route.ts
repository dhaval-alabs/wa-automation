import { NextResponse } from "next/server";
import { currentUser, requireAdmin, requireRoleAdmin } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import { logActivity } from "@/lib/team";
import { errorBody } from "@/lib/plainerror";
import { getBusinessLocale, setBusinessLocale } from "@/lib/businesstz";
import { validateLocale, TIME_ZONES } from "@/lib/businesslocale";

export const dynamic = "force-dynamic";

// The business's time zone and home country (businesslocale.ts).
// GET  → { locale, zones }  — anyone signed in: the screens show times in it.
// POST { timeZone, countryCode } — admins only.

export const GET = scoped(async () => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ locale: await getBusinessLocale(), zones: TIME_ZONES });
});

export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can change the business's time zone." }, { status: 403 });
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const v = validateLocale(body);
  if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });
  try {
    await setBusinessLocale(v.value);
    logActivity(await currentUser(), "settings.business_locale", `${v.value.timeZone} · +${v.value.countryCode}`);
    return NextResponse.json({ locale: v.value, zones: TIME_ZONES });
  } catch (e) {
    return NextResponse.json(errorBody(e instanceof Error ? e.message : String(e)), { status: 500 });
  }
});
