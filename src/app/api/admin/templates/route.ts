import { NextResponse } from "next/server";
import { fetchTemplates, createTemplate, deleteTemplate, type CreateTemplateInput } from "@/lib/whatsapp";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ templates: await fetchTemplates() });
  } catch (err) {
    // Degrade gracefully — missing/invalid Meta creds shouldn't 500 the UI.
    // Return an empty list plus a notice so the Broadcast tab still renders.
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ templates: [], notice: `Could not load templates: ${message}` });
  }
}

// POST — create + submit a template to Meta for approval.
// Body: { name, language, category, bodyText, footerText?, exampleValues?,
//         headerType?, headerText?, headerExample?, headerHandle?,   ← media headers
//         buttons?, carouselCards? }                                  ← CTAs / carousel
export async function POST(req: Request) {
  let body: CreateTemplateInput;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.name?.trim() || !body.bodyText?.trim()) return NextResponse.json({ error: "name and bodyText are required" }, { status: 400 });
  const r = await createTemplate({
    name: body.name.trim().toLowerCase(),
    language: body.language?.trim() || "en_US",
    category: body.category ?? "MARKETING",
    headerType: body.headerType ?? "NONE",
    headerText: body.headerText,
    headerExample: body.headerExample,
    headerHandle: body.headerHandle,
    bodyText: body.bodyText,
    footerText: body.footerText,
    exampleValues: body.exampleValues,
    buttons: body.buttons,
    carouselCards: body.carouselCards,
  });
  if (r.error) return NextResponse.json({ error: r.error }, { status: 502 });
  return NextResponse.json({ success: true, id: r.id, status: r.status });
}

// DELETE — remove a template by name. Body: { name }
export async function DELETE(req: Request) {
  let body: { name?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.name?.trim()) return NextResponse.json({ error: "name required" }, { status: 400 });
  const r = await deleteTemplate(body.name.trim());
  if (!r.success) return NextResponse.json({ error: r.error }, { status: 502 });
  return NextResponse.json({ success: true });
}
