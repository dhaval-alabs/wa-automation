import { NextResponse } from "next/server";
import { featureGate } from "@/lib/featuregate";
import { currentUser, requireAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { setSetting } from "@/lib/store";
import { readSeenEvents } from "@/lib/seenevents";
import { humanize } from "@/lib/rulechoices";
import { chosenResultEvents, parseResultEvents, RESULT_EVENTS_SETTING } from "@/lib/contactevents";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// Which events a broadcast's page counts as its results (contactevents.ts):
// the business's choice, and the events it has received to choose from.
export const GET = scoped(async () => {
  { const gate = await featureGate("broadcast_insights"); if (gate) return gate; }
  const [chosen, seen] = await Promise.all([chosenResultEvents(), readSeenEvents()]);
  return NextResponse.json({ chosen, events: seen.map(e => ({ event: e.key, label: humanize(e.key) })) });
});

// PUT { events: [{ event, label }] } — admins only. An empty list means "every event".
export const PUT = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  { const gate = await featureGate("broadcast_insights"); if (gate) return gate; }
  let body: { events?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const events = parseResultEvents(body.events);
  try {
    await setSetting(RESULT_EVENTS_SETTING, events);
    logActivity(await currentUser(), "campaign.results", events.map(e => e.event).join(", ") || "every event");
    return NextResponse.json({ chosen: events });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});
