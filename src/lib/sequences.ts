// Sequences (drip) — timed, multi-step automations. The backbone for follow-up
// nurture AND cart recovery AND post-purchase. Enrollment is created by any
// event (keyword, opt-in, story_reply, tag, cart_abandoned…); the cron advances
// due enrollments through the steps.
//
// Compliance: Instagram steps only send inside the 24h window (instagram.ts
// enforces it). WhatsApp steps outside the window must use an approved template
// (action.type = 'template'); session text/media only land inside the window.

import { db } from "./supabase";
import { getChannel } from "./channels";
import { sendText, sendTemplateSingle, sendMedia } from "./whatsapp";
import { sendIgMessage, within24hWindow } from "./instagram";
import { withinSendWindow, nextWindowOpening, shouldStopForReply, hasWindow } from "./seqwindow";
import { getConversationByPhone } from "./store";
import { pushWaActivity } from "./leadsquared";
import { leadLane, laneAllows, isLane, isAidaStage, type Lane, type AidaStage } from "./lanes";

export type SequenceTriggerKind =
  | "manual" | "keyword" | "tag_added" | "opt_in" | "story_reply"
  | "comment" | "cart_abandoned" | "order_placed" | "ad_referral" | "inactivity";

export interface SequenceStepAction {
  type: "text" | "template" | "media";
  text?: string;
  templateName?: string; languageCode?: string; params?: string[];
  mediaKind?: "image" | "video" | "document" | "audio"; url?: string; caption?: string;
}
export interface SequenceStep { id: string; stepIndex: number; delayMinutes: number; action: SequenceStepAction }
export interface Sequence {
  id: string; name: string; channelId: string | null;
  platform: "whatsapp" | "instagram"; triggerKind: SequenceTriggerKind;
  triggerValue: string | null; active: boolean;
  // 0100. Null means unfiled — the journey predates the lanes and no lane
  // check is applied to it, so shipping this could not switch off a working
  // automation.
  team: Lane | null;
  aidaStage: AidaStage | null;
  // 0101. Stop the journey the moment the lead replies, taps a button, or a
  // human takes the conversation. Defaults true — a nurture that talks over a
  // live conversation is the worst thing this engine can do.
  stopOnReply: boolean;
  // 0101. Half-open local-hour window [start, end). Null/null = send at any
  // hour, which is how every sequence behaved before 0101.
  sendStartHour: number | null;
  sendEndHour: number | null;
}

function mapSeq(r: Record<string, unknown>): Sequence {
  return {
    id: r.id as string, name: r.name as string, channelId: (r.channel_id as string | null) ?? null,
    platform: (r.platform as Sequence["platform"]) ?? "whatsapp",
    triggerKind: (r.trigger_kind as SequenceTriggerKind) ?? "manual",
    triggerValue: (r.trigger_value as string | null) ?? null, active: (r.active as boolean) ?? true,
    // Narrowed rather than cast: the column accepts ops and api for consistency
    // with 0073, and neither runs a funnel, so they read here as unfiled.
    team: isLane(r.team) ? r.team : null,
    aidaStage: isAidaStage(r.aida_stage) ? r.aida_stage : null,
    // Absent column (0101 not applied yet) reads as the pre-0101 behaviour:
    // inactivity-only stopping, and no send window. `!== false` rather than a
    // truthiness check so an explicit false survives and a missing column does
    // not silently disable the rule everything now depends on.
    stopOnReply: (r.stop_on_reply as boolean | undefined) !== false,
    sendStartHour: typeof r.send_start_hour === "number" ? r.send_start_hour : null,
    sendEndHour: typeof r.send_end_hour === "number" ? r.send_end_hour : null,
  };
}

// ── CRUD ──────────────────────────────────────────────────────────────────────
export async function listSequences(): Promise<Sequence[]> {
  const { data } = await db().from("wa_sequences").select("*").order("created_at", { ascending: false });
  return (data ?? []).map(r => mapSeq(r as Record<string, unknown>));
}

export async function getSequence(id: string): Promise<Sequence | null> {
  const { data } = await db().from("wa_sequences").select("*").eq("id", id).maybeSingle();
  return data ? mapSeq(data as Record<string, unknown>) : null;
}

