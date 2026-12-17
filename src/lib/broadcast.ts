import { createCampaign, getCampaign, recipientsForAudience, type Campaign } from "./store";
import { numberState } from "./numberstate";
import { audienceBatchIds, MAX_AUDIENCE_BATCHES } from "./batchids";
import { checkTemplateSendable } from "./whatsapp";
import { credsFor, explicitDefaultChannel } from "./channels";
import { errorMessage } from "./errors";
import { startSend } from "./campaign";
import { isSeriesKey } from "./series";
import { trialRecipientsLeft } from "./featuregate";
import { currentTenantId, callerTenantId } from "./tenantstore";
import { pacingOf, skipWhenOf } from "./broadcastpacing";
import { hasFileTokens } from "./detailtokens";
import { BUSINESS_TZ } from "./businessclock";
import { tzLabel } from "./businesslocale";

export type BroadcastMode = "campaign" | "audience" | "recipients";

export interface BroadcastInput {
  mode: BroadcastMode;
  campaignId?: string;
  /** `batchIds` sends to everyone in any of the batches, once each; `batchId` (one batch) still works. */
  audience?: { mode: "all" | "tag" | "attribute" | "batch"; tag?: string; key?: string; value?: string; batchId?: string; batchIds?: string[] };
  /** `variables`: this recipient's own template values, overriding `variables` below for them. */
  recipients?: { phone?: string; name?: string; variables?: string[] }[];
  name?: string;
  templateName?: string;
  languageCode?: string;
  variables?: string[];
  headerImageUrl?: string | null;
  scheduledFor?: string | null;
  channelId?: string | null;     // which WhatsApp number to send from
  replyFlowId?: string | null;   // flow to start when a recipient replies
  /** Groups repeated broadcasts from one sender into a single History entry, e.g. "fee-reminders". */
  series?: string | null;
  /** Spread over days: at most perDay per business day, only between the hours (broadcastpacing.ts). */
  pacing?: { perDay: number; windowStartHour?: number; windowEndHour?: number } | null;
  /** Skip anyone whose contact field matches when their turn comes (e.g. has since signed up). */
  skipWhen?: { key: string; value: string; label?: string } | null;
}

export interface BroadcastResult {
  success: boolean;
  campaignId?: string;
  status?: Campaign["status"] | "scheduled";
  totalRecipients?: number;
  sent?: number;
  failed?: number;
  skipped?: number;
  queuedRemaining?: number;
  message: string;
  // Why nothing (or not everything) went out. Populated whenever there is a
  // reason to give — the caller should show this in preference to `message`.
  error?: string;
}

export class BroadcastError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}
function assert(c: unknown, m: string): asserts c { if (!c) throw new BroadcastError(m); }

// Meta caps a template body at 1024 characters; no template has 30 variables.
const MAX_VARS = 30, MAX_VAR_LEN = 1024;
function validVariables(v: unknown): v is string[] {
  return Array.isArray(v) && v.length <= MAX_VARS && v.every(x => typeof x === "string" && x.length <= MAX_VAR_LEN);
}

// A trial business may send to TRIAL_RECIPIENT_CAP people in total
// (entitlements.ts); the route passes how many are left. Checked once the
// recipients are known and before anything is created or queued.
function capCheck(count: number, recipientsLeft: number | null | undefined): void {
  if (recipientsLeft === null || recipientsLeft === undefined || count <= recipientsLeft) return;
  throw new BroadcastError(
    recipientsLeft <= 0
      ? "Your trial's 200 recipients are used. Pick a plan to keep sending."
      : `Your trial can send to ${recipientsLeft} more ${recipientsLeft === 1 ? "person" : "people"}, and this broadcast has ${count}. Choose a smaller audience, or pick a plan.`,
    402,
  );
}

/**
 * How many people the asking business may still broadcast to, when the route
 * did not say. Two callers never passed it — /api/crm/broadcast (a business's
 * own CRM key) and accepting an AI proposal — so a trial business could send
 * to anyone through them. Decided here, from the business the request was
 * recorded for, so a new caller cannot forget it. Nobody recorded (the cron,
 * the company's own env credential with isolation off) means no trial to cap.
 */
async function capFor(opts: { recipientsLeft?: number | null }): Promise<number | null> {
  if (opts.recipientsLeft !== undefined) return opts.recipientsLeft;
  const business = currentTenantId() ?? callerTenantId();
  return business ? trialRecipientsLeft(business) : null;
}

