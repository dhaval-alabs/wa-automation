import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { adPreview } from "@/lib/ads";

export const dynamic = "force-dynamic";

// GET ?adId= — Meta-rendered ad preview (iframe HTML).
export async function GET(req: Request) {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const adId = new URL(req.url).searchParams.get("adId");
  if (!adId) return NextResponse.json({ error: "adId required" }, { status: 400 });
  const r = await adPreview(adId);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 502 });
  return NextResponse.json({ html: r.html });
}