// A deploy can land before its migration does — 0092 onwards are still
// pending as this ships. Writing a column that does not exist yet fails the
// whole statement, so saving ANY sequence would break until somebody ran 0100.
// Same ladder as team.ts uses for reads, for the same reason: drop the newest
// columns and try again, because the absent ones are always the newest.
const missingColumn = (e: { code?: string } | null | undefined): boolean =>
  e?.code === "42703" || e?.code === "PGRST204";

export async function createSequence(p: { name: string; channelId?: string | null; platform?: "whatsapp" | "instagram"; triggerKind?: SequenceTriggerKind; triggerValue?: string | null; team?: Lane | null; aidaStage?: AidaStage | null; stopOnReply?: boolean; sendStartHour?: number | null; sendEndHour?: number | null }): Promise<Sequence> {
  const base = {
    name: p.name.trim(), channel_id: p.channelId ?? null, platform: p.platform ?? "whatsapp",
    trigger_kind: p.triggerKind ?? "manual", trigger_value: p.triggerValue ?? null,
  };
  const withLanes = { ...base, team: p.team ?? null, aida_stage: p.aidaStage ?? null };
  const withRules = {
    ...withLanes,
    stop_on_reply: p.stopOnReply ?? true,
    send_start_hour: p.sendStartHour ?? null,
    send_end_hour: p.sendEndHour ?? null,
  };

  // Newest columns first, then shed them one migration at a time. 0101 can
  // land before 0100 is applied, so the rungs are independent rather than
  // nested assumptions about which migration ran.
  let { data, error } = await db().from("wa_sequences").insert(withRules).select().single();
  if (missingColumn(error)) {
    ({ data, error } = await db().from("wa_sequences").insert(withLanes).select().single());
  }
  if (missingColumn(error)) {
    // 0100 not applied either. The journey is created unfiled, which is exactly
    // how every sequence behaved before the lanes existed.
    ({ data, error } = await db().from("wa_sequences").insert(base).select().single());
  }
  if (error) throw error;
  return mapSeq(data as Record<string, unknown>);
}

export async function updateSequence(id: string, p: Partial<{ name: string; channelId: string | null; platform: "whatsapp" | "instagram"; triggerKind: SequenceTriggerKind; triggerValue: string | null; active: boolean; team: Lane | null; aidaStage: AidaStage | null; stopOnReply: boolean; sendStartHour: number | null; sendEndHour: number | null }>): Promise<void> {
  const row: Record<string, unknown> = {};
  if (p.name !== undefined) row.name = p.name.trim();
  if (p.channelId !== undefined) row.channel_id = p.channelId;
  if (p.platform !== undefined) row.platform = p.platform;
  if (p.triggerKind !== undefined) row.trigger_kind = p.triggerKind;
  if (p.triggerValue !== undefined) row.trigger_value = p.triggerValue;
  if (p.active !== undefined) row.active = p.active;
  if (p.team !== undefined) row.team = p.team;
  if (p.aidaStage !== undefined) row.aida_stage = p.aidaStage;
  if (p.stopOnReply !== undefined) row.stop_on_reply = p.stopOnReply;
  if (p.sendStartHour !== undefined) row.send_start_hour = p.sendStartHour;
  if (p.sendEndHour !== undefined) row.send_end_hour = p.sendEndHour;
  if (!Object.keys(row).length) return;
  let { error } = await db().from("wa_sequences").update(row).eq("id", id);
  if (missingColumn(error)) {
    // Shed one migration's columns at a time, newest first.
    //
    // A rung is only worth attempting when shedding actually REMOVED
    // something. Retrying an identical payload fails identically, and an edit
    // that carried only a lane would otherwise pay for the same rejected write
    // twice before reaching the rung that helps.
    const { stop_on_reply: _s, send_start_hour: _ss, send_end_hour: _se, ...r1 } = row;
    if (!Object.keys(r1).length) return;                  // nothing left to save
    if (Object.keys(r1).length < Object.keys(row).length) {
      ({ error } = await db().from("wa_sequences").update(r1).eq("id", id));
    }
    if (missingColumn(error)) {
      // 0100 not applied either.
      const { team: _t, aida_stage: _a, ...rest } = r1;
      if (!Object.keys(rest).length) return;
      if (Object.keys(rest).length < Object.keys(r1).length) {
        ({ error } = await db().from("wa_sequences").update(rest).eq("id", id));
      }
    }
  }
  if (error) throw error;
}