export async function runBroadcast(input: BroadcastInput, opts: { recipientsLeft?: number | null } = {}): Promise<BroadcastResult> {
  assert(input && typeof input === "object", "Body must be a JSON object.");
  opts = { recipientsLeft: await capFor(opts) };
  assert(["campaign", "audience", "recipients"].includes(input.mode), 'mode must be "campaign", "audience", or "recipients".');

  // Trigger an existing campaign — recompute its audience and send now.
  if (input.mode === "campaign") {
    assert(input.campaignId, "campaignId is required for mode 'campaign'.");
    const campaign = await getCampaign(input.campaignId!);
    assert(campaign, "Campaign not found.");
    const aud = campaign!.audience;
    assert(aud && aud.mode !== "recipients", "Campaign has no audience filter to recompute.");
    const recipients = await recipientsForAudience({ mode: aud!.mode as "all" | "tag" | "attribute" | "batch", tag: aud!.tag, key: aud!.key, value: aud!.value, batchIds: audienceBatchIds(aud) });
    capCheck(recipients.length, opts.recipientsLeft);
    const r = await startSend(campaign!, recipients);
    return { success: true, campaignId: campaign!.id, status: r.status, totalRecipients: recipients.length, sent: r.sentNow, queuedRemaining: r.queuedRemaining, message: r.message };
  }

  assert(input.templateName?.trim(), "templateName is required.");
  assert(input.series == null || isSeriesKey(input.series), "series must be lowercase letters, digits and dashes, at most 60 characters (e.g. \"fee-reminders\").");
  const series = input.series ?? null;
  const languageCode = input.languageCode?.trim() || "en_US";
  const variables = Array.isArray(input.variables) ? input.variables : [];
  // A blank from a column of an uploaded file has its values only in that
  // file's list, filled per person on the broadcast screen.
  assert(!hasFileTokens(variables) || input.mode === "recipients", "A blank uses a column of an uploaded file. Choose Upload a list in step 1, or fill that blank another way.");

  let recipients: { phone: string; fullName: string; variables?: string[] }[];
  let audience: Campaign["audience"];

  // Checked before anything is created: a pacing or skip rule that does not
  // read is refused, never quietly dropped (the broadcast would then go out
  // all at once).
  const pacing = input.pacing ? pacingOf({ pacing: input.pacing }) : null;
  assert(!input.pacing || pacing, "pacing: perDay must be a whole number of at least 1, and the hours a window within 0–24 (start before end).");
  const skipWhen = input.skipWhen ? skipWhenOf({ skipWhen: input.skipWhen }) : null;
  assert(!input.skipWhen || skipWhen, "skipWhen: give a contact field name (letters, digits, _) and a value.");
  const extras = { ...(pacing ? { pacing } : {}), ...(skipWhen ? { skipWhen } : {}) };

  if (input.mode === "audience") {
    const a = input.audience;
    assert(a && (a.mode === "all" || a.mode === "tag" || a.mode === "attribute" || a.mode === "batch"), "audience.mode must be 'all', 'tag', 'attribute', or 'batch'.");
    assert(a!.mode !== "attribute" || a!.key?.trim(), "audience.key is required for mode 'attribute'.");
    assert(a!.batchIds === undefined || (Array.isArray(a!.batchIds) && a!.batchIds.every(x => typeof x === "string")), "audience.batchIds must be a list of batch ids.");
    const batchIds = a!.mode === "batch" ? audienceBatchIds(a) : [];
    assert(a!.mode !== "batch" || batchIds.length > 0, "Pick at least one batch (audience.batchIds) for mode 'batch'.");
    assert(batchIds.length <= MAX_AUDIENCE_BATCHES, `Pick at most ${MAX_AUDIENCE_BATCHES} batches for one broadcast.`);
    // Stored with the full list, and the first one as batchId so anything that
    // still reads a single batch from a campaign keeps working.
    audience = { mode: a!.mode, ...(a!.tag ? { tag: a!.tag } : {}), ...(a!.key ? { key: a!.key, value: a!.value ?? "" } : {}), ...(batchIds.length ? { batchId: batchIds[0], batchIds } : {}), ...extras };
    recipients = await recipientsForAudience({ mode: a!.mode, tag: a!.tag, key: a!.key, value: a!.value, batchIds });
  } else {
    assert(Array.isArray(input.recipients) && input.recipients.length > 0, "recipients must be a non-empty array.");
    assert(!input.scheduledFor, "scheduledFor is not supported with explicit recipients — use mode 'audience'.");
    audience = { mode: "recipients", ...extras };
    // Checked before anything is created: a bad shape is a 400 the caller can
    // fix, never a campaign that half-sent.
    for (const r of input.recipients!) {
      assert(r.variables === undefined || validVariables(r.variables), `recipients[].variables must be a list of at most ${MAX_VARS} texts, each at most ${MAX_VAR_LEN} characters.`);
    }
    recipients = input.recipients!.filter(r => r.phone?.trim()).map(r => ({
      phone: r.phone!.trim(), fullName: (r.name ?? "").trim(), ...(r.variables ? { variables: r.variables } : {}),
    }));
    assert(!hasFileTokens(variables) || recipients.every(r => r.variables && !hasFileTokens(r.variables)), "Some people in the list have no value from the file for a blank. Upload the list again.");
  }

  assert(recipients.length > 0, "No recipients matched.");
  capCheck(recipients.length, opts.recipientsLeft);

  // Pre-flight the template against the number it will actually leave from.
  //
  // This is the last point at which nothing has been created or queued. Past
  // here a campaign row exists and messages go into the send queue, and a
  // wrong-account template fails PER MESSAGE during the drain — minutes after
  // the composer has already reported success. Checking once, up front, turns
  // that into a refusal the sender can act on.
  //
  // A failure to CHECK is not a failure of the template: if the Graph call
  // itself falls over (token, network, Meta being Meta), broadcasting must not
  // stop. Log it and let the send proceed exactly as it did before.
  const creds = (await credsFor(input.channelId ?? null)) ?? (await explicitDefaultChannel());
  // A number Meta no longer finds, or whose registration was never finished,
  // can't send anything: refuse now rather than queue messages that all fail.
  // A check that itself fails ("unknown") never blocks a send.
  const ns = await numberState(creds);
  if (ns.state !== "ok" && ns.state !== "unknown") throw new BroadcastError(ns.message, 400);
  try {
    const check = await checkTemplateSendable(input.templateName!.trim(), languageCode, creds ?? undefined);
    if (!check.ok) throw new BroadcastError(check.reason ?? "This template can't be sent from the selected number.", 400);
  } catch (err) {
    if (err instanceof BroadcastError) throw err;
    console.warn(JSON.stringify({ tag: "template_precheck_skipped", template: input.templateName, error: errorMessage(err) }));
  }

  // Schedule (audience mode only).
  if (input.scheduledFor) {
    const when = new Date(input.scheduledFor);
    assert(!isNaN(when.getTime()) && when.getTime() > Date.now(), "scheduledFor must be a future ISO timestamp.");
    const campaign = await createCampaign({
      name: input.name, templateName: input.templateName!.trim(), languageCode, variables,
      headerImageUrl: input.headerImageUrl ?? null, audience, status: "scheduled",
      totalRecipients: recipients.length, scheduledFor: when.toISOString(),
      channelId: input.channelId ?? null, replyFlowId: input.replyFlowId ?? null, series,
    });
    // In the business's own time zone (businesslocale.ts): India unless it chose another.
    const tz = BUSINESS_TZ();
    const local = when.toLocaleString("en-IN", { timeZone: tz, dateStyle: "medium", timeStyle: "short" });
    return { success: true, campaignId: campaign.id, status: "scheduled", totalRecipients: recipients.length, message: `Scheduled ${recipients.length.toLocaleString("en-IN")} for ${local} ${tzLabel(tz)}.` };
  }

  const campaign = await createCampaign({
    name: input.name, templateName: input.templateName!.trim(), languageCode, variables,
    headerImageUrl: input.headerImageUrl ?? null, audience, status: "sending", totalRecipients: recipients.length,
    channelId: input.channelId ?? null, replyFlowId: input.replyFlowId ?? null, series,
  });
  const r = await startSend(campaign, recipients);
  // A broadcast that reached NOBODY is not a success, whatever the HTTP status.
  // Reporting success:true with "Sent to 0 recipients." is how a wrong-WABA
  // template ((#132001)), a payment-blocked number and a missing opt-in all
  // came out looking identical — and left the real reason sitting in the log
  // where nobody saw it.
  const reachedNobody = r.sentNow === 0 && r.queuedRemaining === 0 && recipients.length > 0;
  return {
    success: !reachedNobody,
    campaignId: campaign.id, status: r.status,
    totalRecipients: recipients.length, sent: r.sentNow,
    failed: r.failed, skipped: r.skipped,
    queuedRemaining: r.queuedRemaining,
    message: r.message,
    ...(r.reason ? { error: r.reason } : {}),
  };
}
