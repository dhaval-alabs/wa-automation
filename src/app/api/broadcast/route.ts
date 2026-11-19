export const maxDuration = 300;
import { NextResponse } from "next/server";
import { runBroadcast, BroadcastError, type BroadcastInput } from "@/lib/broadcast";
import { keyScoped } from "@/lib/routescope";
import { resolveApiKey } from "@/lib/apikeys";
import { trialRecipientsLeft } from "@/lib/featuregate";

// POST /api/broadcast — server-to-server WhatsApp broadcasting.
// Auth: Authorization: Bearer <BROADCAST_API_KEY>
export const POST = keyScoped("broadcast", async (req: Request) => {
  let body: BroadcastInput;
  try { body = (await req.json()) as BroadcastInput; } catch { return NextResponse.json({ success: false, error: "Invalid JSON" }, { status: 400 }); }
  try {
    // keyScoped already proved the key; read it again for its business so a
    // trial's recipient cap applies here too.
    const principal = await resolveApiKey(req, "broadcast");
    return NextResponse.json(await runBroadcast(body, { recipientsLeft: await trialRecipientsLeft(principal?.tenantId ?? null) }));
  } catch (err) {
    if (err instanceof BroadcastError) return NextResponse.json({ success: false, error: err.message }, { status: err.status });
    console.error("[broadcast]", err);
    return NextResponse.json({ success: false, error: "Internal error" }, { status: 500 });
  }
});