export async function deleteSequence(id: string): Promise<void> {
  await db().from("wa_sequences").delete().eq("id", id);   // steps + enrollments cascade
}

export async function setSequenceSteps(sequenceId: string, steps: { delayMinutes: number; action: SequenceStepAction }[]): Promise<void> {
  await db().from("wa_sequence_steps").delete().eq("sequence_id", sequenceId);
  if (!steps.length) return;
  const rows = steps.map((s, i) => ({ sequence_id: sequenceId, step_index: i, delay_minutes: Math.max(0, Math.round(s.delayMinutes)), action: s.action }));
  const { error } = await db().from("wa_sequence_steps").insert(rows);
  if (error) throw error;
}

export async function getSequenceSteps(sequenceId: string): Promise<SequenceStep[]> {
  const { data } = await db().from("wa_sequence_steps").select("*").eq("sequence_id", sequenceId).order("step_index");
  return (data ?? []).map(r => ({
    id: r.id as string, stepIndex: r.step_index as number, delayMinutes: (r.delay_minutes as number) ?? 0,
    action: (r.action as SequenceStepAction) ?? { type: "text" },
  }));
}

// Resolve the active sequence bound to an event (keyword/story_reply/etc).
export async function getSequenceByTrigger(kind: SequenceTriggerKind, value?: string | null): Promise<Sequence | null> {
  let q = db().from("wa_sequences").select("*").eq("trigger_kind", kind).eq("active", true);
  if (value) q = q.eq("trigger_value", value);
  const { data } = await q.order("created_at", { ascending: false }).limit(1).maybeSingle();
  return data ? mapSeq(data as Record<string, unknown>) : null;
}

// Match an active keyword-triggered sequence to inbound text (case-insensitive,
// trimmed, platform-scoped). The inbound webhooks call this: when a contact
// sends the exact trigger word we enroll them and let the drip drive the chat.
export async function matchKeywordSequence(platform: "whatsapp" | "instagram", text: string): Promise<Sequence | null> {
  const v = (text ?? "").trim().toLowerCase();
  if (!v) return null;
  const { data } = await db().from("wa_sequences").select("*")
    .eq("trigger_kind", "keyword").eq("active", true).eq("platform", platform)
    .order("created_at", { ascending: false });
  const row = (data ?? []).find(r => ((r.trigger_value as string) ?? "").trim().toLowerCase() === v);
  return row ? mapSeq(row as Record<string, unknown>) : null;
}

// ── Enrollment ──────────────────────────────────────────────────────────────
export interface EnrolResult { enrolled: boolean; reason?: string }

/**
 * Put a contact into a journey.
 *
 * Refuses when the lead is in the other lane. Marketing journeys speak to
 * strangers at scale; sales journeys speak as the counsellor who owns the
 * lead. Sending either to the other lane's audience is the mistake the whole
 * split exists to prevent, and it has to be refused HERE rather than at each
 * of the eleven places that enrol somebody — a rule enforced per call site is
 * a rule that is missing from the twelfth.
 *
 * Checked at enrolment rather than at send: a send-time check would leave the
 * enrolment in the queue quietly accumulating skipped steps, which reads on
 * the monitor as a broken sequence rather than as a lead who moved on.
 *
 * Unfiled sequences (no team) enrol anybody, so shipping the lanes could not
 * switch off an automation that was working the day before.
 */
