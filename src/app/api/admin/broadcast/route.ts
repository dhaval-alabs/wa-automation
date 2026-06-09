export const maxDuration = 300;
import { NextResponse } from "next/server";
import { runBroadcast, BroadcastError, type BroadcastInput } from "@/lib/broadcast";
import { recipientsForAudience } from "@/lib/store";

export const dynamic = "force-dynamic";

// GET ?mode=all|tag&tag=… → recipient count preview.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const mode = url.searchParams.get("mode");
  const tag = url.searchParams.get("tag");
  if (mode !== "all" && mode !== "tag") return NextResponse.json({ count: 0 });
  try {
    const r = await recipientsForAudience({ mode, tag: tag ?? undefined });
    return NextResponse.json({ count: r.length });
  } catch {
    return NextResponse.json({ count: 0 });
  }
}

export async function POST(req: Request) {
  let body: BroadcastInput;
  try { body = (await req.json()) as BroadcastInput; } catch { return NextResponse.json({ success: false, error: "Invalid JSON" }, { status: 400 }); }
  try {
    return NextResponse.json(await runBroadcast(body));
  } catch (err) {
    if (err instanceof BroadcastError) return NextResponse.json({ success: false, error: err.message }, { status: err.status });
    return NextResponse.json({ success: false, error: "Internal error" }, { status: 500 });
  }
}
