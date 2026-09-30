// Build the RNR journey from the brief, in one call.
//
// Seven steps, three audience rules, a send window, a daily cap and an
// enrolment guard. None of those last five can be set from the sequence
// editor today, so hand-building this journey would silently produce a
// different one — every step going to everybody, at any hour, as often as
// the delays allowed.
//
// GET  — what WOULD be built, and what is still missing. Changes nothing.
// POST — build it.

import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import {
  rnrSteps, buildSteps, validateButtons, templateDrafts, rnrSequenceSettings,
  type RnrSeedOptions,
} from "@/lib/rnrseed";
import {
  listSequences, createSequence, updateSequence, setSequenceSteps, getSequenceSteps,
} from "@/lib/sequences";
import { db } from "@/lib/supabase";
import { listChannels } from "@/lib/channels";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

const SEQUENCE_NAME = "RNR follow-up";

function readOptions(body: Record<string, unknown>): RnrSeedOptions {
  const list = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter(x => typeof x === "string" && x.trim()).map(x => (x as string).trim()) : [];
  return {
    channelId: String(body.channelId ?? "").trim(),
    courseAttr: typeof body.courseAttr === "string" ? body.courseAttr : undefined,
    cityAttr: typeof body.cityAttr === "string" ? body.cityAttr : undefined,
    eligibleProgrammes: list(body.eligibleProgrammes),
    centreCities: list(body.centreCities).length ? list(body.centreCities) : undefined,
    sendStartHour: typeof body.sendStartHour === "number" ? body.sendStartHour : undefined,
    sendEndHour: typeof body.sendEndHour === "number" ? body.sendEndHour : undefined,
  };
}

/**
 * What still has to happen before this journey can send anything.
 *
 * Returned rather than assumed, because every one of these fails quietly:
 * an unapproved template is a send error buried in last_error, an unpinned
 * channel sends from the env default, and a missing response field means the
 * CRM workflow never fires.
 */
function outstanding(o: RnrSeedOptions, steps: ReturnType<typeof rnrSteps>): string[] {
  const out: string[] = [];
  out.push(`Get ${steps.length} template(s) approved on this number: ${steps.map(s => s.templateName).join(", ")}`);
  if (!o.eligibleProgrammes?.length) {
    out.push("R+10 (results) is NOT included — nobody has said which programmes carry the ₹6L CTC and 50% refund terms. Supply eligibleProgrammes to add it.");
  }
  if (!o.courseAttr || !o.cityAttr) {
    out.push("courseAttr / cityAttr are guesses at LeadSquared's schema names. Confirm them, or R+10 and R+15 will match nobody.");
  }
  if (!(process.env.LSQ_RNR_RESPONSE_FIELD ?? "").trim()) {
    out.push("LSQ_RNR_RESPONSE_FIELD is not set, so a tap writes no CRM field and the notify-the-owner workflow cannot fire.");
  }
  return out;
}

async function plan(body: Record<string, unknown>) {
  const o = readOptions(body);
  const steps = rnrSteps(o);
  return { o, steps, problems: validateButtons(steps), settings: rnrSequenceSettings(o), todo: outstanding(o, steps) };
}

export const GET = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const url = new URL(req.url);
  const { steps, problems, settings, todo } = await plan({
    channelId: url.searchParams.get("channelId") ?? "",
    courseAttr: url.searchParams.get("courseAttr") ?? undefined,
    cityAttr: url.searchParams.get("cityAttr") ?? undefined,
    eligibleProgrammes: (url.searchParams.get("eligibleProgrammes") ?? "").split(",").filter(Boolean),
  });
  const existing = (await listSequences().catch(() => [])).find(s => s.name === SEQUENCE_NAME);
  return NextResponse.json({
    exists: !!existing,
    settings,
    steps: steps.map(s => ({ day: s.day, template: s.templateName, buttons: s.buttons, audience: s.audience, note: s.note ?? null })),
    templates: templateDrafts(steps),
    problems,
    todo,
  });
});

export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const { o, steps, problems, settings, todo } = await plan(body);
  if (!o.channelId) {
    return NextResponse.json({ error: "Pick the number these go out from — an unpinned journey sends from the env default." }, { status: 400 });
  }
  // A label the router does not know, or one too long to survive intact, is
  // a step whose buttons do nothing forever. Refuse rather than seed it.
  if (problems.length) return NextResponse.json({ error: problems.join(" · "), problems }, { status: 400 });

  try {
    const channel = (await listChannels()).find(c => c.id === o.channelId);
    if (!channel) return NextResponse.json({ error: "That number is not connected." }, { status: 400 });

    const existing = (await listSequences()).find(s => s.name === SEQUENCE_NAME);

    // ── Never rewrite the steps under a lead who is part-way through ──────
    //
    // Enrolments track their position by step INDEX. Re-seeding renumbers
    // the steps, so a lead sitting on index 3 would silently jump to
    // whatever now occupies it — which, if R+10 has just been added, is a
    // different message on a different day.
    if (existing && !body.force) {
      const { data: active } = await db().from("wa_sequence_enrollments")
        .select("id").eq("sequence_id", existing.id).eq("status", "active").limit(1);
      if ((active ?? []).length) {
        return NextResponse.json({
          error: "Leads are part-way through this journey. Re-seeding renumbers the steps and would move them to a different message. Stop the enrolments first, or send force: true if that is what you want.",
        }, { status: 409 });
      }
    }

    let id = existing?.id;
    if (id) {
      await updateSequence(id, settings);
    } else {
      id = (await createSequence(settings)).id;
    }
    await setSequenceSteps(id, buildSteps(steps, settings.platform === "whatsapp" ? "en_US" : "en_US"));

    const saved = await getSequenceSteps(id);
    // setSequenceSteps degrades when 0103 is not applied: the steps save but
    // the audience rules do not, which would send R+5, R+10 and R+15 to
    // everybody. Read them back and say so rather than reporting success.
    const wanted = steps.filter(s => s.audience).length;
    const kept = saved.filter(s => s.audience).length;
    const audienceLost = wanted > 0 && kept < wanted;

    logActivity(await currentUser(), "sequences.seed-rnr", `${steps.length} steps on ${channel.name ?? o.channelId}`);

    return NextResponse.json({
      success: true,
      id,
      created: !existing,
      steps: saved.length,
      audienceRules: kept,
      ...(audienceLost
        ? { warning: `Migration 0103 is not applied: ${wanted - kept} audience rule(s) were NOT saved, so those steps will go to EVERY enrolled lead. Apply 0103 and re-seed before enrolling anybody.` }
        : {}),
      todo,
    });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});
