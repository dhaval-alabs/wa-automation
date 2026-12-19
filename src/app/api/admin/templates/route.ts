import { NextResponse } from "next/server";
import { fetchTemplates, createTemplate, editTemplate, deleteTemplate, EDITABLE_TEMPLATE_STATUSES, type CreateTemplateInput, type TemplateButton } from "@/lib/whatsapp";
import { credsFor } from "@/lib/channels";
import { viewNumber } from "@/lib/numberview";
import { numberState } from "@/lib/numberstate";
import { adoptTemplates } from "@/lib/templateguard";
import { setTemplateMeta, getTrackedUrls, siteUrl, trackingOrigin, type TrackedUrl } from "@/lib/links";
import { currentUser } from "@/lib/auth";
import { templateManager, templateNumberRefusal, NOT_A_MANAGER } from "@/lib/templateaccess";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";
import { errorBody, plainError } from "@/lib/plainerror";
import { isPersonalTarget, prefillOf, PREFILL_MAX } from "@/lib/personalchat";
import { loadPersonalLines } from "@/lib/personallines";

export const dynamic = "force-dynamic";

// GET ?channelId=… — templates live on the WABA, so each channel can differ.
// With the list comes whether the number can send at all (numberstate.ts): an
// empty list from a number that isn't connected is not "no templates".
export const GET = scoped(async (req: Request) => {
  const channelId = new URL(req.url).searchParams.get("channelId");
  // No number named → this business's own (numberview.ts); only the company
  // falls back to the deployment's number. Another business's id → nothing.
  const channel = await viewNumber(channelId);
  const state = {
    number: channel ? await numberState(channel).catch(() => null) : null,
  };
  try {
    return NextResponse.json({ templates: await fetchTemplates(channel), ...state });
  } catch (err) {
    // Degrade gracefully — missing/invalid Meta creds shouldn't 500 the UI.
    // Return an empty list plus a notice so the Broadcast tab still renders.
    const message = err instanceof Error ? err.message : String(err);
    // Plain words: the raw text can name the portal's own settings (META_WA_*).
    return NextResponse.json({ templates: [], notice: plainError(`Could not load templates: ${message}`), ...state });
  }
});

