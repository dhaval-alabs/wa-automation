import { featureGate } from "@/lib/featuregate";
import { lsqConfigured } from "@/lib/leadsquared";
import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import { logActivity } from "@/lib/team";
import { trackingOrigin } from "@/lib/links";
import { CATALOG_BY_ID, CONNECTABLE, type OutboundEventKey } from "@/lib/integrations/catalog";
import { PROVIDERS } from "@/lib/integrations/providers";
import { OUTBOUND_PROVIDERS } from "@/lib/integrations/outbound";
import { LINKED_PROVIDERS } from "@/lib/integrations/linked";
import { googleRobotEmail } from "@/lib/integrations/google/auth";
import {
  listIntegrations, getIntegrationWithSecrets, saveIntegration, setIntegrationPaused, deleteIntegration,
  recentEvents, newInboundToken, type IntegrationSecrets,
} from "@/lib/integrations/store";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

// The Integrations tab's API. Admins only: connecting a store or a payment
// gateway decides what gets messaged to customers, and the setup details shown
// here (webhook URL, generated secret) are credentials.
//
// What leaves this route: each connection's settings, status, recent events,
// its webhook URL and any secret Mindbird generated for the business to paste
// into the tool. Never a credential the business typed — only which ones are
// stored.
//
// Two directions share it. Most tools send events IN (a webhook URL to paste);
// Slack and the CRMs are sent events OUT (src/lib/integrations/outbound.ts) —
// no URL, just credentials and which events to send. Google Calendar is used
// BY Mindbird (linked.ts): no URL and no events, only a live access check.
// Google Sheets is both: events out, and rows in by polling (sheetwatch.ts).

const origin = (req: Request) => {
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  return trackingOrigin(host ? `${req.headers.get("x-forwarded-proto") || "https"}://${host}` : null);
};
const webhookUrlFor = (base: string | null, token: string) => (base ? `${base}/api/integrations/${token}` : "");

// The signed-in admin's business. Every store call below is filtered by it.
// Throws rather than guessing: scoped() already 401s a request with no live
// user, and falling back to the company would show it the company's tools.
const tenantOf = async () => {
  const t = (await currentUser())?.tenantId;
  if (!t) throw new Error("No signed-in business on this request.");
  return t;
};

export const GET = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const base = origin(req);
  const tenantId = await tenantOf();
  const rows = await listIntegrations(tenantId);
  const integrations = await Promise.all(rows.map(async row => {
    const full = await getIntegrationWithSecrets(tenantId, row.kind).catch(() => null);
    const entry = CATALOG_BY_ID.get(row.kind);
    const secrets = full?.secrets ?? ({ token: "" } as IntegrationSecrets);
    return {
      ...row,
      webhookUrl: secrets.token && !entry?.sends && !LINKED_PROVIDERS[row.kind] ? webhookUrlFor(base, secrets.token) : "",
      generated: entry?.generated ? { key: entry.generated.key, value: secrets[entry.generated.key] ?? "" } : null,
      storedSecrets: Object.keys(secrets).filter(k => k !== "token" && k !== entry?.generated?.key && secrets[k]),
      events: await recentEvents(tenantId, row.id, 15),
    };
  }));
  // LeadSquared runs on the tenant secrets it always has; the tab shows it as
  // connected when its keys are set.
  // Same answer as Settings → credentials and as the sync itself: every key
  // AND the activity code. Counting keys alone said "connected" for a set-up
  // that could not post a single activity.
  const leadsquared = await lsqConfigured().catch(() => false);
  // The address a business shares a Google Sheet or Calendar with. Public by
  // design (it is typed into Google's Share dialog); the key never leaves.
  return NextResponse.json({ integrations, builtin: { leadsquared }, publicUrl: !!base, googleShareEmail: googleRobotEmail() });
});