export async function enroll(
  sequenceId: string,
  p: { phone: string; platform?: "whatsapp" | "instagram"; conversationId?: string | null; restart?: boolean },
): Promise<EnrolResult> {
  const steps = await getSequenceSteps(sequenceId);
  if (!steps.length) return { enrolled: false, reason: "the sequence has no steps" };

  // ── Never silently restart a journey somebody already finished ──────────
  //
  // The write below is an upsert on (sequence_id, phone), so without this a
  // second enrolment resets current_step to 0 and status to active. That is
  // right for a genuinely repeatable trigger — a cart abandoned twice is two
  // abandonments — and badly wrong for a stage-driven nurture.
  //
  // LeadSquared fires a webhook on EVERY stage change and remembers no
  // earlier state. So a lead who reaches Not Reachable, gets the four-week
  // drip, is finally contacted, goes quiet again and is moved back to Not
  // Reachable would be sent the entire sequence a second time, opening with
  // "greetings from AnalytixLabs" to somebody who has had it already.
  //
  // Worse: `stopped` is the status a REPLY sets. Resurrecting that row means
  // a lead who answered, was handed to a counsellor and stopped receiving
  // messages starts receiving them again the next time their stage moves —
  // which is the exact failure the reply-stop exists to prevent.
  //
  // So a finished or stopped enrolment stays finished unless the caller says
  // otherwise. `restart: true` is for triggers that genuinely recur.
  if (!p.restart) {
    const { data: prior } = await db().from("wa_sequence_enrollments")
      .select("status").eq("sequence_id", sequenceId).eq("phone", p.phone).limit(1);
    const existing = (prior ?? [])[0] as { status?: string } | undefined;
    if (existing && existing.status !== "active") {
      return { enrolled: false, reason: `this lead has already been through "${(await getSequence(sequenceId))?.name ?? "this journey"}" (${existing.status})` };
    }
  }

  const seq = await getSequence(sequenceId);
  if (seq?.team) {
    const lane = await leadLane(p.phone);
    if (!laneAllows(seq.team, lane)) {
      return { enrolled: false, reason: `"${seq.name}" is a ${seq.team} journey and this lead is in the ${lane} lane` };
    }
  }

  const firstDelayMs = Math.max(0, steps[0].delayMinutes) * 60_000;
  const nextRun = new Date(Date.now() + firstDelayMs).toISOString();
  await db().from("wa_sequence_enrollments").upsert({
    sequence_id: sequenceId, phone: p.phone, platform: p.platform ?? "whatsapp",
    conversation_id: p.conversationId ?? null, current_step: 0, status: "active",
    next_run_at: nextRun, updated_at: new Date().toISOString(),
  }, { onConflict: "sequence_id,phone" });
  return { enrolled: true };
}

/**
 * Stop every MARKETING journey this contact is part-way through.
 *
 * Called when LeadSquared reports that a counsellor now owns the lead. Not a
 * handover — a stop. Somebody is talking to them personally, and a mass
 * nurture arriving alongside that conversation is what makes automation feel
 * cheap.
 *
 * Sales journeys are deliberately left running: being reassigned from one
 * counsellor to another is a change of owner, not a reason to abandon the
 * nurture the lead is already receiving.
 */
export async function stopMarketingEnrollments(phone: string): Promise<number> {
  const { data } = await db().from("wa_sequences").select("id").eq("team", "marketing");
  const ids = ((data ?? []) as { id: string }[]).map(r => r.id);
  if (!ids.length) return 0;
  const { data: stopped } = await db().from("wa_sequence_enrollments")
    .update({ status: "stopped", updated_at: new Date().toISOString() })
    .eq("phone", phone).eq("status", "active").in("sequence_id", ids)
    .select("id");
  return ((stopped ?? []) as unknown[]).length;
}

export async function stopEnrollment(sequenceId: string, phone: string): Promise<void> {
  await db().from("wa_sequence_enrollments").update({ status: "stopped", updated_at: new Date().toISOString() })
    .eq("sequence_id", sequenceId).eq("phone", phone);
}

/**
 * Stop every ACTIVE journey this person is on, whichever sequence it belongs
 * to, and say how many there were.
 *
 * The drain loop's own reply check (stopOnReply) already stops a journey when
 * it next comes due — but "next due" can be five days away, and in the
 * meantime the portal believes the lead is still being nurtured. This is the
 * immediate version, called the moment an inbound arrives, so a counsellor
 * opening the lead sees a stopped journey rather than one that will stop
 * eventually.
 *
 * Scoped to `active` so a replayed webhook cannot resurrect and re-stop a
 * completed journey, and the returned count stays truthful on a retry: the
 * second delivery reports 0, which is exactly what happened.
 */
export async function stopAllEnrollments(phone: string): Promise<number> {
  const { data } = await db().from("wa_sequence_enrollments")
    .update({ status: "stopped", updated_at: new Date().toISOString() })
    .eq("phone", phone).eq("status", "active")
    .select("id");
  return data?.length ?? 0;
}

