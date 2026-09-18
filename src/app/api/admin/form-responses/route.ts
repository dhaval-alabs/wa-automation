import { NextResponse } from "next/server";
import { listFormResponses } from "@/lib/formresponses";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — recent WhatsApp form responses (sent / submitted / abandoned).
export const GET = scoped(async (req: Request) => {
  try {
    const limit = parseInt(new URL(req.url).searchParams.get("limit") ?? "100", 10) || 100;
    return NextResponse.json({ responses: await listFormResponses(limit) });
  } catch (err) {
    return NextResponse.json({ responses: [], error: errorMessage(err) }, { status: 500 });
  }
});