// POST { kind, config, secrets } — connect a tool, or change its settings.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { kind?: string; config?: Record<string, unknown>; secrets?: Record<string, unknown> };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const kind = String(body.kind ?? "");
  const entry = CATALOG_BY_ID.get(kind);
  const provider = PROVIDERS[kind];
  const outbound = OUTBOUND_PROVIDERS[kind];
  const linked = LINKED_PROVIDERS[kind];
  if (!entry || !(provider || outbound || linked) || !CONNECTABLE.has(kind)) return NextResponse.json({ error: "That integration can't be connected yet." }, { status: 400 });
  // Plan gate: Google Sheets is on every plan; every other connector needs Growth.
  if (kind !== "google_sheets") { const gate = await featureGate("integrations"); if (gate) return gate; }

  // Only a tool that sends us events needs Mindbird's public address.
  const base = origin(req);
  if (!base && !outbound && !linked) return NextResponse.json({ error: "Mindbird has no public address to give the tool (NEXT_PUBLIC_SITE_URL). Set it, then connect." }, { status: 400 });

  // Only the fields the catalogue declares, so nothing else rides along into
  // the stored config or the encrypted secrets.
  const fields = entry.fields ?? [];
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "").slice(0, 2000);
  const config: Record<string, string> = {};
  const typed: Record<string, string> = {};
  for (const f of fields) {
    const v = str((f.secret ? body.secrets : body.config)?.[f.key]);
    if (f.secret) { if (v) typed[f.key] = v; } else if (v) config[f.key] = v;
  }

  // A tool Mindbird sends to: which of its events go out. Only the ones it
  // supports; none ticked is a mistake, not "send nothing".
  if (entry.sends) {
    const raw = body.config?.events;
    const asked = (Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : entry.sends).map(v => String(v).trim());
    const events = entry.sends.filter(k => asked.includes(k as OutboundEventKey));
    if (!events.length && !entry.sendsOptional) return NextResponse.json({ error: "Pick at least one event to send." }, { status: 400 });
    config.events = events.length ? events.join(",") : "none";
  }

  const tenantId = await tenantOf();
  const existing = await getIntegrationWithSecrets(tenantId, kind).catch(() => null);
  const secrets: IntegrationSecrets = { ...(existing?.secrets ?? { token: newInboundToken() }), ...typed };
  if (entry.generated && !secrets[entry.generated.key]) secrets[entry.generated.key] = randomBytes(24).toString("base64url");

  const missing = fields.filter(f => f.required && !(f.secret ? secrets[f.key] : config[f.key])).map(f => f.label);
  if (missing.length) return NextResponse.json({ error: `Missing: ${missing.join(", ")}.` }, { status: 400 });

  // Checked with the tool BEFORE anything is saved: a key that does not work
  // must not replace one that does.
  let detail = "Connected.";
  let finalConfig = { ...(existing?.row.config ?? {}), ...config };
  for (const f of fields) if (!f.secret && !config[f.key]) delete finalConfig[f.key];
  if (outbound) {
    const outcome = await outbound.connect({ config: finalConfig, secrets });
    if (!outcome.ok) return NextResponse.json({ error: outcome.detail }, { status: 400 });
    detail = outcome.detail;
    finalConfig = { ...finalConfig, ...(outcome.config ?? {}) };
  } else if (linked) {
    const outcome = await linked.connect({ config: finalConfig });
    if (!outcome.ok) return NextResponse.json({ error: outcome.detail }, { status: 400 });
    detail = outcome.detail;
    finalConfig = { ...finalConfig, ...(outcome.config ?? {}) };
  } else if (provider.connect) {
    const outcome = await provider.connect({ webhookUrl: webhookUrlFor(base, secrets.token), config: finalConfig, secrets });
    if (!outcome.ok) return NextResponse.json({ error: outcome.detail }, { status: 400 });
    detail = outcome.detail;
    finalConfig = { ...finalConfig, ...(outcome.config ?? {}) };
    Object.assign(secrets, outcome.secrets ?? {});
  }

  try {
    const actor = (await currentUser())?.email ?? "";
    const integration = await saveIntegration({ tenantId, kind, config: finalConfig, secrets, actor, existingId: existing?.row.id ?? null });
    logActivity(await currentUser(), existing ? "integration.update" : "integration.connect", entry.name);
    return NextResponse.json({ success: true, detail, integration, webhookUrl: outbound || linked ? "" : webhookUrlFor(base, secrets.token) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
});

// PATCH { kind, paused } — pause or resume; { kind, test: true } — send a test. A paused connection still answers
// the tool with 200, so the tool does not disable its webhook.
export const PATCH = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { kind?: string; paused?: boolean; test?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const entry = CATALOG_BY_ID.get(String(body.kind ?? ""));
  if (!entry) return NextResponse.json({ error: "Unknown integration" }, { status: 400 });

  // { kind, test: true } — "Send a test": the tool's live check again, with
  // what is saved. For Slack that posts a message in the channel; for a CRM it
  // proves the key still works, without creating anyone.
  if (body.test === true) {
    const outbound = OUTBOUND_PROVIDERS[entry.id] ?? LINKED_PROVIDERS[entry.id];
    if (!outbound) return NextResponse.json({ error: "Only tools Mindbird sends to or reads from can be checked from here." }, { status: 400 });
    const saved = await getIntegrationWithSecrets(await tenantOf(), entry.id).catch(() => null);
    if (!saved) return NextResponse.json({ error: `${entry.name} is not connected.` }, { status: 404 });
    const outcome = await outbound.connect({ config: saved.row.config, secrets: saved.secrets });
    return NextResponse.json(outcome.ok ? { success: true, detail: outcome.detail } : { error: outcome.detail }, { status: outcome.ok ? 200 : 400 });
  }

  if (typeof body.paused !== "boolean") return NextResponse.json({ error: "kind and paused are required" }, { status: 400 });
  try {
    await setIntegrationPaused(await tenantOf(), entry.id, body.paused);
    logActivity(await currentUser(), body.paused ? "integration.pause" : "integration.resume", entry.name);
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
});

// DELETE ?kind= — disconnect. Whatever Mindbird set up inside the tool
// (Calendly's subscription) is removed first, best-effort.
export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const kind = new URL(req.url).searchParams.get("kind") ?? "";
  const entry = CATALOG_BY_ID.get(kind);
  if (!entry) return NextResponse.json({ error: "Unknown integration" }, { status: 400 });
  try {
    const tenantId = await tenantOf();
    const existing = await getIntegrationWithSecrets(tenantId, kind).catch(() => null);
    if (existing) await PROVIDERS[kind]?.disconnect?.(existing.row.config, existing.secrets).catch(() => undefined);
    await deleteIntegration(tenantId, kind);
    logActivity(await currentUser(), "integration.disconnect", entry.name);
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
});
