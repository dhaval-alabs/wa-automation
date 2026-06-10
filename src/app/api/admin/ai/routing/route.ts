import { NextResponse } from "next/server";
import { isAutoRouteEnabled, setAutoRoute } from "@/lib/aihub";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

export async function GET() {
  try { return NextResponse.json({ auto: await isAutoRouteEnabled() }); }
  catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
}

// POST — toggle automatic agent routing. Body: { auto: boolean }
export async function POST(req: Request) {
  let body: { auto?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  try {
    await setAutoRoute(body.auto === true);
    return NextResponse.json({ auto: await isAutoRouteEnabled() });
  } catch (err) { return NextResponse.json({ error: errorMessage(err) }, { status: 500 }); }
}
