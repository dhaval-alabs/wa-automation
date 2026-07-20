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
import { listChannels } from "./channels";
import { crmSyncStats, lsqHealthCheck, lsqConfigured } from "./leadsquared";
import { sendText } from "./whatsapp";

export interface HealthCheck {
  key: string;            // stable id, used for alert-state transitions
  label: string;
  ok: boolean;
  warn?: boolean;         // ok but degraded (YELLOW quality, quiet inbound, backlog)
  detail: string;
}

const GRAPH = "https://graph.facebook.com/v22.0";
const ago = (iso: string) => Math.round((Date.now() - new Date(iso).getTime()) / 60_000);

async function checkNumber(name: string, phoneId: string, token: string): Promise<HealthCheck> {
  const key = `token:${phoneId}`, label = `${name} — Meta token & number`;
  try {
    const res = await fetch(`${GRAPH}/${phoneId}?fields=status,quality_rating`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
    const data = (await res.json().catch(() => ({}))) as { status?: string; quality_rating?: string; error?: { code?: number; message?: string } };
    if (res.ok) {
      const q = data.quality_rating ?? "?";
      return { key, label, ok: q !== "RED", warn: q === "YELLOW", detail: `status ${data.status ?? "?"}, quality ${q}` };
    }
    const dead = res.status === 401 || data.error?.code === 190;
    return { key, label, ok: false, detail: dead ? `ACCESS TOKEN DEAD — sends AND inbound for this number are broken (${data.error?.message ?? res.status})` : `HTTP ${res.status}: ${data.error?.message ?? ""}` };
  } catch (err) {
    return { key, label, ok: false, detail: `Meta unreachable: ${err instanceof Error ? err.message : String(err)}` };
  }
}

async function checkSubscription(name: string, wabaId: string, token: string, appId?: string | null): Promise<HealthCheck> {
  const key = `webhook:${wabaId}`, label = `${name} — webhook subscription`;
  try {
    const res = await fetch(`${GRAPH}/${wabaId}/subscribed_apps`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
    const data = (await res.json().catch(() => ({}))) as { data?: { whatsapp_business_api_data?: { id?: string; name?: string } }[]; error?: { message?: string } };
    if (!res.ok) return { key, label, ok: false, detail: `HTTP ${res.status}: ${data.error?.message ?? ""}` };
    const apps = data.data ?? [];
    const ours = appId ? apps.some(a => (a.whatsapp_business_api_data?.id ?? "") === appId) : apps.length > 0;
    return {
      key, label, ok: ours,
      detail: ours ? `app subscribed (${apps.map(a => a.whatsapp_business_api_data?.name ?? "?").join(", ")})`
        : apps.length ? `subscribed apps (${apps.map(a => a.whatsapp_business_api_data?.id).join(", ")}) don't include ours (${appId}) — inbound is going elsewhere`
        : "NO app subscribed — inbound webhooks are OFF for this WABA",
    };
  } catch (err) {
    return { key, label, ok: false, detail: `Meta unreachable: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export async function runHealthChecks(): Promise<HealthCheck[]> {
  const checks: HealthCheck[] = [];

  // Every active WhatsApp number (channel rows), plus the env primary when no
  // channel row covers it. Distinct WABAs are subscription-checked once.
  const channels = (await listChannels()).filter(c => c.kind === "whatsapp" && c.active);
  const envPhoneId = process.env.META_WA_PHONE_NUMBER_ID ?? "";
  const targets = channels.map(c => ({ name: c.name, phoneId: c.phoneId, wabaId: c.wabaId, token: c.token, appId: c.appId ?? process.env.META_WA_APP_ID }));
  if (envPhoneId && !channels.some(c => c.phoneId === envPhoneId)) {
    targets.push({ name: "Primary (env)", phoneId: envPhoneId, wabaId: process.env.META_WA_WABA_ID ?? "", token: process.env.META_WA_ACCESS_TOKEN ?? "", appId: process.env.META_WA_APP_ID });
  }
  // Run the Graph checks in PARALLEL — serial 8s timeouts across several
  // numbers would blow the admin route's budget exactly when Meta is down.
  const seenWaba = new Set<string>();
  const jobs: Promise<HealthCheck>[] = [];
  for (const t of targets) {
    if (!t.phoneId || !t.token) continue;
    jobs.push(checkNumber(t.name, t.phoneId, t.token));
    if (t.wabaId && !seenWaba.has(t.wabaId)) {
      seenWaba.add(t.wabaId);
      jobs.push(checkSubscription(t.name, t.wabaId, t.token, t.appId));
    }
  }
  checks.push(...(await Promise.all(jobs)));

  // Cron liveness — process-queue stamps this every tick (per-minute Vercel
  // cron + the */5 GitHub pinger). Stale >10 min = nothing is draining
  // (campaigns, sequences, follow-ups, flow reminders, CRM sync all stopped).
  const tick = await getSetting<string>("cron_last_tick", "");
  checks.push(!tick
    ? { key: "cron", label: "Cron (queues & follow-ups)", ok: false, detail: "no tick recorded yet — cron never ran on this deployment" }
    : { key: "cron", label: "Cron (queues & follow-ups)", ok: ago(tick) <= 10, detail: `route invoked ${ago(tick)} min ago (heartbeat — individual drains can still error; see cron logs)` });

  // Inbound freshness — informational (traffic-dependent): quiet ≥24h on a
  // line that normally hums is suspicious, but never alert-worthy on its own.
  const inbound = await getSetting<string>("webhook_last_inbound", "");
  checks.push(!inbound
    ? { key: "inbound", label: "Inbound webhooks", ok: true, warn: true, detail: "no inbound recorded yet (heartbeat starts after the next deploy + first message)" }
    : { key: "inbound", label: "Inbound webhooks", ok: true, warn: ago(inbound) > 24 * 60, detail: `last inbound message ${ago(inbound) < 120 ? `${ago(inbound)} min` : `${Math.round(ago(inbound) / 60)} h`} ago` });

  // LeadSquared connectivity — a live authenticated read. Catches a dead or
  // mis-escaped key (the \$ footgun) within the hour, with a WhatsApp alert,
  // instead of surfacing as days of silently missing CRM leads (18–20 Jul).
  if (lsqConfigured()) {
    const lsq = await lsqHealthCheck();
    checks.push({ key: "lsq", label: "LeadSquared API", ok: lsq.ok, detail: lsq.detail });
  }

  // CRM sync backlog — dead rows are permanently lost timeline pushes.
  const crm = await crmSyncStats();
  checks.push({
    key: "crmsync", label: "LeadSquared sync queue",
    ok: crm.dead === 0 && !crm.broken, warn: crm.pending > 200,
    detail: crm.broken
      ? `QUEUE TABLE UNAVAILABLE — failed CRM pushes are being LOST (apply migration 0062_crm_sync.sql): ${crm.broken}`
      : `${crm.pending} pending · ${crm.dead} dead${crm.dead ? " — pushes gave up after retries (key/config?)" : ""}`,
  });

  return checks;
}

// ── Hourly alerting (from the cron) ───────────────────────────────────────────
// State transitions only: alert when a check STARTS failing, re-alert if it's
// still failing 6h later, and send one "recovered" note when it heals. The
// alert phone is a setting (Settings → System health); unset = card-only.
export async function drainHealthAlerts(): Promise<{ checked: boolean; alerts: number; failing: number }> {
  const last = await getSetting<string>("health_last_check", "");
  if (last && Date.now() - new Date(last).getTime() < 55 * 60_000) return { checked: false, alerts: 0, failing: 0 };
  await setSetting("health_last_check", new Date().toISOString());

  const checks = await runHealthChecks();
  const state = await getSetting<Record<string, { failing: boolean; lastAlertAt?: string }>>("health_alert_state", {});
  const alertPhone = ((await getSetting<string>("alert_phone", "")) || "").replace(/\D/g, "");
  let alerts = 0;

  // Chicken-and-egg guard: if the PRIMARY token is the thing that died, the
  // alert can't leave through it — fall back to any other healthy WhatsApp
  // channel's credentials until one send succeeds.
  const senders: (undefined | { token: string; phoneId: string; wabaId: string })[] = [
    undefined,   // env primary first
    ...(await listChannels()).filter(c => c.kind === "whatsapp" && c.active).map(c => ({ token: c.token, phoneId: c.phoneId, wabaId: c.wabaId })),
  ];
  const alertSend = async (body: string): Promise<boolean> => {
    for (const s of senders) {
      const r = await sendText(alertPhone, body, s);
      if (!r.error) return true;
    }
    return false;
  };

  for (const c of checks) {
    const prev = state[c.key] ?? { failing: false };
    if (!c.ok) {
      const lastAt = prev.lastAlertAt ? new Date(prev.lastAlertAt).getTime() : 0;
      if (alertPhone && (!prev.failing || Date.now() - lastAt > 6 * 3600_000)) {
        if (await alertSend(`⚠️ Alabs Connect health\n${c.label}\n${c.detail}\n\nDetails: Settings → System health`)) {
          alerts++; prev.lastAlertAt = new Date().toISOString();
        } else console.error(`[health] alert send failed on ALL numbers (${c.key})`);
      }
      state[c.key] = { failing: true, lastAlertAt: prev.lastAlertAt };
    } else {
      // Recovery note only for incidents that were actually ANNOUNCED — a
      // failure that predates alerting (or had no alert phone) heals silently.
      if (prev.failing && prev.lastAlertAt && alertPhone) {
        if (!(await alertSend(`✅ Recovered\n${c.label}\n${c.detail}`))) console.error(`[health] recovery note failed (${c.key})`);
      }
      state[c.key] = { failing: false };
    }
  }
  // Prune state for checks that no longer exist (deleted channels) so a
  // re-added number can't inherit a stale failing flag.
  for (const key of Object.keys(state)) if (!checks.some(c => c.key === key)) delete state[key];
  await setSetting("health_alert_state", state);

  const failing = checks.filter(c => !c.ok);
  if (failing.length) console.error(`[health] failing: ${failing.map(c => `${c.key} (${c.detail})`).join(" | ")}`);
  return { checked: true, alerts, failing: failing.length };
}