// Is this contact currently being driven by a drip? Used to suppress the welcome
// + AI auto-reply while a sequence owns the conversation, so they don't collide
// (the drip drives until it completes/stops, then the AI resumes).
export async function hasActiveEnrollment(phone: string): Promise<boolean> {
  if (!phone) return false;
  const { data } = await db().from("wa_sequence_enrollments").select("id").eq("phone", phone).eq("status", "active").limit(1);
  return (data?.length ?? 0) > 0;
}

// Like hasActiveEnrollment, but EXCLUDES inactivity re-engagement nudges. A
// returning lead who is mid-nudge must still get an immediate AI reply (the nudge
// is then stopped by the next drain via the reply guard) — only a "real" drip
// (keyword/cart/etc.) should own the thread and suppress the AI.
export async function hasActiveDripEnrollment(phone: string): Promise<boolean> {
  if (!phone) return false;
  const { data } = await db().from("wa_sequence_enrollments").select("sequence_id").eq("phone", phone).eq("status", "active");
  const ids = [...new Set((data ?? []).map(r => (r as Record<string, unknown>).sequence_id as string))];
  if (!ids.length) return false;
  const { data: seqs } = await db().from("wa_sequences").select("id").in("id", ids).neq("trigger_kind", "inactivity");
  return (seqs?.length ?? 0) > 0;
}

// Recent enrollments (joined with the sequence name) for the admin monitor — so
// you can SEE who's in a drip, what step they're on, when the next step fires,
// and any send error. The visibility that makes "is it working?" answerable.
export interface EnrollmentRow {
  id: string; sequenceId: string; sequenceName: string; phone: string; platform: string;
  currentStep: number; status: string; nextRunAt: string | null; lastError: string | null;
  updatedAt: string | null; createdAt: string | null;
}
export async function listRecentEnrollments(limit = 100): Promise<EnrollmentRow[]> {
  const { data } = await db().from("wa_sequence_enrollments").select("*").order("updated_at", { ascending: false }).limit(limit);
  const rows = (data ?? []) as Record<string, unknown>[];
  const ids = [...new Set(rows.map(r => r.sequence_id as string))];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data: sd } = await db().from("wa_sequences").select("id,name").in("id", ids);
    for (const s of (sd ?? []) as Record<string, unknown>[]) names.set(s.id as string, s.name as string);
  }
  return rows.map(r => ({
    id: r.id as string, sequenceId: r.sequence_id as string, sequenceName: names.get(r.sequence_id as string) ?? "—",
    phone: r.phone as string, platform: (r.platform as string) ?? "whatsapp",
    currentStep: (r.current_step as number) ?? 0, status: (r.status as string) ?? "active",
    nextRunAt: (r.next_run_at as string | null) ?? null, lastError: (r.last_error as string | null) ?? null,
    updatedAt: (r.updated_at as string | null) ?? null, createdAt: (r.created_at as string | null) ?? null,
  }));
}

// ── Execution ─────────────────────────────────────────────────────────────────
async function executeStep(seq: Sequence, enr: Record<string, unknown>, step: SequenceStep): Promise<{ ok: boolean; error?: string }> {
  const channel = seq.channelId ? (await getChannel(seq.channelId)) ?? undefined : undefined;
  const phone = enr.phone as string;
  const a = step.action;

  if ((enr.platform as string) === "instagram") {
    if (!channel?.igUserId) return { ok: false, error: "Instagram channel missing" };
    if (a.type !== "text" || !a.text) return { ok: true };   // IG drip supports text only
    const conv = await getConversationByPhone(phone);
    const r = await sendIgMessage({ igUserId: channel.igUserId, token: channel.token }, phone, a.text, { lastInboundAt: conv?.lastInboundAt ?? null });
    return { ok: r.ok, error: r.error };
  }

  // WhatsApp — channel (Channel) is assignable to ChannelCreds; undefined → env default.
  // Templates are always allowed (Meta-approved, no window). Free-form text/media
  // may only be sent INSIDE the 24h customer-service window — sequences are
  // time-delayed and routinely fire after it closes (the inactivity 24h nudge
  // especially), so we gate exactly like flowengine/assistant or we risk a
  // closed-window send (a top Meta ban trigger).
  if (a.type === "template" && a.templateName) { const r = await sendTemplateSingle(phone, a.templateName, a.languageCode ?? "en_US", a.params ?? [], channel); return { ok: !r.error, error: r.error }; }
  if (a.type === "text" || a.type === "media") {
    const conv = await getConversationByPhone(phone);
    if (!within24hWindow(conv?.lastInboundAt ?? null)) {
      // Skip (don't fail) so the sequence keeps advancing; record why for the UI.
      return { ok: false, error: "Skipped: outside 24h window — use an approved template for this step" };
    }
    if (a.type === "text" && a.text) { const r = await sendText(phone, a.text, channel); return { ok: !r.error, error: r.error }; }
    if (a.type === "media" && a.url) { const r = await sendMedia(phone, a.mediaKind ?? "image", a.url, a.caption, channel); return { ok: !r.error, error: r.error }; }
  }
  return { ok: true };   // empty/unknown step → no-op, just advance
}