// POST — create + submit a template to Meta for approval.
// Body: { name, language, category, bodyText, footerText?, exampleValues?,
//         headerType?, headerText?, headerExample?, headerHandle?,   ← media headers
//         buttons?, carouselCards?,                                   ← CTAs / carousel
//         clickTracking? }   ← wrap URL buttons in {SITE}/r/<code> tracked links
// A "Personal chat" button arrives as a URL button whose url is the message to
// type, behind "personal-chat:" (personalchat.ts). It is always tracked: the
// tap has to come back here to find whose WhatsApp to open.
export const POST = scoped(async (req: Request) => {
  // A template written here can be approved by Meta and then sent, unattended,
  // to any number a broadcast targets. Admins on any number; the template teams
  // (teams.ts, the ops team) only on their own team's numbers (templateaccess.ts).
  const manager = await templateManager();
  if (!manager) return NextResponse.json({ error: NOT_A_MANAGER }, { status: 403 });
  let body: CreateTemplateInput & { clickTracking?: boolean; channelId?: string | null };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.name?.trim() || !body.bodyText?.trim()) return NextResponse.json({ error: "name and bodyText are required" }, { status: 400 });
  { const no = await templateNumberRefusal(manager, body.channelId); if (no) return NextResponse.json({ error: no }, { status: 403 }); }

  const channel = await credsFor(body.channelId);
  const name = body.name.trim().toLowerCase();
  let buttons: TemplateButton[] | undefined = body.buttons;

  // Click tracking — rewrite each URL button to a dynamic tracked link. The
  // original targets are stored in wa_template_meta; sendCampaign mints a
  // unique /r/<code> per recipient and passes it as the button's URL suffix.
  const trackedUrls: TrackedUrl[] = [];
  const isPersonal = (b: TemplateButton) => b.type === "URL" && isPersonalTarget(b.url?.trim());
  const personal = (buttons ?? []).filter(isPersonal);
  if (personal.length) {
    if (personal.some(b => b.type === "URL" && prefillOf(b.url.trim()).length > PREFILL_MAX)) {
      return NextResponse.json({ error: `The message the Personal chat button types is too long. Keep it under ${PREFILL_MAX} characters.` }, { status: 400 });
    }
    // With no sales line linked, every tap would land on the website.
    const lines = await loadPersonalLines().catch(() => []);
    if (!lines.some(l => l.team === "sales")) {
      return NextResponse.json({ error: "Link your team's personal lines first, in Settings → Numbers → Personal chat. Until a sales team member's line is linked, the button would only open your website." }, { status: 400 });
    }
  }
  if ((body.clickTracking || personal.length) && buttons?.length) {
    // Meta approves the button URL once and it can't be edited afterwards, so a
    // dead origin would permanently ship a broken link to every recipient.
    // Prefer the configured site URL, fall back to the host this request came
    // from, and only refuse when neither is a real public address.
    const reqOrigin = (() => {
      const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
      return host ? `${req.headers.get("x-forwarded-proto") || "https"}://${host}` : null;
    })();
    const site = trackingOrigin(reqOrigin);
    if (!site) {
      return NextResponse.json({ error: `Click tracking can't be enabled: no real public URL available (NEXT_PUBLIC_SITE_URL is "${siteUrl()}"). Meta bakes the tracked link into the approved template permanently, so set NEXT_PUBLIC_SITE_URL to your live domain, then resubmit.` }, { status: 400 });
    }
    buttons = buttons.map((b, i) => {
      if (b.type !== "URL" || !b.url.trim() || /\{\{1\}\}/.test(b.url)) return b;
      // Click tracking off: only a Personal chat button is tracked.
      if (!body.clickTracking && !isPersonal(b)) return b;
      trackedUrls.push({ index: i, url: b.url.trim() });
      return { ...b, url: `${site}/r/{{1}}`, example: `${site}/r/sample01` };
    });
    if (trackedUrls.length) {
      // Store config BEFORE submitting — if this fails (migration 0011 not
      // applied), better to reject now than approve a template whose sends
      // would point at codes nobody can mint.
      try { await setTemplateMeta(name, { clickTracking: true, trackedUrls }); }
      catch (err) {
        return NextResponse.json({ error: `Click tracking needs migration 0011 (wa_template_meta): ${err instanceof Error ? err.message : err}` }, { status: 500 });
      }
    }
  }

  const r = await createTemplate({
    name,
    language: body.language?.trim() || "en_US",
    category: body.category ?? "MARKETING",
    headerType: body.headerType ?? "NONE",
    headerText: body.headerText,
    headerExample: body.headerExample,
    headerHandle: body.headerHandle,
    bodyText: body.bodyText,
    footerText: body.footerText,
    exampleValues: body.exampleValues,
    buttons,
    carouselCards: body.carouselCards,
  }, channel);
  if (r.error) {
    // Roll back the meta row so a failed submission doesn't leave tracking armed.
    if (trackedUrls.length) await setTemplateMeta(name, { clickTracking: false, trackedUrls: [] }).catch(() => undefined);
    return NextResponse.json({ ...errorBody(r.error) }, { status: 502 });
  }
  // Fold our own template into the tamper baseline, or the health sweep would
  // report this deliberate creation as an intrusion within the hour.
  await adoptTemplates(channel?.wabaId ?? "", [name]).catch(() => undefined);
  logActivity(await currentUser(), "template.create", `${name} (${r.status ?? "PENDING"})`);
  return NextResponse.json({ success: true, id: r.id, status: r.status, clickTracking: trackedUrls.length > 0 });
});

// A link button that already carries a tracked /r/{{1}} link (click tracking
// was on when it was created).
const isTrackedLink = (b: TemplateButton) => b.type === "URL" && /\/r\/\{\{1\}\}$/.test(b.url.trim());

