import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { searchTargeting } from "@/lib/ads";

export const dynamic = "force-dynamic";

// GET ?kind=geo|interest&q= — live targeting search for the create-ad wizard.
export async function GET(req: Request) {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(req.url);
  const kind = url.searchParams.get("kind") === "interest" ? "interest" : "geo";
  const q = (url.searchParams.get("q") ?? "").trim();
  if (q.length < 2) return NextResponse.json({ results: [] });
  return NextResponse.json({ results: await searchTargeting(kind, q) });
}
