import { NextResponse } from "next/server";
import { requireRoleAdmin } from "@/lib/auth";
import { getAdsAccountId, uploadAdImage } from "@/lib/ads";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// POST multipart { file } — upload an image to the ad account, returns image_hash.
export async function POST(req: Request) {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const accountId = await getAdsAccountId();
  if (!accountId) return NextResponse.json({ error: "Connect an ad account first" }, { status: 400 });
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "file required" }, { status: 400 });
  const r = await uploadAdImage(accountId, await file.arrayBuffer(), file.name);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 502 });
  return NextResponse.json({ success: true, imageHash: r.hash });
}
