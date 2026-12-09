import { featureGate } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { requireAdmin, requireRoleAdmin } from "@/lib/auth";
import {
  listEntryPoints, createEntryPoint, updateEntryPoint, deleteEntryPoint,
  listSources, createSource, updateSource, deleteSource,
  trackedLink, bridgeUrl, starterMessage, qrDataUrl, type HandleEntryPoint,
  ensureShortSlug, setShortSlug, shortUrl,
} from "@/lib/handlehub";
import { siteUrl } from "@/lib/links";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// The origin the admin is actually browsing, so the /chat URL they copy into an
// ad is always right. Preferred over NEXT_PUBLIC_SITE_URL, which defaults to
// localhost and would silently hand out a dead link if it's unset in the
// deployment. Falls back to the env value when there's no host header.
// The host the admin is actually browsing is the one link they can trust: it's
// live by definition, and it can't be a stale or placeholder value. Preferring
// NEXT_PUBLIC_SITE_URL here was a mistake — it was set to a
// "your-deployed-url.vercel.app" placeholder in the deployment and this handed
// that straight out to be pasted into Google Ads. The env var is now only a
// fallback for when there's no host header at all.
function originFrom(req: Request): string {
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  if (!host) return siteUrl();
  const proto = req.headers.get("x-forwarded-proto") || (/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? "http" : "https");
  return `${proto}://${host}`;
}

// GET — every entry point (WhatsApp number) with its sources, each carrying a
// tracked link + QR.
export const GET = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const [entryPoints, sources] = await Promise.all([listEntryPoints(), listSources()]);
  const withEntryPoints = await Promise.all(entryPoints.map(async ep => {
    const own = sources.filter(s => s.entryPointId === ep.id);
    const withLinks = await Promise.all(own.map(async s => {
      const link = trackedLink(ep, s);
      // `bridge` is the on-our-domain URL to give ad platforms that reject an
      // off-domain destination (Google Ads final URLs); `link` is the direct
      // wa.me one; `short` is that same link behind a 38-character /s/ URL for
      // bios, posters and forwards; `starter` is the raw prefilled text, for
      // Google Ads Message assets which take a number + message and no URL.
      //
      // ensureShortSlug only writes when the slug is missing, which after 0091's
      // backfill means a source created in the gap before it was applied. It is
      // what stops one such row showing a permanently blank short link.
      const slug = s.shortSlug ?? await ensureShortSlug(s.id);
      return { ...s, shortSlug: slug, link, short: slug ? shortUrl(originFrom(req), slug) : null,
               bridge: bridgeUrl(originFrom(req), s), starter: starterMessage(ep, s),
               qr: link ? await qrDataUrl(link).catch(() => null) : null };
    }));
    return { ...ep, sources: withLinks };
  }));
  return NextResponse.json({ entryPoints: withEntryPoints });
});

// POST — create/update an entry point ({ entryPoint: {...} }) OR create/update
// a source ({ source: { id?, entryPointId, label, kind, message } }).
export const POST = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Entry points decide where people's messages land: an admin's call (audit WABA-022).
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can change entry points." }, { status: 403 });
  // Plan gate (entitlements.ts): creating and changing need the plan; reading and deleting do not.
  { const gate = await featureGate("links"); if (gate) return gate; }
  let body: { entryPoint?: Partial<HandleEntryPoint> & { id?: string }; source?: { id?: string; entryPointId?: string; label?: string; kind?: string; message?: string; shortSlug?: string } };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  if (body.entryPoint) {
    const { id, ...fields } = body.entryPoint;
    try {
      if (id) await updateEntryPoint(id, fields);
      else await createEntryPoint({ number: fields.number ?? "", label: fields.label, handle: fields.handle, greeting: fields.greeting });
    } catch (err) {
      return NextResponse.json({ ...errorBody(err instanceof Error ? err.message : "Save failed") }, { status: 400 });
    }
    return NextResponse.json({ success: true });
  }

  if (body.source) {
    // Editing an existing source keeps its ref code — that code is already
    // live inside ads and links we can't reach out and change.
    if (body.source.id) {
      try {
        await updateSource(body.source.id, { label: body.source.label, kind: body.source.kind, message: body.source.message });
        // A chosen slug ("ds360"). Handled separately from the fields above
        // because it is the one edit that can be REFUSED — the slug is public
        // and globally unique, so "already taken" is a real answer a person
        // needs to see, not something to swallow into a generic save.
        if (body.source.shortSlug !== undefined) {
          const slug = await setShortSlug(body.source.id, body.source.shortSlug);
          return NextResponse.json({ success: true, shortSlug: slug, short: shortUrl(originFrom(req), slug) });
        }
      } catch (err) {
        return NextResponse.json({ ...errorBody(err instanceof Error ? err.message : "Save failed") }, { status: 400 });
      }
      return NextResponse.json({ success: true });
    }
    const entryPointId = (body.source.entryPointId ?? "").trim();
    const label = (body.source.label ?? "").trim();
    if (!entryPointId) return NextResponse.json({ error: "Pick which WhatsApp number this tracked link should use." }, { status: 400 });
    if (!label) return NextResponse.json({ error: "Add a name for this source (e.g. \"Instagram bio\")." }, { status: 400 });
    try {
      const entryPoints = await listEntryPoints();
      const ep = entryPoints.find(e => e.id === entryPointId);
      if (!ep) return NextResponse.json({ error: "That WhatsApp number no longer exists." }, { status: 404 });
      const source = await createSource({ entryPointId, label, kind: body.source.kind, message: body.source.message });
      const link = trackedLink(ep, source);
      const slug = source.shortSlug ?? await ensureShortSlug(source.id);
      return NextResponse.json({ success: true, source: { ...source, shortSlug: slug, link,
        short: slug ? shortUrl(originFrom(req), slug) : null,
        bridge: bridgeUrl(originFrom(req), source), starter: starterMessage(ep, source),
        qr: link ? await qrDataUrl(link).catch(() => null) : null } });
    } catch (err) {
      return NextResponse.json({ ...errorBody(err instanceof Error ? err.message : "Could not create source") }, { status: 400 });
    }
  }

  return NextResponse.json({ error: "Nothing to save" }, { status: 400 });
});

// DELETE ?entryPointId=... — remove a whole entry point (cascades its sources).
// DELETE ?sourceId=...     — remove a single source.
export const DELETE = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Entry points decide where people's messages land: an admin's call (audit WABA-022).
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can change entry points." }, { status: 403 });
  const { searchParams } = new URL(req.url);
  const entryPointId = searchParams.get("entryPointId");
  const sourceId = searchParams.get("sourceId");
  if (entryPointId) await deleteEntryPoint(entryPointId);
  else if (sourceId) await deleteSource(sourceId);
  else return NextResponse.json({ error: "Missing entryPointId or sourceId" }, { status: 400 });
  return NextResponse.json({ success: true });
});
