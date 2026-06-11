export const maxDuration = 60;
import { NextResponse } from "next/server";
import { buildFlowJson, createWaForm, publishWaForm, listWaForms, deleteWaForm, type WaFormField } from "@/lib/waforms";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ forms: await listWaForms() });
  } catch (err) {
    // Missing/invalid Meta creds shouldn't 500 the UI — render with a notice.
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ forms: [], notice: `Could not load forms: ${message}` });
  }
}

// POST — create a form from the builder spec, or publish an existing draft.
// Create: { name, title, fields: WaFormField[], publish? }
// Publish: { id, publish: true }
export async function POST(req: Request) {
  let body: { id?: string; name?: string; title?: string; fields?: WaFormField[]; publish?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  // Publish-only call for an existing draft.
  if (body.id && body.publish && !body.fields) {
    const r = await publishWaForm(body.id);
    if (!r.success) return NextResponse.json({ error: r.error }, { status: 502 });
    return NextResponse.json({ success: true, published: true });
  }

  if (!body.name?.trim()) return NextResponse.json({ error: "name required" }, { status: 400 });
  const fields = (body.fields ?? []).filter(f => f?.label?.trim());
  if (!fields.length) return NextResponse.json({ error: "Add at least one field" }, { status: 400 });
  const needOptions = fields.find(f => ["dropdown", "radio", "checkbox"].includes(f.type) && !(f.options ?? []).some(o => o.trim()));
  if (needOptions) return NextResponse.json({ error: `"${needOptions.label}" needs at least one option` }, { status: 400 });

  const flowJson = buildFlowJson(body.title ?? body.name, fields);
  const created = await createWaForm(body.name, flowJson);
  if (created.error) return NextResponse.json({ error: created.error }, { status: 502 });
  if (created.validationErrors?.length) {
    return NextResponse.json({ success: true, id: created.id, status: "DRAFT", validationErrors: created.validationErrors });
  }

  let published = false, publishError: string | undefined;
  if (body.publish && created.id) {
    const p = await publishWaForm(created.id);
    published = p.success;
    publishError = p.error;
  }
  return NextResponse.json({ success: true, id: created.id, status: published ? "PUBLISHED" : "DRAFT", publishError });
}

// DELETE — remove a draft (published forms are deprecated instead). Body: { id }
export async function DELETE(req: Request) {
  let body: { id?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const r = await deleteWaForm(body.id);
  if (!r.success) return NextResponse.json({ error: r.error }, { status: 502 });
  return NextResponse.json({ success: true, deprecated: r.deprecated ?? false });
}
