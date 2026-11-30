import { NextResponse } from "next/server";
import { keyScoped } from "@/lib/routescope";
import { aiTenantId } from "@/lib/ai-tenant";
import { parseRecordBatch, saveRecords, roundCount, RECORD_SOURCE_RE, RecordConflictError } from "@/lib/contactrecords";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Contact records (0134). The business is the API key's, never the body's.
//
// PUT /api/records  { source, round?, roundLabel?, records: [{ externalId, phone, occurredAt?, data }] }  (≤ 500)
//     Upserts each record and answers with the SHA-256 of what was stored, read
//     back from the database, plus whether the person's contact was found.
// GET /api/records?source=&round=
//     { count }: how many records the business holds for that round.

export const PUT = keyScoped("records", async (req: Request) => {
  const tenantId = aiTenantId();
  if (!tenantId) return NextResponse.json({ error: "No business for this key." }, { status: 403 });
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const parsed = parseRecordBatch(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  try {
    return NextResponse.json(await saveRecords(tenantId, parsed.value));
  } catch (e) {
    if (e instanceof RecordConflictError) return NextResponse.json({ error: e.message }, { status: 409 });
    return NextResponse.json({ error: "Could not save the records." }, { status: 500 });
  }
});

export const GET = keyScoped("records", async (req: Request) => {
  const tenantId = aiTenantId();
  if (!tenantId) return NextResponse.json({ error: "No business for this key." }, { status: 403 });
  const q = new URL(req.url).searchParams;
  const source = (q.get("source") ?? "").trim();
  const round = (q.get("round") ?? "").trim();
  if (!RECORD_SOURCE_RE.test(source) || !round) return NextResponse.json({ error: "source and round are required" }, { status: 400 });
  try {
    return NextResponse.json({ count: await roundCount(tenantId, source, round) });
  } catch {
    return NextResponse.json({ error: "Could not count the records." }, { status: 500 });
  }
});
