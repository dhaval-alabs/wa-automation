import { NextResponse } from "next/server";
import { apiKeyOk } from "@/lib/apiauth";
import { getContactByPhone } from "@/lib/store";
import { fireTrigger } from "@/lib/autosend";

// POST /api/events — fire a named event-triggered automation for one person.
// Body: { event: string, phone: string, name?: string }
// Looks up an 'api_event' auto-send whose trigger_key === event and schedules it.
export async function POST(req: Request) {
  if (!apiKeyOk(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: { event?: string; phone?: string; name?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.event?.trim() || !body.phone?.trim()) return NextResponse.json({ error: "event and phone are required" }, { status: 400 });

  try {
    const contact = await getContactByPhone(body.phone);
    const fired = await fireTrigger({
      trigger: "api_event",
      triggerKey: body.event.trim(),
      contactId: contact?.id ?? null,
      phone: body.phone.trim(),
      name: body.name ?? contact?.name ?? "",
    });
    return NextResponse.json({ success: true, scheduled: fired });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
