import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { uploadPublic, UploadRefused } from "@/lib/mediastore";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const POST = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return new NextResponse("Unauthorized", { status: 401 });
  try {
    const form = await req.formData();
    const file = form.get("file");
    if (!file || typeof file === "string") return NextResponse.json({ error: "No file" }, { status: 400 });
    // "chat" marks a Live Chat attachment (retention applies); anything else is a portal asset.
    const url = await uploadPublic(file as File, undefined, { source: form.get("purpose") === "chat" ? "chat" : "upload" });
    return NextResponse.json({ url });
  } catch (err) {
    // A refused file is the caller's problem and the message is written for
    // them — "SVG images can carry scripts" tells somebody what to do next.
    if (err instanceof UploadRefused) return NextResponse.json({ ...errorBody(err.message) }, { status: 400 });
    // Anything else is ours. `String(err)` here used to hand the browser
    // whatever the storage client threw, which is a bucket name and an
    // internal error code that the person cannot act on either way.
    console.error("[upload] failed", err);
    return NextResponse.json({ error: "Upload failed. Try again." }, { status: 500 });
  }
});
