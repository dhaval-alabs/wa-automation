import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { prepareUpload, UploadRefused } from "@/lib/mediastore";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

// Step 1 of a browser upload: check the file and get somewhere to put it.
// The business is the session's (scoped), never anything in this body.
export const POST = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return new NextResponse("Unauthorized", { status: 401 });
  const body = await req.json().catch(() => ({})) as { name?: unknown; type?: unknown; size?: unknown; sha256?: unknown };
  const file = {
    name: typeof body.name === "string" ? body.name : "",
    type: typeof body.type === "string" ? body.type : "",
    size: typeof body.size === "number" ? body.size : NaN,
    sha256: typeof body.sha256 === "string" ? body.sha256 : "",
  };
  try {
    const r = await prepareUpload(file);
    return NextResponse.json(r.kind === "exists" ? { url: r.url } : { uploadUrl: r.uploadUrl, stagingPath: r.stagingPath, uploadHeaders: r.uploadHeaders });
  } catch (err) {
    if (err instanceof UploadRefused) return NextResponse.json({ ...errorBody(err.message) }, { status: 400 });
    console.error("[upload/sign] failed", err);
    return NextResponse.json({ error: "Upload failed. Try again." }, { status: 500 });
  }
});
