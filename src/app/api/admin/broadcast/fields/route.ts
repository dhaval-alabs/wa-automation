// POST { audience } | { phones } → { total, name, fields } (listfields.ts)
//
// The fields a blank can use, from the people the broadcast goes to, with how
// many have each and an example of its format. Any signed-in sender, like the
// audience count: the Broadcast screen is every role's. Nothing is logged.
import { NextResponse } from "next/server";
import { scoped } from "@/lib/routescope";
import { requireAdmin } from "@/lib/auth";
import { parseFieldsRequest, audienceFields } from "@/lib/listfields";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const POST = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const parsed = parseFieldsRequest(body);
  if (!parsed) return NextResponse.json({ error: "Pick who gets it in step 1." }, { status: 400 });
  try {
    return NextResponse.json(await audienceFields(parsed));
  } catch {
    return NextResponse.json({ error: "Couldn't read this list's details. Try again in a moment." }, { status: 500 });
  }
});
