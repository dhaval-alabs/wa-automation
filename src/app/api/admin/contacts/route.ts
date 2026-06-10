import { NextResponse } from "next/server";
import { listContacts, upsertContacts, getContactByPhone } from "@/lib/store";
import { fireTrigger } from "@/lib/autosend";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const tag = url.searchParams.get("tag");
  const search = url.searchParams.get("search");
  const offset = parseInt(url.searchParams.get("offset") ?? "0", 10) || 0;
  const limit = Math.min(500, parseInt(url.searchParams.get("limit") ?? "25", 10) || 25);
  try {
    const { data, total } = await listContacts({ tag, search, offset, limit });
    return NextResponse.json({ contacts: data, total });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

// POST — import a batch of contacts (from CSV parsed client-side).
// Body: { contacts: [{ phone, name?, email?, tags? }] }
export async function POST(req: Request) {
  let body: { contacts?: { phone: string; name?: string; email?: string; tags?: string[] }[] };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const rows = Array.isArray(body.contacts) ? body.contacts : [];
  if (rows.length === 0) return NextResponse.json({ error: "contacts[] required" }, { status: 400 });
  try {
    const result = await upsertContacts(rows, "import");
    // Fire 'contact_added' automation for newly imported contacts.
    for (const r of rows) {
      const c = await getContactByPhone(r.phone);
      if (c && c.source === "import") {
        await fireTrigger({ trigger: "contact_added", triggerKey: null, contactId: c.id, phone: c.phone, name: c.name }).catch(() => undefined);
      }
    }
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
