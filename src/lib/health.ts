// System health — liveness checks for plumbing that fails SILENTLY: a dead or
// expired Meta token, a dropped webhook subscription (inbound just stops), a
// stalled cron, a growing/dead CRM-sync backlog. Run live by /api/admin/health
// (the Settings → System health card) and hourly by the cron, which WhatsApps
// new failures to the configured alert phone (Settings → System health).
//
// Alert delivery caveat: alerts go out as free-form texts from the primary
// number, so they only DELIVER inside Meta's 24h window — the alert phone
// should message the primary number once ("hi") to keep the session open; the
// card says so. Failures are also always visible in the card and cron logs.

import { getSetting, setSetting } from "./store";
import { getPlatformSetting, setPlatformSetting } from "./platformsettings";
import { metaAppUsage, PAUSE_AT, WARN_AT } from "./metausage";
import { COMPANY_TENANT_ID, listTenants, ownerTenantId } from "./tenant";
import { checkStageDrip } from "./rnrhealth";
import { verifyTenantDb, preflightPossible, isolationCheck } from "./tenantpreflight";
import { rateLimit } from "./ratelimit";
import { signupBlockedReason, signupUnverifiedWarning, signupVerifyLinkBroken } from "./signup";
import { tenantIdGaps, stage3Check } from "./tenantstage";
import { reviewExemptEmail } from "./reviewaccess";
import { listUsers } from "./team";
import { enforcementEnabled } from "./tenantcontext";
import {
  cacheIsFresh, isRateLimited, throttleUntil, stillThrottled, prunedThrottles,
  BACKOFF_MS,
} from "./healthcache";
import { missingLegalIdentity } from "./legalidentity";
import { listChannels } from "./channels";
import { crmSyncStats, lsqHealthCheck, lsqConfigured, lsqPaused } from "./leadsquared";
import { sendText, getBusinessProfile } from "./whatsapp";
import { verifyProfile, describe as describeProfileChanges } from "./profileguard";
import { compareSends, describeGap, type Bucket } from "./sendgap";
import { templateNames, verifyTemplates, describeTemplates, adoptTemplates } from "./templateguard";
import { auditActiveFlows, describeDrops } from "./flowaudit";
import { overdueRenewal, describeOverdue } from "./billingsweep";

export interface HealthCheck {
  key: string;            // stable id, used for alert-state transitions
  label: string;
  ok: boolean;
  warn?: boolean;         // ok but degraded (YELLOW quality, quiet inbound, backlog)
  detail: string;
  // Which business this check is about (0083). Every number-level check comes
  // from a channel, and a channel knows its tenant, so this is a value already
  // in hand rather than a new lookup. Platform-level checks carry the company,
  // which is the business that operates Mindbird.
  tenantId: string;
}

// What an individual check produces. It deliberately has no tenantId: a check
// interrogates a phone number or a WABA and has no idea which business owns it.
// runHealthChecks knows, because it started from the channel, and tags the
// result. Keeping that out of the check signatures means five functions do not
// each carry a parameter they would only pass straight through.
type UntaggedCheck = Omit<HealthCheck, "tenantId">;

const GRAPH = "https://graph.facebook.com/v22.0";
const ago = (iso: string) => Math.round((Date.now() - new Date(iso).getTime()) / 60_000);

// Two different questions, which used to be one.
//
// The company (Analytix Labs) owns some things here that no other business
// has: the env number and its token, its LeadSquared keys and CRM queue, its
// chatbot flows and stage drip. Those are ITS checks.
//
// The platform's own infrastructure (cron, Meta's app-wide limit, signup,
// the legal pages, renewals, row ownership, isolation) belongs to whoever runs
// Mindbird: the owner's business (OWNER_TENANT_ID). Until 9 Dec 2026 that was
// the company, so one test answered both. Since the owner moved to MindBird.in
// it is not, and treating the company as the platform showed Analytix Labs'
// admins Mindbird's internals on their own health card (15 Dec) while the
// owner's card had none of them. Unset OWNER_TENANT_ID → the owner is the
// company, and both questions give the old answer.
const companyInScope = (tenantId?: string) => !tenantId || tenantId === COMPANY_TENANT_ID;
const platformInScope = (tenantId?: string) => !tenantId || tenantId === ownerTenantId();

// Meta answers "this object is not yours" and "this object does not exist"
// with the SAME error — code 100, "Unsupported get request. Object with ID X
// does not exist, cannot be loaded due to missing permissions, or does not
// support this operation." It does that on purpose, so you cannot probe which
// ids are real. The cost is that the raw message tells an admin nothing they
// can act on, and it is what six of the eleven failing checks say verbatim.
//
// Two causes are worth separating for the reader even though Meta will not
// separate them, because the checks are the only place this is diagnosable.
function explainGraphError(kind: "number" | "WABA", id: string, status: number, err?: { code?: number; message?: string }): string {
  if (err?.code === 190 || status === 401) {
    return `ACCESS TOKEN DEAD — sends AND inbound for this number are broken (${err?.message ?? status})`;
  }
  if (err?.code === 100) {
    return `Meta cannot see this ${kind} (${id}) with the token saved for it. The token itself is valid — so either the id is wrong, or this ${kind} is not assigned to the system user the token belongs to. Check the id in WhatsApp Manager first, then Business Settings → Users → System users → Assign assets.`;
  }
  return `HTTP ${status}: ${err?.message ?? ""}`;
}

