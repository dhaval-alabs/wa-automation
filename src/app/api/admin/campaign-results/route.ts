import { NextResponse } from "next/server";
import { featureGate } from "@/lib/featuregate";
import { currentUser, requireAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { setSetting } from "@/lib/store";
import { readSeenEvents } from "@/lib/seenevents";
import { humanize } from "@/lib/rulechoices";
import { scopeFor } from "@/lib/campaignscope";
import {
  nextResultSettings, parseResultEvents, readResultSettings, resolveResultChoice,
  BROADCAST_RESULTS_SETTING, TEMPLATE_RESULTS_SETTING,
} from "@/lib/contactevents";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// What a broadcast counts as its results (contactevents.ts): set for its
// template, or for this broadcast only. The template always comes from the
// campaign on the server (scopeFor reads only this business's campaigns), never
// from the request.

// GET ?campaign=<id or series:key> — the template's results, this broadcast's own
// choice, and the events this business has received to choose from.
export const GET = scoped(async (req: Request) => {
  { const gate = await featureGate("broadcast_insights"); if (gate) return gate; }
  const id = new URL(req.url).searchParams.get("campaign") ?? "";
  const scope = id ? await scopeFor(id).catch(() => null) : null;
  if (!scope) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  const [{ templates, broadcasts }, seen] = await Promise.all([readResultSettings(), readSeenEvents()]);
  return NextResponse.json({
    template: scope.info.templateName,
    choice: resolveResultChoice(scope.info.templateName, scope.key, templates, broadcasts),
    templateEvents: templates[scope.info.templateName] ?? null,
    events: seen.map(e => ({ event: e.key, label: humanize(e.key) })),
  });
});

// PUT { campaign, apply: "template" | "broadcast" | "reset", events } — admins only.
export const PUT = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  { const gate = await featureGate("broadcast_insights"); if (gate) return gate; }
  let body: { campaign?: unknown; apply?: unknown; events?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const apply = body.apply === "template" || body.apply === "broadcast" || body.apply === "reset" ? body.apply : null;
  if (!apply) return NextResponse.json({ error: "Say where these results apply: the template, this broadcast, or back to the template." }, { status: 400 });
  const scope = typeof body.campaign === "string" && body.campaign ? await scopeFor(body.campaign).catch(() => null) : null;
  if (!scope) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  try {
    const cur = await readResultSettings();
    const next = nextResultSettings(cur, { apply, template: scope.info.templateName, scopeKey: scope.key, events: parseResultEvents(body.events) });
    if (apply === "template") await setSetting(TEMPLATE_RESULTS_SETTING, next.templates);
    else await setSetting(BROADCAST_RESULTS_SETTING, next.broadcasts);
    const choice = resolveResultChoice(scope.info.templateName, scope.key, next.templates, next.broadcasts);
    logActivity(await currentUser(), "campaign.results", `${apply === "template" ? `template ${scope.info.templateName}` : scope.key}: ${apply === "reset" ? "back to the template" : choice.events.map(e => e.event).join(", ") || "none"}`);
    return NextResponse.json({ choice });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});
