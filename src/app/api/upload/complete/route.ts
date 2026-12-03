import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { finishUpload, UploadRefused } from "@/lib/mediastore";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

// Step 2 of a browser upload: the bytes are in private staging. finishUpload
// checks the REAL bytes (type, size, plan limits, fingerprint), stores them
// through the normal path and deletes the staged copy.
//
// purpose "chat" marks a Live Chat attachment, which retention may remove after
// the plan's period; anything else is a portal asset that is never auto-removed.
export const POST = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return new NextResponse("Unauthorized", { status: 401 });
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const str = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : "");
  try {
    const url = await finishUpload({
      stagingPath: str("stagingPath"), name: str("name"), type: str("type"),
      sha256: str("sha256") || undefined, source: str("purpose") === "chat" ? "chat" : "upload",
    });
    return NextResponse.json({ url });
  } catch (err) {
    if (err instanceof UploadRefused) return NextResponse.json({ ...errorBody(err.message) }, { status: 400 });
    console.error("[upload/complete] failed", err);
    return NextResponse.json({ error: "Upload failed. Try again." }, { status: 500 });
  }
});