async function checkNumber(name: string, phoneId: string, token: string): Promise<UntaggedCheck> {
  const key = `token:${phoneId}`, label = `${name} — Meta token & number`;
  try {
    const res = await fetch(`${GRAPH}/${phoneId}?fields=status,quality_rating`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
    const data = (await res.json().catch(() => ({}))) as { status?: string; quality_rating?: string; error?: { code?: number; message?: string } };
    if (res.ok) {
      const q = data.quality_rating ?? "?";
      return { key, label, ok: q !== "RED", warn: q === "YELLOW", detail: `status ${data.status ?? "?"}, quality ${q}` };
    }
    return { key, label, ok: false, detail: explainGraphError("number", phoneId, res.status, data.error) };
  } catch (err) {
    return { key, label, ok: false, detail: `Meta unreachable: ${err instanceof Error ? err.message : String(err)}` };
  }
}

// One Graph read, two questions.
//
// The first is the original one: is OUR app still subscribed? If it drops off,
// inbound stops dead and nothing else in the portal notices.
//
// The second was added after 14 Sep 2026, when +91 95552 19007 sent 5,449
// phishing messages in a day. An attacker had subscribed their own app to the
// WABA and pointed `override_callback_uri` at their own server. This function
// was already reading that exact response — and returned ok as soon as it found
// our app in the list, ignoring every other entry. The card stayed green for
// the whole month the foothold was in place.
//
// So: any app on the WABA that we did not put there is an incident, and ANY
// override_callback_uri is an incident — including one on our own app, because
// an attacker holding our token would redirect inbound that way. Both fail hard
// rather than warn: a stranger with send rights on the number is not a degraded
// state, and the alert is worth waking someone for.
//
// Known extra apps (a BSP, a legacy in-house app) are acknowledged once in
// Settings via `waba_allowed_app_ids` rather than by softening the check.
interface SubApp {
  whatsapp_business_api_data?: { id?: string; name?: string };
  override_callback_uri?: string;
}

export function auditSubscribedApps(apps: SubApp[], ourAppId: string | null | undefined, allowed: string[]): { foreign: string[]; overrides: string[] } {
  const ok = new Set([...(allowed ?? []), ...(ourAppId ? [ourAppId] : [])].filter(Boolean));
  const foreign: string[] = [], overrides: string[] = [];
  for (const a of apps) {
    const id = a.whatsapp_business_api_data?.id ?? "?";
    const name = a.whatsapp_business_api_data?.name ?? "unnamed";
    if (!ok.has(id)) foreign.push(`${name} (${id})`);
    // The host is what matters and what stays readable in a WhatsApp alert;
    // the full URI carries the attacker's path secret and is in the logs.
    if (a.override_callback_uri) {
      let host = a.override_callback_uri;
      try { host = new URL(a.override_callback_uri).host; } catch { /* keep raw */ }
      overrides.push(`${name} (${id}) → ${host}`);
    }
  }
  return { foreign, overrides };
}

async function checkSubscription(name: string, wabaId: string, token: string, appId?: string | null): Promise<UntaggedCheck[]> {
  const subKey = `webhook:${wabaId}`, subLabel = `${name} — webhook subscription`;
  const appsKey = `wabaapps:${wabaId}`, appsLabel = `${name} — WABA app access`;
  const both = (detail: string): UntaggedCheck[] => [
    { key: subKey, label: subLabel, ok: false, detail },
    { key: appsKey, label: appsLabel, ok: false, detail },
  ];
  try {
    const res = await fetch(`${GRAPH}/${wabaId}/subscribed_apps`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
    const data = (await res.json().catch(() => ({}))) as { data?: SubApp[]; error?: { message?: string } };
    if (!res.ok) return both(explainGraphError("WABA", wabaId, res.status, (data as { error?: { code?: number; message?: string } }).error));
    const apps = data.data ?? [];
    const ours = appId ? apps.some(a => (a.whatsapp_business_api_data?.id ?? "") === appId) : apps.length > 0;
    const allowed = await getSetting<string[]>("waba_allowed_app_ids", []);
    const { foreign, overrides } = auditSubscribedApps(apps, appId, allowed);

    return [
      {
        key: subKey, label: subLabel, ok: ours,
        detail: ours ? `app subscribed (${apps.map(a => a.whatsapp_business_api_data?.name ?? "?").join(", ")})`
          : apps.length ? `subscribed apps (${apps.map(a => a.whatsapp_business_api_data?.id).join(", ")}) don't include ours (${appId}) — inbound is going elsewhere`
          : "NO app subscribed — inbound webhooks are OFF for this WABA",
      },
      {
        key: appsKey, label: appsLabel, ok: foreign.length === 0 && overrides.length === 0,
        detail: [
          overrides.length ? `WEBHOOKS REDIRECTED — ${overrides.join("; ")}. Inbound messages are being delivered to that host.` : "",
          foreign.length ? `UNRECOGNISED APP ON THIS WABA — ${foreign.join("; ")}. It can send as this number. Remove it in Business Settings, or, if it is genuinely yours, add the id under "Allowed apps" at the bottom of Settings → System health.` : "",
          !foreign.length && !overrides.length ? `${apps.length} app(s), all recognised, no callback override` : "",
        ].filter(Boolean).join(" "),
      },
    ];
  } catch (err) {
    return both(`Meta unreachable: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// Did anyone rewrite the number's public identity?
//
// The 14 Sep attacker changed the profile photo and description on
// +91 95552 19007 before the phishing blast — a hijacked number is only
// convincing if it looks like whoever the phish claims to be. The portal read
// the profile only when somebody opened the Profile screen, so the change could
// have sat there indefinitely. See profileguard.ts for the baseline rules.
async function checkProfile(name: string, phoneId: string, token: string, wabaId: string): Promise<UntaggedCheck> {
  const key = `profile:${phoneId}`, label = `${name} — business profile`;
  const r = await getBusinessProfile({ token, phoneId, wabaId });
  if (r.error) return { key, label, ok: true, warn: true, detail: `could not read profile: ${r.error}` };
  const v = await verifyProfile(phoneId, r.profile);
  if (v.adopted) return { key, label, ok: true, detail: "baseline recorded" };
  return v.changes.length
    ? { key, label, ok: false, detail: `PROFILE CHANGED OUTSIDE THE PORTAL — ${describeProfileChanges(v.changes)}. If this was not you, the number's credentials are compromised.` }
    : { key, label, ok: true, detail: "matches the recorded baseline" };
}

// Is anything sending as this number that we did not send?
//
// The one check that does not depend on HOW an attacker got in. On 14 Sep Meta
// counted 5,449 sends on +91 95552 19007 while the portal had made 340 — the
// traffic existed only in Meta's counter, because it never touched our code.
// See sendgap.ts for how the thresholds were measured.
async function checkSendGap(name: string, channelId: string, wabaId: string, token: string): Promise<UntaggedCheck> {
  const key = `sendgap:${wabaId}`, label = `${name} — unexplained sends`;
  // Not amber: the missing Settings entry is already its own amber row
  // ("Main number listed in Settings → Numbers"), and saying it twice is noise.
  if (!channelId) return { key, label, ok: true, detail: "not listed in Settings → Numbers, so its sends can't be compared (see the row about listing the main number)" };
  try {
    // Three days is enough to always contain one finished bucket, and keeps the
    // response small enough for the admin route's budget.
    const since = Math.floor(Date.now() / 1000) - 3 * 86_400;
    const until = Math.floor(Date.now() / 1000);
    const res = await fetch(`${GRAPH}/${wabaId}?fields=analytics.start(${since}).end(${until}).granularity(DAY)`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
    const j = (await res.json().catch(() => ({}))) as { analytics?: { data_points?: Bucket[] }; error?: { message?: string } };
    if (!res.ok) return { key, label, ok: true, warn: true, detail: `could not read Meta's send counts: ${j.error?.message ?? res.status}` };
    const v = await compareSends(channelId, j.analytics?.data_points ?? []);
    // Confirmed-quiet (Meta AND our own logs both show zero) is a clean OK —
    // not every low-volume number should sit in WATCH forever.
    //
    // Meta showing no data for a day we sent on is NOT amber either. It was
    // (a "reporting-lag question worth a glance"), and on 15 Dec it made nine
    // amber rows that each said "likely a reporting lag, not evidence of a
    // problem" — nothing anybody could act on, on a screen people were reading
    // as "everything is broken". Meta under-reporting is never hijack evidence
    // (judge() only alerts on Meta counting MORE), so the row stays green and
    // keeps saying why there is nothing to compare.
    const warn = v.skipped;
    return { key, label, ok: !v.alert, warn, detail: describeGap(v) };
  } catch (err) {
    return { key, label, ok: true, warn: true, detail: `Meta unreachable: ${err instanceof Error ? err.message : String(err)}` };
  }
}

// One row for a number Meta can't see, not six (15 Dec 2026).
//
// When Meta no longer finds a number (it was unlinked from the phone app, or
// reconnected under new ids), every check on it fails or warns with the same
// code-100 answer: token & number, webhook, app access, then "could not read"
// for the profile, the send counts and the templates. Two such numbers were
// twelve rows, most of the screen, all saying one thing.
//
// So when a number's own check says Meta can't see it, the rows on that
// number and its account that fail for that SAME reason are folded into one
// red "not connected" row. It keeps the number's existing key (token:<id>),
// so the hourly alert state carries on rather than announcing a new problem.
// A row that failed for any other reason — a stranger's app on the account, a
// changed profile — is a separate finding and is never folded away.
const NOT_VISIBLE = /Meta cannot see this|does not exist, cannot be loaded|missing permissions/i;

export function foldUnreachableNumbers<C extends UntaggedCheck>(
  targets: { name: string; phoneId: string; wabaId: string }[],
  checks: C[],
): C[] {
  let out = checks;
  for (const t of targets) {
    const head = out.find(c => c.key === `token:${t.phoneId}` && !c.ok && NOT_VISIBLE.test(String(c.detail)));
    if (!head) continue;
    const onThisNumber = (k: string) => k.endsWith(`:${t.phoneId}`) || (!!t.wabaId && k.endsWith(`:${t.wabaId}`));
    out = out.flatMap(c => {
      if (c === head) {
        return [{
          ...c, label: `${t.name} — not connected`, warn: false,
          detail: "Meta no longer finds this number for Mindbird, so its messages don't reach Mindbird or the CRM. Reconnect it in Settings → WhatsApp numbers, or delete its entry there if the number is no longer used.",
        }];
      }
      return onThisNumber(c.key) && NOT_VISIBLE.test(String(c.detail)) ? [] : [c];
    });
  }
  return out;
}

// Did anyone add a template we did not create?
//
// The earliest signal there is for the 14 Sep attack: templates have to be
// created and approved BEFORE the blast, so this fires while the number is
// still healthy. See templateguard.ts.
async function checkTemplates(name: string, wabaId: string, token: string): Promise<UntaggedCheck> {
  const key = `templates:${wabaId}`, label = `${name} — message templates`;
  try {
    const res = await fetch(`${GRAPH}/${wabaId}/message_templates?fields=name&limit=500`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
    const j = (await res.json().catch(() => ({}))) as { data?: { name?: string }[]; error?: { message?: string } };
    if (!res.ok) return { key, label, ok: true, warn: true, detail: `could not read templates: ${j.error?.message ?? res.status}` };
    const live = templateNames(j.data);
    const v = await verifyTemplates(wabaId, live);
    // First sight adopts whatever is live — including anything hostile that is
    // already there. On this account that is literally true: the 35 confirm_v2_*
    // templates are still on the WABA as this ships. So say so, and warn rather
    // than pass silently, until somebody has looked at the list once.
    if (v.adopted) return { key, label, ok: true, warn: true, detail: `baseline recorded (${live.length} templates) — anything already on this WABA is now treated as ours. Review it once with: node scripts/waba-security.mjs templates` };
    return v.added.length
      ? { key, label, ok: false, detail: describeTemplates(v.added) }
      : { key, label, ok: true, detail: `${live.length} templates, none unrecognised` };
  } catch (err) {
    return { key, label, ok: true, warn: true, detail: `Meta unreachable: ${err instanceof Error ? err.message : String(err)}` };
  }
}

const NOT_YOURS = "That WhatsApp account isn't one of yours, so nothing was changed.";

/**
 * "These are ours": add the templates now on one of this business's WhatsApp
 * accounts to its known list, clearing a template alert that was a false alarm
 * (a template made in WhatsApp Manager, or by a path that did not record it).
 *
 * The account must be on one of THIS business's own active numbers (or, for
 * the company, the deployment's main number); the business comes from the
 * session. The names are re-read from Meta here, never taken from the request.
 * Returns the names that were being flagged.
 */
export async function acceptTemplates(tenantId: string, wabaId: string): Promise<{ accepted: string[] }> {
  // No business is not "the platform" here: fail closed.
  if (!tenantId || !/^\d{6,25}$/.test(wabaId)) throw new Error(NOT_YOURS);
  const own = (await listChannels({ allBusinesses: true }))
    .find(c => c.kind === "whatsapp" && c.active && c.tenantId === tenantId && c.wabaId === wabaId && c.token);
  // The deployment's main number is the company's own (the same gate that
  // adds it to the company's checks).
  const envToken = companyInScope(tenantId) && wabaId === (process.env.META_WA_WABA_ID ?? "") ? process.env.META_WA_ACCESS_TOKEN ?? "" : "";
  const token = own?.token || envToken;
  if (!token) throw new Error(NOT_YOURS);

  const res = await fetch(`${GRAPH}/${wabaId}/message_templates?fields=name&limit=500`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
  const j = (await res.json().catch(() => ({}))) as { data?: { name?: string }[]; error?: { message?: string } };
  if (!res.ok) throw new Error(`Couldn't read this account's templates from Meta: ${j.error?.message ?? res.status}`);
  const live = templateNames(j.data);
  const { added } = await verifyTemplates(wabaId, live);
  await adoptTemplates(wabaId, live);
  // The saved run still says FAILING; drop it so the next load re-checks.
  await setSetting(cacheKey(tenantId), null).catch(() => undefined);
  return { accepted: added };
}

/**
 * Liveness checks, optionally narrowed to one business.
 *
 * `tenantId` given — only that tenant's numbers. This is what the Settings card
 * passes, so an admin sees their own numbers and no one else's.
 *
 * `tenantId` omitted — every number on the platform, for the owner's
 * cross-tenant board. Only isPlatformOwner() callers may omit it.
 */
/** Where a tenant's last answers live. Shared, so it survives an instance. */
const cacheKey = (tenantId?: string) => `health_cache:${tenantId ?? "all"}`;
const THROTTLE_KEY = "health_waba_throttle";

type CachedRun = { at: string; checks: HealthCheck[] };

/**
 * Store a finished run for the next load.
 *
 * Called from BOTH of runHealthChecks' returns. The first version wrote only
 * at the end, and a tenant request takes the early return above the platform
 * checks — so for every real tenant the cache was read, missed, and never
 * written, and the page went on costing a full sweep of Meta on each load.
 *
 * Best-effort: a cache that cannot be written is slower, not wrong.
 */
// The unscoped (every-number) run is PLATFORM state, so it is stored once, on
// the company row (platformsettings.ts) — not in whichever workspace's cron
// pass happened to write it. Stored per workspace, the key existed twice, the
// owner console's unscoped read hit two rows, maybeSingle() errored, and every
// owner screen re-ran every number live: on 23 Oct that, with the hourly run
// below firing once per workspace, filled Meta's application-level rate limit.
// A workspace's own run stays in its own settings.
const readRun = (tenantId: string | undefined) =>
  tenantId === undefined ? getPlatformSetting<CachedRun | null>(cacheKey(tenantId), null) : getSetting<CachedRun | null>(cacheKey(tenantId), null);

async function storeRun(tenantId: string | undefined, checks: HealthCheck[]): Promise<HealthCheck[]> {
  const run = { at: new Date().toISOString(), checks } satisfies CachedRun;
  await (tenantId === undefined ? setPlatformSetting(cacheKey(tenantId), run) : setSetting(cacheKey(tenantId), run))
    .catch(() => undefined);
  return checks;
}

/** "2 minutes ago", for a cached row to say how old it is. */
function sinceWords(at: string): string {
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(at)) / 60_000));
  return mins < 1 ? "just now" : mins === 1 ? "1 minute ago" : `${mins} minutes ago`;
}

export async function runHealthChecks(
  tenantId?: string,
  opts: { force?: boolean } = {},
): Promise<HealthCheck[]> {
  // Serve what we already have unless it is stale.
  //
  // Each channel costs five or six Graph calls and the page runs this on
  // mount, so twelve numbers made every refresh ~70 calls to Meta — which is
  // what tripped the per-WABA limit on 16 Oct. None of these answers can
  // change between two refreshes. See healthcache.ts.
  const cached = await readRun(tenantId);
  // Shape-checked, not just type-asserted. This comes back from jsonb, and a
  // row whose `checks` was not an array threw on .map BEFORE the write below
  // could replace it — so the Settings card, settings_health and the hourly
  // cron all stayed broken until somebody deleted the row by hand.
  const usable = Array.isArray(cached?.checks);
  if (usable && cached?.at && cacheIsFresh(cached.at, opts.force === true)) {
    const when = sinceWords(cached.at);
    return (cached.checks ?? []).map(c => ({ ...c, detail: `${c.detail} · checked ${when}` }));
  }

  const checks: HealthCheck[] = [];

  // Every active WhatsApp number (channel rows), plus the env primary when no
  // channel row covers it. Distinct WABAs are subscription-checked once.
  const all = (await listChannels({ allBusinesses: true })).filter(c => c.kind === "whatsapp" && c.active);
  const channels = tenantId ? all.filter(c => c.tenantId === tenantId) : all;
  const envPhoneId = process.env.META_WA_PHONE_NUMBER_ID ?? "";
  const targets = channels.map(c => ({ id: c.id, name: c.name, phoneId: c.phoneId, wabaId: c.wabaId, token: c.token, appId: c.appId ?? process.env.META_WA_APP_ID, tenantId: c.tenantId }));
  // Tested against ALL channels, not the filtered set: "is this number already
  // covered by a channel row" is a fact about the database, not about who is
  // asking. Testing the filtered set would re-add the env target whenever the
  // channel covering it belonged to somebody else.
  //
  // The env number is the company's own primary line, so it only appears when
  // the company is in scope.
  if (envPhoneId && !all.some(c => c.phoneId === envPhoneId) && companyInScope(tenantId)) {
    targets.push({ id: "", name: "Primary (env)", phoneId: envPhoneId, wabaId: process.env.META_WA_WABA_ID ?? "", token: process.env.META_WA_ACCESS_TOKEN ?? "", appId: process.env.META_WA_APP_ID, tenantId: COMPANY_TENANT_ID });
    // A number that answers customers but has no entry here is saved with no
    // number on every message: Live Chat called it "unknown number", hid the
    // "their last message came in on another number" warning, and the number
    // filter could not find it. Say so until it is listed.
    checks.push({
      key: "env_number_unlisted", label: "Main number listed in Settings → Numbers", ok: true, warn: true,
      detail: "The main WhatsApp number (from the environment) has no entry in Settings → Numbers, so chats show its messages without a number name. Add it there (not as the default unless it should be), with its name and team.",
      tenantId: COMPANY_TENANT_ID,
    } as HealthCheck);
  }
  // Run the Graph checks in PARALLEL — serial 8s timeouts across several
  // numbers would blow the admin route's budget exactly when Meta is down.
  const seenWaba = new Set<string>();
  const jobs: Promise<HealthCheck | HealthCheck[]>[] = [];
  // Tagged here rather than threaded through all five check functions: the
  // tenant is a property of the TARGET, and every check already derives from
  // one, so five extra parameters would add no information.
  const tag = (t: string, p: Promise<UntaggedCheck | UntaggedCheck[]>): Promise<HealthCheck | HealthCheck[]> =>
    p.then(r => (Array.isArray(r) ? r.map(c => ({ ...c, tenantId: t })) : { ...r, tenantId: t }));
  // Accounts Meta told us to back off from, and when they may be called
  // again. Calling a throttled WABA still counts against it, so retrying on
  // the next page load is what turns a short throttle into a long one.
  // A WABA Meta is throttling is throttled for every caller, so the record is
  // platform state like the unscoped cache above.
  const throttled = prunedThrottles(await getPlatformSetting<Record<string, string>>(THROTTLE_KEY, {}));
  // Meta's application-level limit nearly spent (metausage.ts): these checks
  // are background work nobody is waiting on, and on 23 Oct they were the
  // traffic that filled the limit and got the app — every workspace on it —
  // blocked. They wait, with one row per number saying why.
  const usage = await metaAppUsage();
  const metaPaused = !!usage && usage.pct >= PAUSE_AT;

  for (const t of targets) {
    if (!t.phoneId || !t.token) continue;
    if (metaPaused) {
      checks.push({
        key: `${t.id || t.phoneId}:meta-paused`, label: `${t.name} — checks paused`,
        ok: true, warn: true, tenantId: t.tenantId,
        detail: `Meta's app-wide rate limit is at ${usage!.pct}%, so number checks are paused until it drops below ${PAUSE_AT}%. Messages to customers are unaffected.`,
      });
      continue;
    }
    if (t.wabaId && stillThrottled(throttled[t.wabaId])) {
      // One row for the number, not six identical red ones.
      const mins = Math.max(1, Math.round((Date.parse(throttled[t.wabaId]) - Date.now()) / 60_000));
      checks.push({
        key: `${t.id || t.phoneId}:throttled`, label: `${t.name} — checks paused`,
        ok: true, warn: true, tenantId: t.tenantId,
        detail: `WhatsApp is rate-limiting this business account (#80008), so its checks are paused for about ${mins} more minute(s). Calling it again would extend the limit.`,
      });
      continue;
    }
    jobs.push(tag(t.tenantId, checkNumber(t.name, t.phoneId, t.token)));
    jobs.push(tag(t.tenantId, checkProfile(t.name, t.phoneId, t.token, t.wabaId)));
    if (t.wabaId && !seenWaba.has(t.wabaId)) {
      seenWaba.add(t.wabaId);
      jobs.push(tag(t.tenantId, checkSubscription(t.name, t.wabaId, t.token, t.appId)));
      jobs.push(tag(t.tenantId, checkSendGap(t.name, t.id, t.wabaId, t.token)));
      jobs.push(tag(t.tenantId, checkTemplates(t.name, t.wabaId, t.token)));
    }
  }
  const ran = foldUnreachableNumbers(targets, (await Promise.all(jobs)).flat());

  // Record any account that just told us to slow down, so the next load
  // leaves it alone rather than spending more of its allowance.
  const nowThrottled: Record<string, string> = { ...throttled };
  let changed = Object.keys(nowThrottled).length !== Object.keys(await getPlatformSetting<Record<string, string>>(THROTTLE_KEY, {})).length;
  for (const t of targets) {
    if (!t.wabaId || stillThrottled(nowThrottled[t.wabaId])) continue;
    const hit = ran.some(c => c.label.startsWith(t.name) && isRateLimited(String(c.detail)));
    if (hit) { nowThrottled[t.wabaId] = throttleUntil(); changed = true; }
  }
  if (changed) await setPlatformSetting(THROTTLE_KEY, nowThrottled).catch(() => undefined);

  // Collapse a rate-limit storm IN THIS RUN, not only on the next one.
  //
  // #80008 is Meta saying "you asked too often", not "this number is broken".
  // Rendered as five or six red FAILING rows per number it reads as a WABA in
  // meltdown — and because this result is then cached for ten minutes, the
  // wall of red is what the operator stares at until the cache expires. The
  // backoff above only spares the NEXT load.
  //
  // So every #80008 row is dropped and replaced, per number, with the single
  // amber "checks paused" row the next load would have shown. A check that
  // genuinely failed (a wrong phone-number id, a foreign app on the WABA) is
  // not rate-limited, so it stays exactly as it was.
  const pausedNumbers = new Set<string>();
  for (const c of ran) {
    if (!isRateLimited(c.detail)) { checks.push(c); continue; }
    const t = targets.find(tg => c.label.startsWith(tg.name));
    const k = t ? (t.id || t.phoneId) : c.label;
    if (pausedNumbers.has(k)) continue;       // one row per number, not per check
    pausedNumbers.add(k);
    const until = t?.wabaId ? nowThrottled[t.wabaId] : undefined;
    const mins = Math.max(1, Math.round(((until ? Date.parse(until) : Date.now() + BACKOFF_MS) - Date.now()) / 60_000));
    checks.push({
      key: `${k}:throttled`, label: `${t?.name ?? "Number"} — checks paused`,
      ok: true, warn: true, tenantId: c.tenantId,
      detail: `WhatsApp is rate-limiting this business account (#80008), so its checks are paused for about ${mins} more minute(s). Calling it again would extend the limit.`,
    });
  }

  // ── Platform-level checks ───────────────────────────────────────────────────
  //
  // Cron, inbound freshness, LeadSquared and the CRM queue are facts about the
  // deployment, not about any one business. They belong to the company, because
  // the company is the business that operates Mindbird — its cron, its LSQ
  // keys, its queue.
  //
  // So they appear for an owner-scoped call and for the company's own admins,
  // and NOT for a customer, to whom "cron is stale" is both meaningless and a
  // disclosure of platform internals they cannot act on.
  //
  // Which of them, since the owner moved out of the company (see
  // companyInScope above): the platform's rows are filed under the owner's
  // business, the company's own under the company, and a scoped call keeps
  // only its own (the filter at the end).
  if (!platformInScope(tenantId) && !companyInScope(tenantId)) return storeRun(tenantId, checks);
  const PLATFORM = ownerTenantId();

  // Meta's application-level rate limit — one allowance for the whole app, so
  // every workspace on it. Read from Meta's own header, no call of its own.
  // Platform-level: a customer can neither see nor act on it.
  checks.push(usage
    ? {
        key: "meta_app_usage", label: "Meta app rate limit",
        ok: usage.pct < PAUSE_AT, warn: usage.pct >= WARN_AT,
        detail: `${usage.pct}% of the app's hourly Meta allowance used (${sinceWords(usage.at)}). At 100% Meta blocks the app's calls (#4); number health checks pause at ${PAUSE_AT}%. See docs/meta-rate-limits.md.`,
        tenantId: PLATFORM,
      }
    : { key: "meta_app_usage", label: "Meta app rate limit", ok: true, detail: "no counted Meta call in the last hour — usage is low", tenantId: PLATFORM });

  // Cron liveness — process-queue stamps this every tick (per-minute Vercel
  // cron + the */5 GitHub pinger). Stale >10 min = nothing is draining
  // (campaigns, sequences, follow-ups, flow reminders, CRM sync all stopped).
  // Written by the cron as a platform setting; read the same way, or it would
  // depend on which workspace's row happened to exist (platformsettings.ts).
  //
  // cron_last_tick is stamped when the route is CALLED, before any work, so on
  // its own a cron whose every run fails still read healthy (audit WABA-031).
  // cron_last_run is written only when a run finishes: runs that start but
  // have not finished for 15 minutes fail the check.
  const tick = await getPlatformSetting<string>("cron_last_tick", "");
  const lastRun = await getPlatformSetting<{ at?: string } | null>("cron_last_run", null).catch(() => null);
  const finishedAgo = lastRun?.at ? ago(lastRun.at) : null;
  checks.push(!tick
    ? { key: "cron", label: "Cron (queues & follow-ups)", ok: false, detail: "no tick recorded yet — cron never ran on this deployment", tenantId: PLATFORM }
    : ago(tick) > 10
      ? { key: "cron", label: "Cron (queues & follow-ups)", ok: false, detail: `route last invoked ${ago(tick)} min ago — nothing is draining`, tenantId: PLATFORM }
      : finishedAgo !== null && finishedAgo > 15
        ? { key: "cron", label: "Cron (queues & follow-ups)", ok: false, detail: `called ${ago(tick)} min ago, but runs are not finishing: the last one to complete started ${finishedAgo} min ago (see cron logs)`, tenantId: PLATFORM }
        : { key: "cron", label: "Cron (queues & follow-ups)", ok: true, detail: `route invoked ${ago(tick)} min ago${finishedAgo !== null ? `, last run finished (started ${finishedAgo} min ago)` : ""}`, tenantId: PLATFORM });

  // Inbound freshness — informational (traffic-dependent): quiet ≥24h on a
  // line that normally hums is suspicious, but never alert-worthy on its own.
  const inbound = await getSetting<string>("webhook_last_inbound", "");
  checks.push(!inbound
    ? { key: "inbound", label: "Inbound webhooks", ok: true, warn: true, detail: "no inbound recorded yet (heartbeat starts after the next deploy + first message)", tenantId: COMPANY_TENANT_ID }
    : { key: "inbound", label: "Inbound webhooks", ok: true, warn: ago(inbound) > 24 * 60, detail: `last inbound message ${ago(inbound) < 120 ? `${ago(inbound)} min` : `${Math.round(ago(inbound) / 60)} h`} ago`, tenantId: COMPANY_TENANT_ID });

  // Does any live flow strand the person talking to it?
  //
  // A branch that sends a message and then has nowhere to go ends the session
  // and still reports "handled", so the AI stays quiet too: one message, then
  // silence. That is correct for "thanks, goodbye" and catastrophic for an
  // after-hours notice, which is exactly where it was found — the AnalytixLabs
  // chatbot told every out-of-hours visitor the team was offline, promised
  // "let's continue 👇", and dropped them. Nothing failed. No error, no log,
  // a conversation row that looks like every healthy one, and a lost lead for
  // every night and Sunday it ran.
  //
  // The seeded graph is fine and a test proves it. The drift happened in the
  // portal, in the database, which is where the flow people actually talk to
  // lives and where no test can reach. Hence a live check.
  try {
    const audits = await auditActiveFlows();
    if (audits.length) {
      checks.push({
        key: "flow-dead-ends", label: "Chatbot flows", tenantId: COMPANY_TENANT_ID,
        ok: false, warn: false,
        detail: describeDrops(audits),
      });
    }
  } catch (e) {
    // Degrades to a warning rather than a failure: not being able to read the
    // flows says nothing about whether they are sound.
    checks.push({
      key: "flow-dead-ends", label: "Chatbot flows", tenantId: COMPANY_TENANT_ID,
      ok: true, warn: true,
      detail: `Could not be checked: ${e instanceof Error ? e.message : String(e)}`,
    });
  }

  // LeadSquared connectivity — a live authenticated read. Catches a dead or
  // mis-escaped key (the \$ footgun) within the hour, with a WhatsApp alert,
  // instead of surfacing as days of silently missing CRM leads (18–20 Jul).
  if (await lsqConfigured()) {
    const lsq = await lsqHealthCheck();
    checks.push({ key: "lsq", label: "LeadSquared API", ok: lsq.ok, detail: lsq.detail, tenantId: COMPANY_TENANT_ID });
  }

  // CRM sync backlog — dead rows are permanently lost timeline pushes.
  const crm = await crmSyncStats();
  // A deliberate pause fills this queue on purpose. Reporting that as a failing
  // backlog would page somebody hourly for doing what they meant to do — and
  // worse, train them to ignore this check.
  const paused = await lsqPaused();
  checks.push({
    key: "crmsync", label: "LeadSquared sync queue", tenantId: COMPANY_TENANT_ID,
    ok: (crm.dead === 0 && !crm.broken) || paused,
    warn: paused || crm.pending > 200,
    detail: crm.broken
      ? `QUEUE TABLE UNAVAILABLE — failed CRM pushes are being LOST (apply migration 0062_crm_sync.sql): ${crm.broken}`
      : paused
      ? `SYNC PAUSED — ${crm.pending} buffered, nothing is reaching LeadSquared. Resume in Integrations → LeadSquared.`
      : `${crm.pending} pending · ${crm.dead} dead${crm.dead ? " — pushes gave up after retries (key/config?)" : ""}`,
  });

  // Public signup: meant to be open, but closed because it cannot send.
  //
  // signupOpen() requires BOTH the flag and a mail transport that delivers, so
  // setting MINDBIRD_SIGNUP=open without one leaves the page saying "signup is
  // closed" while the operator believes they opened it. The interlock is
  // deliberate — an address nobody can prove is a permanent claim on someone
  // else's login — but it must not be silent, or it reads as a bug.
  {
    const blocked = signupBlockedReason();
    if (blocked) {
      checks.push({
        key: "signup-blocked", label: "Public signup", tenantId: PLATFORM,
        ok: false, warn: true,
        detail: `MINDBIRD_SIGNUP=open, but signup is still CLOSED. ${blocked}`,
      });
    }

    // The opposite state, and it needs saying at least as loudly: signup is
    // OPEN and nothing is proving the addresses it accepts. A temporary
    // testing setting becomes permanent by being invisible, and this one hands
    // out claims on the global login identity while it lasts.
    const unverified = signupUnverifiedWarning();
    if (unverified) {
      checks.push({
        key: "signup-unverified", label: "Public signup", tenantId: PLATFORM,
        ok: false, warn: true,
        detail: unverified,
      });
    }

    // The third state, and the only one nobody chose.
    //
    // The two above are visible by construction: one means signup is shut, the
    // other is a value somebody typed. This one is an open public signup where
    // the confirmation email CANNOT BE SENT AT ALL, and every existing signal
    // says things are fine — signupOpen() is true because the flag is set and
    // Resend answers, signupUnverifiedWarning() is silent for exactly the same
    // reason, and the accounts are created normally. Only the link is dead,
    // and the only place that shows is a server log nobody is reading.
    //
    // That is the precise state the mail interlock exists to prevent: signup
    // open, addresses accepted, nothing proving them. Red rather than amber
    // because the other two are deliberate positions and this is a mistake.
    const deadLink = signupVerifyLinkBroken();
    if (deadLink) {
      checks.push({
        key: "signup-verify-link", label: "Public signup", tenantId: PLATFORM,
        ok: false, warn: false,
        detail: deadLink,
      });
    }
  }

  // The legal pages render whether or not anyone filled in who we are.
  //
  // operator() falls back to the phrase "the operator of this service" for
  // every identity field, so with the environment unset the privacy policy
  // and terms publish successfully, look finished, and say — live, in
  // production, for anyone who reads them — "Contact the operator of this
  // service." That is exactly what was on the site.
  //
  // Nothing fails, which is the problem: there is no error, no 500 and no log
  // line, so the only way this gets noticed is somebody reading their own
  // policy page. Red rather than amber because a privacy notice that does not
  // name its data fiduciary is not a cosmetic gap — India's DPDP Act requires
  // the identity and a named Grievance Officer, and Meta App Review reads the
  // same page.
  const missingLegal = missingLegalIdentity();
  if (missingLegal.length) {
    checks.push({
      key: "legal-identity", label: "Legal pages", tenantId: PLATFORM,
      ok: false, warn: false,
      detail: `The published privacy policy and terms do not say who operates this service. Set ${missingLegal.join(", ")} in the environment — until then the pages read "the operator of this service" and name no Grievance Officer, which the DPDP Act requires, and Meta's App Review reads the same privacy page.`,
    });
  }

  // Renewals that have gone by on a tenant still marked active.
  //
  // The billing sweep deliberately will NOT suspend these: nothing charges
  // anybody yet, so a passed renewal date is a date somebody has not moved,
  // not a failed payment, and acting on it would cut off a customer who paid
  // by bank transfer. Reported rather than acted on, and a warning rather than
  // a failure — a red row for a bookkeeping task teaches people to ignore red
  // rows.
  try {
    const now = new Date();
    const overdue = (await listTenants())
      .filter(t => overdueRenewal(t, now))
      .map(t => ({ tenantId: t.id, name: t.name, renewsAt: t.renewsAt }));
    if (overdue.length) {
      checks.push({
        key: "renewals-overdue", label: "Renewals", tenantId: PLATFORM,
        ok: true, warn: true,
        detail: describeOverdue(overdue, now),
      });
    }
  } catch (e) {
    console.error("[health] renewals", e);
  }

  // Stage 3 — is any row still owned by nobody?
  //
  // asTenantId() reads a null tenant_id as the company, and its own comment
  // gives that reasoning an expiry date: it holds while the company is the
  // only tenant and becomes a way to show one business another's data the
  // moment a second exists. 0098 removes the null rather than the guess.
  //
  // Reported whether or not 0098 has run, because the useful question is
  // "would it apply cleanly?" — and the answer changes the day a second
  // business is onboarded, which is exactly when nobody is looking at this.
  try {
    const [gaps, tenants] = await Promise.all([
      tenantIdGaps(),
      listTenants().catch(() => []),
    ]);
    const live = tenants.filter(t => !t.deletedAt).length || 1;
    checks.push({
      key: "tenant-id-not-null", label: "Row ownership (stage 3)", tenantId: PLATFORM,
      ...stage3Check(gaps, live),
    });
  } catch (e) {
    checks.push({
      key: "tenant-id-not-null", label: "Row ownership (stage 3)", tenantId: PLATFORM,
      ok: false, warn: true,
      detail: `Could not be checked: ${e instanceof Error ? e.message : String(e)}`,
    });
  }

  // There used to be a second legal row here ("Privacy & terms", key
  // legal-pages). It tested the company name and contact email, both of which
  // "Legal pages" (legal-identity, above) already requires, so it could only
  // ever appear alongside it: the same gap, said twice, both red (15 Dec 2026).
  // Its one extra point, Meta App Review, is now in legal-identity's wording.

  // Is the request limiter actually counting?
  //
  // It does not fail closed: if the counter cannot be read the request is
  // allowed by a per-instance fallback, because every surface it protects
  // needs the database on its very next line and refusing would convert an
  // outage into a different outage.
  //
  // The cost of that choice is that an unapplied 0094 looks exactly like a
  // working limiter — the public widget accepts every message and runs an LLM
  // for each one, and nothing anywhere says the protection is off. A security
  // control that fails silently is worse than none, because it is believed. So
  // the board asks it directly, with a bucket that is never allowed to pass.
  //
  // The probe reads `degraded` BEFORE it reads `allowed`, and the order is the
  // whole point. The fallback refuses a zero limit too, so a limiter answering
  // from one lambda's memory looks identical to a working one from the outside
  // — which would have turned the outage this board exists to surface into a
  // green row.
  try {
    const probe = await rateLimit("health:probe", { limit: 0, windowSec: 1 });
    checks.push(probe.degraded
      ? {
          key: "rate-limiter", label: "Request limiter", tenantId: PLATFORM,
          ok: false, warn: true,
          detail: "Running on the per-instance fallback — the shared counter could not be reached, so each serverless instance is limiting only itself and the real ceiling is not being enforced. Usually means 0094_rate_limits.sql is not applied, or the database is unreachable. See the [ratelimit] lines in the logs.",
        }
      : probe.allowed
      ? {
          key: "rate-limiter", label: "Request limiter", tenantId: PLATFORM,
          ok: false, warn: true,
          detail: "NOT counting — a bucket with a limit of zero was allowed through. The public web-chat widget and the integration API are unthrottled. Apply 0094_rate_limits.sql.",
        }
      : {
          key: "rate-limiter", label: "Request limiter", tenantId: PLATFORM,
          ok: true, warn: false,
          detail: "Counting. The widget and the integration API are throttled.",
        });
  } catch (e) {
    checks.push({
      key: "rate-limiter", label: "Request limiter", tenantId: PLATFORM,
      ok: false, warn: true,
      detail: `Could not be checked: ${e instanceof Error ? e.message : String(e)}`,
    });
  }

  // Tenant isolation — can a tenant token actually reach Postgres?
  //
  // This is the check that did not exist on 18 Sep. Enforcement was switched on
  // with a SUPABASE_JWT_SECRET that did not match the project; current_tenant()
  // came back NULL, every RLS policy matched nothing, and every table read back
  // EMPTY with no error anywhere. The only way to discover it was to turn it on
  // and watch the portal go blank.
  //
  // It runs whether or not enforcement is ON, and that is the whole point: it
  // answers "would this work if I switched it on?" BEFORE anyone switches it
  // on. A warn rather than a failure while it is off, because nothing is broken
  // yet — but it is the gate on onboarding a second tenant, so it must be
  // visible rather than discovered.
  if (preflightPossible()) {
    const v = await verifyTenantDb().catch(err => ({
      ok: false as const,
      reason: `preflight threw: ${err instanceof Error ? err.message : String(err)}`,
      fix: "Check the Supabase URL and secret.",
    }));
    checks.push({
      key: "tenant-isolation", label: "Tenant isolation (RLS token)", tenantId: PLATFORM,
      ...isolationCheck(v, enforcementEnabled()),
    });
  } else {
    checks.push({
      key: "tenant-isolation", label: "Tenant isolation (RLS token)", tenantId: PLATFORM,
      ok: false, warn: true,
      detail: "Not configured — SUPABASE_JWT_SECRET is unset, so a second tenant cannot be isolated.",
    });
  }

  // The Meta App Review 2FA bypass, while it is switched on.
  //
  // Reported for as long as META_REVIEW_EMAIL is set, and never as "ok": one
  // account can sign in to this portal with a password alone. That is a
  // deliberate, temporary state and the only thing that makes it safe is that
  // somebody remembers to undo it — so it is on the board rather than left to
  // memory. It is a WARN and not a failure because it was chosen; the point is
  // visibility, not alarm.
  //
  // The account's role is named, because the difference between a reviewer
  // holding a member login and holding an admin login is the difference
  // between a small exposure and a large one.
  const reviewEmail = reviewExemptEmail();
  if (reviewEmail) {
    let role = "unknown — no such user?";
    try {
      const u = (await listUsers()).find(x => x.email.toLowerCase() === reviewEmail);
      role = u ? `${u.role}${u.active ? "" : ", INACTIVE"}` : "no matching user — the bypass currently applies to nobody";
    } catch { /* the warning matters more than the role lookup */ }
    checks.push({
      key: "meta-review-bypass", label: "Meta review 2FA bypass", tenantId: PLATFORM,
      ok: true, warn: true,
      detail: `ON for ${reviewEmail} (role: ${role}) — this account signs in with a password and NO second factor. Remove META_REVIEW_EMAIL from the deployment when App Review is finished.`,
    });
  }

  // ── The stage drip, end to end ──────────────────────────────────────────
  //
  // Every link in that chain has broken at least once in a way that produced
  // no error: the map stored under the wrong key, the poll left in observe
  // while everyone believed it was live, the drip log field never set. A drip
  // that is not running looks exactly like a drip with nobody on it, so it is
  // asserted here rather than assumed — and alerts through the same path as
  // the cron and webhook checks.
  for (const c of await checkStageDrip().catch(() => [])) {
    checks.push({ ...c, tenantId: COMPANY_TENANT_ID });
  }

  return storeRun(tenantId, tenantId ? checks.filter(c => c.tenantId === tenantId) : checks);
}

// ── Hourly alerting (from the cron) ───────────────────────────────────────────
// State transitions only: alert when a check STARTS failing, re-alert if it's
// still failing 6h later, and send one "recovered" note when it heals. The
// alert phone is a setting (Settings → System health); unset = card-only.
//
// Its stamp, its alert state and the alert phone are PLATFORM settings. The
// cron opens one pass per workspace, and read through the workspace-scoped
// getSetting the stamp was per workspace — so this every-number check ran once
// per workspace per hour. The alert phone is the company's (Settings → System
// health), which a customer workspace's pass could not see.
export async function drainHealthAlerts(): Promise<{ checked: boolean; alerts: number; failing: number }> {
  const last = await getPlatformSetting<string>("health_last_check", "");
  if (last && Date.now() - new Date(last).getTime() < 55 * 60_000) return { checked: false, alerts: 0, failing: 0 };
  await setPlatformSetting("health_last_check", new Date().toISOString());

  // Unscoped ON PURPOSE — every tenant's numbers. This runs from the cron, not
  // from a request, so there is no caller whose tenant it could belong to, and
  // the platform operator is exactly who should hear that any customer's token
  // has died. Alerts still go to the single configured alert phone; per-tenant
  // alert routing is a later slice.
  // Forced: this is the one caller whose whole job is to look. Unforced it
  // took the ten-minute cache like any page load, so the hourly alert fired
  // on up-to-ten-minute-old state — and against a stuck cache it would have
  // alerted on frozen data for ever, or stayed silent for ever.
  const checks = await runHealthChecks(undefined, { force: true });
  const state = await getPlatformSetting<Record<string, { failing: boolean; lastAlertAt?: string }>>("health_alert_state", {});
  const alertPhone = ((await getPlatformSetting<string>("alert_phone", "")) || "").replace(/\D/g, "");
  let alerts = 0;

  // Chicken-and-egg guard: if the PRIMARY token is the thing that died, the
  // alert can't leave through it — fall back to any other healthy WhatsApp
  // channel's credentials until one send succeeds.
  const senders: (undefined | { token: string; phoneId: string; wabaId: string })[] = [
    undefined,   // env primary first
    // The company's own numbers only: a customer's number and token must never
    // carry the platform's alerts (9 Dec 2026).
    ...(await listChannels({ allBusinesses: true })).filter(c => c.kind === "whatsapp" && c.active && c.tenantId === COMPANY_TENANT_ID).map(c => ({ token: c.token, phoneId: c.phoneId, wabaId: c.wabaId })),
  ];
  // WhatsApp first, then email. Free text fails outside the 24-hour window,
  // and when the number itself is what broke the alert cannot leave through
  // it; that used to be logged and dropped (audit WABA-011). The owner is the
  // env ADMIN_USER account, an email address.
  const ownerEmail = (process.env.ADMIN_USER ?? "").trim();
  // `tenantId` is the business the check is about. The email log files every
  // send under one; sent with none, 102 alerts sat in it owned by nobody and
  // turned "Row ownership (stage 3)" red, which sent another unowned alert
  // every six hours (15 Dec).
  const alertSend = async (body: string, tenantId: string): Promise<boolean> => {
    if (alertPhone) {
      for (const s of senders) {
        const r = await sendText(alertPhone, body, s);
        if (!r.error) return true;
      }
    }
    if (!/@/.test(ownerEmail)) return false;
    try {
      const { sendMail } = await import("./mail");
      const subject = body.split("\n").slice(0, 2).join(": ").replace(/[^\x20-\x7E]/g, "").trim() || "Mindbird health";
      const r = await sendMail({ to: ownerEmail, subject, text: body, kind: "alert", tenantId });
      return r.ok;
    } catch (e) {
      console.error("[health] alert email failed", e instanceof Error ? e.message : String(e));
      return false;
    }
  };

  for (const c of checks) {
    const prev = state[c.key] ?? { failing: false };
    if (!c.ok) {
      const lastAt = prev.lastAlertAt ? new Date(prev.lastAlertAt).getTime() : 0;
      if (!prev.failing || Date.now() - lastAt > 6 * 3600_000) {
        if (await alertSend(`⚠️ Mindbird health\n${c.label}\n${c.detail}\n\nDetails: Settings → System health`, c.tenantId || COMPANY_TENANT_ID)) {
          alerts++; prev.lastAlertAt = new Date().toISOString();
        } else console.error(`[health] alert not delivered by WhatsApp or email (${c.key})`);
      }
      state[c.key] = { failing: true, lastAlertAt: prev.lastAlertAt };
    } else {
      // Recovery note only for incidents that were actually ANNOUNCED — a
      // failure that predates alerting (or had no alert phone) heals silently.
      if (prev.failing && prev.lastAlertAt) {
        if (!(await alertSend(`✅ Recovered\n${c.label}\n${c.detail}`, c.tenantId || COMPANY_TENANT_ID))) console.error(`[health] recovery note failed (${c.key})`);
      }
      state[c.key] = { failing: false };
    }
  }
  // Prune state for checks that no longer exist (deleted channels) so a
  // re-added number can't inherit a stale failing flag.
  for (const key of Object.keys(state)) if (!checks.some(c => c.key === key)) delete state[key];
  await setPlatformSetting("health_alert_state", state);

  const failing = checks.filter(c => !c.ok);
  if (failing.length) console.error(`[health] failing: ${failing.map(c => `${c.key} (${c.detail})`).join(" | ")}`);
  return { checked: true, alerts, failing: failing.length };
}
