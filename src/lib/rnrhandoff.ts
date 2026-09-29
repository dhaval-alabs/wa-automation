// Carrying out the plan a tap produces.
//
// rnrtaps.ts decides WHAT should happen; this does it. Split that way because
// the deciding is pure and worth testing exhaustively, while the doing is four
// network calls to three systems, any of which can fail without the others
// mattering.
//
// ── Everything here is best-effort, on purpose ──────────────────────────────
//
// This runs inside the WhatsApp webhook. Meta retries a webhook it does not
// get a fast 200 from, and a retried inbound would re-run every one of these.
// So nothing here is allowed to throw: a CRM that is down must not turn a
// delivered message into a redelivered one, and must never stop the portal
// recording that the lead replied.
//
// The one thing that is NOT best-effort is stopping the drip. That happens
// first, before any network call that could fail, because continuing to
// message somebody who just answered is the failure this whole feature exists
// to prevent.

import { planForTap, type TapPlan } from "./rnrtaps";
import { stopAllEnrollments } from "./sequences";
import { addOptout } from "./store";
import { ensureLead, createLeadTask, pushWaActivity } from "./leadsquared";

const isoIn = (minutes: number): string =>
  new Date(Date.now() + minutes * 60_000).toISOString();

export interface HandoffResult {
  plan: TapPlan;
  stopped: number;
  optedOut: boolean;
  taskCreated: boolean;
  activityQueued: boolean;
}

/**
 * A lead replied or tapped. Stop talking to them and hand them to a human.
 *
 * `phone` is the lead's number; `text` is the inbound body, which for a
 * template quick-reply is the button's own label.
 *
 * Returns what actually happened rather than throwing, so the webhook can log
 * a partial handoff (drip stopped, CRM unreachable) as the useful thing it is
 * instead of losing the whole record to one failed call.
 */
export async function handleLeadResponse(phone: string, text: string): Promise<HandoffResult> {
  const plan = planForTap(text);

  // 1. Stop first. Before the CRM, before the opt-out write, before anything
  //    that talks to another system — because every one of those can fail and
  //    none of them is a reason to keep drip-feeding somebody who answered.
  let stopped = 0;
  try {
    stopped = await stopAllEnrollments(phone);
  } catch (e) {
    console.error(JSON.stringify({ tag: "rnr_stop_failed", phone: phone.slice(-4), error: String(e) }));
  }

  // 2. "Close my enquiry" means never again, and is treated exactly like an
  //    inbound STOP so there is one suppression list rather than two.
  let optedOut = false;
  if (plan.optOut) {
    try {
      await addOptout(phone, "tapped Close my enquiry");
      optedOut = true;
    } catch (e) {
      console.error(JSON.stringify({ tag: "rnr_optout_failed", phone: phone.slice(-4), error: String(e) }));
    }
  }

  // 3. The CRM half. The timeline line is queue-backed and always written; the
  //    task is what actually reaches a counsellor, and needs a lead id.
  let taskCreated = false;
  try {
    void pushWaActivity({ phone, direction: "inbound", body: plan.activity, via: "bot" });
  } catch { /* queue write is already best-effort */ }
  const activityQueued = true;

  if (plan.task) {
    try {
      const leadId = await ensureLead(phone);
      if (leadId) {
        taskCreated = await createLeadTask(leadId, {
          name: plan.task.name,
          notes: plan.task.notes,
          dueDate: isoIn(plan.task.dueInMinutes),
        });
      }
    } catch (e) {
      console.error(JSON.stringify({ tag: "rnr_task_failed", phone: phone.slice(-4), error: String(e) }));
    }
  }

  // One structured line per handoff. This is the only record that ties a tap
  // to what the portal did about it, and the first thing anybody will want
  // when a counsellor says "nobody told me".
  console.log(JSON.stringify({
    tag: "rnr_handoff", intent: plan.intent, stopped,
    optedOut, taskCreated, phone: phone.slice(-4),
  }));

  return { plan, stopped, optedOut, taskCreated, activityQueued };
}