// Drain due enrollments — called by the cron. Advances each one step; failures
// are recorded but still advance (so a bad step never wedges the sequence).
export async function drainSequences(max = 100): Promise<number> {
  const now = new Date().toISOString();
  const { data } = await db().from("wa_sequence_enrollments")
    .select("*").eq("status", "active").lte("next_run_at", now).order("next_run_at").limit(max);

  let processed = 0;
  for (const enr of (data ?? []) as Record<string, unknown>[]) {
    try {
      const seq = await getSequence(enr.sequence_id as string);
      if (!seq || !seq.active) { await db().from("wa_sequence_enrollments").update({ status: "stopped" }).eq("id", enr.id as string); continue; }
      // ── Stop the moment the lead comes back ──────────────────────────────
      //
      // This used to run for `inactivity` journeys only, on the reasoning that
      // other kinds "run to completion as designed". That reasoning does not
      // survive a nurture: a lead taps "Yes, call me now" on day 2, a
      // counsellor rings them, and the drip carries on delivering "Not sure
      // yet? See how we teach first" on day 5 into a live conversation.
      //
      // 0101 made it a property of the journey instead of a property of its
      // trigger, defaulting true. An inactivity sequence is unaffected — it
      // now takes the same path by setting rather than by special case.
      if (seq.stopOnReply) {
        const conv = await getConversationByPhone(enr.phone as string).catch(() => null);
        if (shouldStopForReply(conv, enr.updated_at as string | null)) {
          await db().from("wa_sequence_enrollments").update({ status: "stopped", updated_at: new Date().toISOString() }).eq("id", enr.id as string);
          continue;
        }
      }

      // ── Hold until the sending window opens ──────────────────────────────
      //
      // Steps fire on elapsed delay alone, so a lead marked Not Reachable at
      // 23:10 was greeted at 23:10 the next night. DEFERRED rather than
      // skipped: the step keeps its turn and takes it at the next opening,
      // because a nurture message nobody sent is a lead nobody contacted and
      // nothing in the UI would ever show it.
      //
      // Checked before the claim, so a deferral costs one cheap write and
      // never burns the step's lease.
      const win = { startHour: seq.sendStartHour, endHour: seq.sendEndHour };
      if (hasWindow(win) && !withinSendWindow(win, new Date())) {
        await db().from("wa_sequence_enrollments")
          .update({ next_run_at: nextWindowOpening(win, new Date()).toISOString() })
          .eq("id", enr.id as string).eq("status", "active");
        continue;
      }
      const steps = await getSequenceSteps(seq.id);
      const idx = (enr.current_step as number) ?? 0;
      const step = steps[idx];
      if (!step) { await db().from("wa_sequence_enrollments").update({ status: "completed", updated_at: new Date().toISOString() }).eq("id", enr.id as string); continue; }

      // Atomic claim before sending: compare-and-swap this row out of the due set —
      // only the runner that still sees the exact next_run_at we read wins. Stops two
      // overlapping cron ticks (the 1-min pinger + GitHub */5, which can run at once)
      // from both executing the same step and double-sending the nudge. A crash after
      // the claim leaves a short lease so the row retries once it expires, not wedges.
      const lease = new Date(Date.now() + 5 * 60_000).toISOString();
      const claimed = await db().from("wa_sequence_enrollments")
        .update({ next_run_at: lease })
        .eq("id", enr.id as string).eq("status", "active").eq("next_run_at", enr.next_run_at as string)
        .select("id");
      if (!claimed.data?.length) continue;   // another tick already claimed this step

      const res = await executeStep(seq, enr, step);

      // Successful WhatsApp drip steps land on the LSQ timeline (queue-backed)
      // so counselors see nurture touches in the CRM. IG enrollments are
      // handle-keyed — no phone to attach to — and stay chat-log-only.
      if (res.ok && (enr.platform as string) !== "instagram") {
        const a = step.action;
        const summary = a?.type === "template" && a.templateName ? `template "${a.templateName}"`
          : a?.type === "media" ? `media ${a.caption ?? a.url ?? ""}`.trim()
          : (a?.text ?? "").slice(0, 300) || "step";
        void pushWaActivity({ phone: enr.phone as string, direction: "outbound", body: `Sequence "${seq.name}" — ${summary}`, via: "bot" });
      }

      const nextStep = steps[idx + 1];
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString(), last_error: res.ok ? null : (res.error ?? "send failed") };
      if (!nextStep) { patch.status = "completed"; }
      else { patch.current_step = idx + 1; patch.next_run_at = new Date(Date.now() + Math.max(0, nextStep.delayMinutes) * 60_000).toISOString(); }
      await db().from("wa_sequence_enrollments").update(patch).eq("id", enr.id as string);
      processed++;
    } catch (e) {
      console.error("[sequences] drain error:", e);
    }
  }
  return processed;
}

