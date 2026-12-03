import { NextResponse } from "next/server";
import { keyScoped } from "@/lib/routescope";
import { aiTenantId } from "@/lib/ai-tenant";
import { parseCreativeSet, saveCreativeSet, roundStatus, missingTemplates, ruleTemplatesForSet, SET_KEY_RE } from "@/lib/creatives";
import { listWhatsappChannelsStrict, credsFor } from "@/lib/channels";
import { imageHeaderTemplates } from "@/lib/whatsapp";
import { COMPANY_TENANT_ID } from "@/lib/tenant";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";
// Up to 40 images downloaded and stored in one save.
export const maxDuration = 60;

// Campaign creatives (0130). The business is the API key's, never the body's.
//
// PUT  /api/creatives  { set, ref, label, startsAt, batchName, setBatchName, current, version, items: [{ template | null, imageUrl }] }
//      Replaces one round's images. Each comes back stored / unchanged / refused (with the reason).
// GET  /api/creatives?set=&ref=
//      What Mindbird holds for the round, every approved image-header template
//      on the business's numbers, and which of them would have no image.
//      ruleTemplates: the image templates this business's automatic messages
//      send with this set, and which rules send each (the ones that must have
//      an image; the rest only matter for a broadcast that uses them).

// The business's OWN active WhatsApp numbers only. The company runs unconfined,
// so the list is filtered by business explicitly, never trusted from RLS, and
// no channel id is taken from the request.
async function imageTemplateNames(tenantId: string): Promise<string[]> {
  const mine = (await listWhatsappChannelsStrict().catch(() => [])).filter(c => c.active && (c.tenantId ?? null) === tenantId);
  // The deployment's own number (env) is the company's, so only the company falls back to it.
  const creds = mine.length ? await Promise.all(mine.map(c => credsFor(c)))
    : tenantId === COMPANY_TENANT_ID ? [await credsFor(null)] : [];
  if (!creds.length) return [];
  return (await imageHeaderTemplates(creds)).map(t => t.name);
}

export const PUT = keyScoped("creatives", async (req: Request) => {
  const tenantId = aiTenantId();
  if (!tenantId) return NextResponse.json({ error: "No business for this key." }, { status: 403 });
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const parsed = parseCreativeSet(body);
  if (!parsed.ok) return NextResponse.json({ ...errorBody(parsed.error) }, { status: 400 });
  try {
    const r = await saveCreativeSet(tenantId, parsed.value);
    return NextResponse.json(r);
  } catch (e) {
    return NextResponse.json({ ...errorBody(e instanceof Error ? e.message : "Could not save the creatives") }, { status: 500 });
  }
});

export const GET = keyScoped("creatives", async (req: Request) => {
  const tenantId = aiTenantId();
  if (!tenantId) return NextResponse.json({ error: "No business for this key." }, { status: 403 });
  const q = new URL(req.url).searchParams;
  const set = (q.get("set") ?? "").trim();
  const ref = (q.get("ref") ?? "").trim();
  if (!SET_KEY_RE.test(set)) return NextResponse.json({ error: "set is required" }, { status: 400 });
  try {
    const [round, imageTemplates, used] = await Promise.all([
      ref ? roundStatus(tenantId, set, ref) : Promise.resolve(null),
      imageTemplateNames(tenantId),
      ruleTemplatesForSet(tenantId, set),
    ]);
    // Only templates that actually carry an image header: a rule on a text or
    // not-yet-approved template needs no image from here.
    const image = new Set(imageTemplates);
    const ruleTemplates = used.filter(u => image.has(u.template));
    return NextResponse.json({
      round,
      imageTemplates,
      missing: missingTemplates(imageTemplates, round?.items ?? []),
      ruleTemplates,
      ruleMissing: missingTemplates(ruleTemplates.map(u => u.template), round?.items ?? []),
    });
  } catch (e) {
    return NextResponse.json({ ...errorBody(e instanceof Error ? e.message : "Could not read the creatives") }, { status: 500 });
  }
});
