import { NextResponse } from "next/server";
import { isPlatformOwner } from "@/lib/auth";
import { securityReport } from "@/lib/securityposture";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// Every account's sign-in security, one row per business (lib/securityposture.ts).
// Cross-business by design, so owner-gated here as well as by the owner
// layout: this route is addressable directly. It returns counts and a level,
// never anyone's name or email.
export async function GET() {
  if (!(await isPlatformOwner())) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  try {
    return NextResponse.json({ ...(await securityReport()), checkedAt: new Date().toISOString() });
  } catch (err) {
    return NextResponse.json({ ...errorBody(err instanceof Error ? err.message : "Could not read sign-in security") }, { status: 500 });
  }
}