// Inactivity re-engagement — enroll conversations that have gone quiet (the bot
// sent the last message and the lead never replied) into the "inactivity"
// sequence, so a staged nudge (e.g. 10 min → 3 h → 24 h) can win them back.
// The sequence's triggerValue is the minutes of silence before the FIRST step;
// each later step then waits its own delayMinutes. Nudges stop automatically on
// reply or human takeover (see drainSequences). NOTE: any step that can land
// >24 h after the lead's last inbound MUST be a WhatsApp template (action.type
// 'template') — free session text is rejected outside the 24-hour window.
export async function drainInactiveLeads(max = 100): Promise<number> {
  const seq = await getSequenceByTrigger("inactivity");
  if (!seq) return 0;   // no inactivity sequence configured → nothing to do
  const idleMinutes = Math.max(1, parseInt(seq.triggerValue ?? "", 10) || 10);
  const cutoff = new Date(Date.now() - idleMinutes * 60_000).toISOString();
  const { data } = await db().from("wa_conversations")
    .select("id, phone, platform, last_inbound_at, last_outbound_at")
    .eq("status", "active").eq("bot_enabled", true).eq("platform", seq.platform)
    .not("last_outbound_at", "is", null).lte("last_outbound_at", cutoff)
    .limit(max);

  let started = 0;
  for (const c of (data ?? []) as Record<string, unknown>[]) {
    const phone = c.phone as string;
    if (!phone) continue;
    const li = c.last_inbound_at as string | null;
    const lo = c.last_outbound_at as string | null;
    // Only chats genuinely awaiting a reply (the bot spoke last).
    if (!lo || (li && new Date(li) >= new Date(lo))) continue;
    // Don't collide with an active drip (this or any other sequence).
    if (await hasActiveEnrollment(phone)) continue;
    // Don't re-nudge the same silent stretch: if we already ran this sequence for
    // them and they haven't replied since, skip (otherwise nudges would loop).
    const { data: ex } = await db().from("wa_sequence_enrollments")
      .select("updated_at").eq("sequence_id", seq.id).eq("phone", phone).maybeSingle();
    if (ex) {
      const exUpdated = (ex as Record<string, unknown>).updated_at as string | null;
      if (!li || !exUpdated || new Date(li) <= new Date(exUpdated)) continue;
    }
    try {
      await enroll(seq.id, { phone, platform: (c.platform as "whatsapp" | "instagram") ?? seq.platform, conversationId: (c.id as string) ?? null });
      started++;
    } catch (e) { console.error("[sequences] inactivity enroll", e); }
  }
  return started;
}
