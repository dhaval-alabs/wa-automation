import { NextResponse } from "next/server";
import { listFormResponses } from "@/lib/formresponses";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

// GET — recent WhatsApp form responses (sent / submitted / abandoned).
export async function GET(req: Request) {
  try {
    const limit = parseInt(new URL(req.url).searchParams.get("limit") ?? "100", 10) || 100;
    return NextResponse.json({ responses: await listFormResponses(limit) });
  } catch (err) {
    return NextResponse.json({ responses: [], error: errorMessage(err) }, { status: 500 });
  }
}
