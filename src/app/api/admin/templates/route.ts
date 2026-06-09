import { NextResponse } from "next/server";
import { fetchTemplates } from "@/lib/whatsapp";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ templates: await fetchTemplates() });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
