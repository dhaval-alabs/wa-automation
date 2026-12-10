import { plainError } from "@/lib/plainerror";
import { NextResponse } from "next/server";
import { fetchTemplates } from "@/lib/whatsapp";
import { credsFor } from "@/lib/channels";
import { keyScoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — approved templates for the CRM panel's template gallery. Token-gated.
export const GET = keyScoped("crm", async (req: Request) => {
  try {
    const channel = await credsFor(new URL(req.url).searchParams.get("channelId"));
    const all = await fetchTemplates(channel);
    const templates = all.filter(t => t.status === "APPROVED");
    return NextResponse.json({ templates });
  } catch (err) {
    return NextResponse.json({ templates: [], notice: plainError(`Could not load templates: ${err instanceof Error ? err.message : String(err)}`) });
  }
});
