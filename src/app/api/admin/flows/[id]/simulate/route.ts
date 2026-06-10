import { NextResponse } from "next/server";
import { handleFlowMessage, endSession, drySender, type SimOutput } from "@/lib/flowengine";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

// POST — dry-run one inbound message against this flow (works while inactive).
// Body: { message, reset? }. Sessions are keyed sim:<flowId> so the simulator
// never touches real conversations or sends anything to WhatsApp.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let body: { message?: string; reset?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const convKey = `sim:${id}`;
  try {
    if (body.reset) await endSession(convKey);
    const message = body.message?.trim();
    if (!message) return NextResponse.json({ outputs: [], handled: false, note: body.reset ? "Simulator reset." : "message required" });

    const outputs: SimOutput[] = [];
    const handled = await handleFlowMessage(convKey, "910000000000", message, {
      sender: drySender(outputs),
      onlyFlowId: id,
      allowInactive: true,
    });
    return NextResponse.json({ outputs, handled, note: handled ? null : "Flow did not consume this message — in production the AI assistant would answer it." });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
}
