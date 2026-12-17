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
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";
import { lsqConfigured, lsqLeadFields } from "@/lib/leadsquared";
import { BUSINESS_TZ } from "@/lib/businessclock";
import {
  crmStageResultsReady, getCrmStageResults, isStageEvent, stageEventKey, stageResultLabel, stagesInUse, syncWatchedStages,
  MAX_WATCHED_STAGES, type CrmStageResults,
} from "@/lib/crmstageresults";

export const dynamic = "force-dynamic";

/** The CRM's stage names (ProspectStage options), or null when the CRM can't be read. */
async function crmStages(): Promise<string[] | null> {
  if (!(await lsqConfigured())) return null;
  const fields = await lsqLeadFields();
  return fields?.find(f => f.name === "ProspectStage")?.options ?? null;
}

/** What the chooser says about each counted stage: still learning, or counting since when. */
function stageNote(stage: string, watched: CrmStageResults): string {
  const w = watched.stages.find(x => x.stage === stage);
  if (!w) return "Counts people who move to this stage from the day you pick it.";
  if (!w.readyAt) return "Getting ready: reading who is already on this stage. Counting starts in a few minutes.";
  return `Counting moves since ${new Date(w.readyAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: BUSINESS_TZ() })}.`;
}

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
  const [{ templates, broadcasts }, seen, stages, ready, watched] = await Promise.all([
    readResultSettings(), readSeenEvents(), crmStages().catch(() => null), crmStageResultsReady(), getCrmStageResults(),
  ]);
  // CRM stages are offered only when they can actually be counted (0139 applied).
  const stageChoices = stages && ready
    ? stages.map(s => ({ event: stageEventKey(s), label: stageResultLabel(s), crm: true, note: stageNote(s, watched) }))
    : [];
  return NextResponse.json({
    template: scope.info.templateName,
    choice: resolveResultChoice(scope.info.templateName, scope.key, templates, broadcasts),
    templateEvents: templates[scope.info.templateName] ?? null,
    events: [...seen.filter(e => !isStageEvent(e.key)).map(e => ({ event: e.key, label: humanize(e.key) })), ...stageChoices],
    crm: { connected: stages !== null, ready, watching: watched.stages.length, max: MAX_WATCHED_STAGES },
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
    const events = parseResultEvents(body.events);
    const next = nextResultSettings(cur, { apply, template: scope.info.templateName, scopeKey: scope.key, events });

    // CRM stages: each must be a real stage in this business's CRM, the table
    // that remembers who is already on it must exist, and at most
    // MAX_WATCHED_STAGES may be counted across all templates and broadcasts.
    const watched = await getCrmStageResults();
    const picksStage = events.some(e => isStageEvent(e.event));
    let known = watched.stages.map(w => w.stage);
    if (picksStage) {
      if (!(await crmStageResultsReady())) return NextResponse.json({ error: "Counting CRM stages needs a database update first (migration 0139). Ask whoever runs your Mindbird setup." }, { status: 400 });
      const stages = await crmStages().catch(() => null);
      if (!stages) return NextResponse.json({ error: "Couldn't read your CRM's stages just now. Check LeadSquared is connected, then try again." }, { status: 400 });
      known = [...new Set([...known, ...stages])];
      const unknown = events.filter(e => isStageEvent(e.event) && !known.some(s => stageEventKey(s) === e.event));
      if (unknown.length) return NextResponse.json({ error: "One of those CRM stages no longer exists. Reopen the list and pick again." }, { status: 400 });
    }
    const inUse = stagesInUse(next.templates, next.broadcasts, known);
    if (inUse.length > MAX_WATCHED_STAGES) {
      return NextResponse.json({ error: `You can count up to ${MAX_WATCHED_STAGES} CRM stages across all your broadcasts. Remove one from another template first.` }, { status: 400 });
    }

    if (apply === "template") await setSetting(TEMPLATE_RESULTS_SETTING, next.templates);
    else await setSetting(BROADCAST_RESULTS_SETTING, next.broadcasts);
    if (picksStage || watched.stages.length) await syncWatchedStages(next.templates, next.broadcasts, known);
    const choice = resolveResultChoice(scope.info.templateName, scope.key, next.templates, next.broadcasts);
    logActivity(await currentUser(), "campaign.results", `${apply === "template" ? `template ${scope.info.templateName}` : scope.key}: ${apply === "reset" ? "back to the template" : choice.events.map(e => e.event).join(", ") || "none"}`);
    return NextResponse.json({ choice });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});