// PATCH — edit an existing template in place. Body: { id, channelId?,
// category?, bodyText, footerText?, exampleValues?, header…, buttons?,
// carouselCards? } — the same fields as POST, minus name and language, which
// Meta never lets change.
//
// The template is looked up on the number's own WABA rather than trusted from
// the request: its name, language and status come from Meta, so an edit can't
// rename anything or reach a template on another account.
export const PATCH = scoped(async (req: Request) => {
  const manager = await templateManager();
  if (!manager) return NextResponse.json({ error: NOT_A_MANAGER }, { status: 403 });
  let body: Omit<CreateTemplateInput, "name" | "language" | "category"> & { id?: string; channelId?: string | null; category?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  { const no = await templateNumberRefusal(manager, body.channelId); if (no) return NextResponse.json({ error: no }, { status: 403 }); }
  if (!body.id || !/^\d+$/.test(body.id)) return NextResponse.json({ error: "id required" }, { status: 400 });
  if (!body.bodyText?.trim()) return NextResponse.json({ error: "bodyText is required" }, { status: 400 });

  // The button's meaning lives in wa_template_meta, written when a template is
  // created; an edit can't add one, and Meta would refuse the bare address.
  if ((body.buttons ?? []).some(b => b.type === "URL" && isPersonalTarget(b.url?.trim()))) {
    return NextResponse.json({ error: "A Personal chat button can only be added to a new template. Duplicate this one and add it there." }, { status: 400 });
  }

  const channel = await credsFor(body.channelId);
  let current;
  try {
    current = (await fetchTemplates(channel)).find(t => t.id === body.id);
  } catch (err) {
    return NextResponse.json({ ...errorBody(`Could not load templates: ${err instanceof Error ? err.message : err}`) }, { status: 502 });
  }
  if (!current) return NextResponse.json({ error: "That template isn't on this number's WhatsApp account any more — refresh the list." }, { status: 404 });
  if (!EDITABLE_TEMPLATE_STATUSES.includes(current.status)) {
    return NextResponse.json({ error: `Meta only allows editing an approved, rejected or paused template. This one is ${current.status.toLowerCase()} — wait for Meta's decision.` }, { status: 409 });
  }

  // Click tracking maps each tracked button by its POSITION to the real URL
  // (wa_template_meta). Moving, adding or removing a tracked button would send
  // every click to the wrong page, so an edit must leave them where they are.
  const tracked = await getTrackedUrls(current.name);
  const trackedNow = (body.buttons ?? []).flatMap((b, i) => (isTrackedLink(b) ? [i] : []));
  if (tracked.length && tracked.map(t => t.index).join(",") !== trackedNow.join(",")) {
    return NextResponse.json({ error: "This template has click-tracked link buttons. Keep them in the same place, or duplicate the template to change them." }, { status: 400 });
  }

  // Category can change only while the template is not approved (Meta's rule).
  const category = body.category && body.category !== current.category && current.status !== "APPROVED" ? body.category : undefined;
  const r = await editTemplate(current.id!, {
    ...body,
    name: current.name, language: current.language,
    category: current.category as CreateTemplateInput["category"],
  }, { category }, channel);
  if (!r.success) return NextResponse.json({ ...errorBody(r.error) }, { status: 502 });
  logActivity(await currentUser(), "template.edit", `${current.name} (${current.language}, was ${current.status})`);
  return NextResponse.json({ success: true, name: current.name, wasStatus: current.status });
});

// DELETE — remove a template by name. Body: { name, channelId? }
export const DELETE = scoped(async (req: Request) => {
  const manager = await templateManager();
  if (!manager) return NextResponse.json({ error: NOT_A_MANAGER }, { status: 403 });
  let body: { name?: string; channelId?: string | null };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.name?.trim()) return NextResponse.json({ error: "name required" }, { status: 400 });
  { const no = await templateNumberRefusal(manager, body.channelId); if (no) return NextResponse.json({ error: no }, { status: 403 }); }
  const r = await deleteTemplate(body.name.trim(), await credsFor(body.channelId));
  if (!r.success) return NextResponse.json({ ...errorBody(r.error) }, { status: 502 });
  logActivity(await currentUser(), "template.delete", body.name.trim());
  return NextResponse.json({ success: true });
});
