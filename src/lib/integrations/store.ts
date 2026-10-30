// A business's connected tools: wa_integrations and its event log (0115).
//
// Everything a browser may see comes out of here without secrets. The tool's
// own credentials and this connection's inbound token are one encrypted blob;
// the token is found again by its sha256, because the webhook that carries it
// arrives before anybody is signed in.

import { createHash, randomBytes } from "crypto";
import { db, serviceDb } from "../supabase";
import { encryptValue, decryptValue } from "../tenantsecrets";

export type IntegrationStatus = "connected" | "paused";

export interface Integration {
  id: string;
  tenantId: string;
  kind: string;
  status: IntegrationStatus;
  config: Record<string, string>;
  lastEventAt: string | null;
  lastEventKey: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  createdAt: string;
  createdBy: string;
}

/** The decrypted half: this connection's inbound token, and the tool's credentials by field key. */
export type IntegrationSecrets = Record<string, string> & { token: string };

export interface IntegrationEvent {
  id: string;
  eventKey: string;
  outcome: "received" | "processed" | "ignored" | "duplicate" | "failed";
  detail: string | null;
  phoneLast4: string | null;
  createdAt: string;
}

const PUBLIC_COLUMNS = "id,tenant_id,kind,status,config,last_event_at,last_event_key,last_error,last_error_at,created_at,created_by";

function mapRow(r: Record<string, unknown>): Integration {
  return {
    id: r.id as string,
    tenantId: r.tenant_id as string,
    kind: r.kind as string,
    status: (r.status as IntegrationStatus) ?? "connected",
    config: (r.config as Record<string, string>) ?? {},
    lastEventAt: (r.last_event_at as string | null) ?? null,
    lastEventKey: (r.last_event_key as string | null) ?? null,
    lastError: (r.last_error as string | null) ?? null,
    lastErrorAt: (r.last_error_at as string | null) ?? null,
    createdAt: r.created_at as string,
    createdBy: (r.created_by as string) ?? "",
  };
}

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(24).toString("base64url");

// Every admin-side read and write names its tenant, rather than trusting the
// database to confine it. With tenant isolation switched on the filter is
// redundant; with it off, db() is the service client and the filter is the
// only thing keeping one business's connections — and their secrets — from
// another business's admin.

/** The business's connections. Empty before 0115, rather than an error. */
export async function listIntegrations(tenantId: string): Promise<Integration[]> {
  const { data, error } = await db().from("wa_integrations").select(PUBLIC_COLUMNS).eq("tenant_id", tenantId).order("created_at");
  if (error) return [];
  return ((data ?? []) as Record<string, unknown>[]).map(mapRow);
}

async function rowWithSecrets(tenantId: string, kind: string): Promise<{ row: Integration; secrets: IntegrationSecrets } | null> {
  const { data, error } = await db().from("wa_integrations").select(`${PUBLIC_COLUMNS},secret_enc`).eq("tenant_id", tenantId).eq("kind", kind).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const r = data as Record<string, unknown>;
  return { row: mapRow(r), secrets: JSON.parse(decryptValue(r.secret_enc as string)) as IntegrationSecrets };
}

/** This business's connection to `kind` with its secrets — server-side only, never sent to a browser. */
export async function getIntegrationWithSecrets(tenantId: string, kind: string) {
  return rowWithSecrets(tenantId, kind);
}

/** A fresh, unguessable token for a connection's webhook URL. */
export const newInboundToken = () => newToken();

/**
 * Save a connection with its FINAL settings and secrets — the caller has
 * already merged what was stored with what was typed and checked them with the
 * tool, so nothing half-verified is ever written.
 */
export async function saveIntegration(p: {
  tenantId: string; kind: string; config: Record<string, string>; secrets: IntegrationSecrets; actor: string; existingId?: string | null;
}): Promise<Integration> {
  const row = {
    tenant_id: p.tenantId,
    kind: p.kind,
    config: p.config,
    secret_enc: encryptValue(JSON.stringify(p.secrets)),
    inbound_token_hash: hashToken(p.secrets.token),
    updated_at: new Date().toISOString(),
    last_error: null, last_error_at: null,
    ...(p.existingId ? {} : { created_by: p.actor, status: "connected" }),
  };
  const q = p.existingId
    ? db().from("wa_integrations").update(row).eq("id", p.existingId).eq("tenant_id", p.tenantId)
    : db().from("wa_integrations").insert(row);
  const { data, error } = await q.select(PUBLIC_COLUMNS).single();
  if (error) {
    if (/wa_integrations/.test(error.message) && /exist|schema cache/.test(error.message)) {
      throw new Error("Integrations need migration 0115_integrations.sql — apply it in Supabase, then try again.");
    }
    throw new Error(error.message);
  }
  return mapRow(data as Record<string, unknown>);
}

export async function setIntegrationPaused(tenantId: string, kind: string, paused: boolean): Promise<void> {
  const { error } = await db().from("wa_integrations")
    .update({ status: paused ? "paused" : "connected", updated_at: new Date().toISOString() }).eq("tenant_id", tenantId).eq("kind", kind);
  if (error) throw new Error(error.message);
}

export async function deleteIntegration(tenantId: string, kind: string): Promise<void> {
  const { error } = await db().from("wa_integrations").delete().eq("tenant_id", tenantId).eq("kind", kind);
  if (error) throw new Error(error.message);
}

export async function recentEvents(tenantId: string, integrationId: string, limit = 20): Promise<IntegrationEvent[]> {
  const { data, error } = await db().from("wa_integration_events")
    .select("id,event_key,outcome,detail,phone_last4,created_at")
    .eq("tenant_id", tenantId).eq("integration_id", integrationId).order("created_at", { ascending: false }).limit(limit);
  if (error) return [];
  return ((data ?? []) as Record<string, unknown>[]).map(r => ({
    id: r.id as string, eventKey: r.event_key as string, outcome: r.outcome as IntegrationEvent["outcome"],
    detail: (r.detail as string | null) ?? null, phoneLast4: (r.phone_last4 as string | null) ?? null, createdAt: r.created_at as string,
  }));
}

// ── The inbound path: no session, so these use the service client and name
// the tenant explicitly on every write. ──────────────────────────────────────

/** The connection a webhook URL belongs to, with its secrets. Unscoped: it is how the tenant is found. */
export async function findByToken(token: string): Promise<{ row: Integration; secrets: IntegrationSecrets } | null> {
  if (!token || token.length < 20 || token.length > 100) return null;
  const { data, error } = await serviceDb().from("wa_integrations")
    .select(`${PUBLIC_COLUMNS},secret_enc`).eq("inbound_token_hash", hashToken(token)).maybeSingle();
  if (error || !data) return null;
  const r = data as Record<string, unknown>;
  try {
    return { row: mapRow(r), secrets: JSON.parse(decryptValue(r.secret_enc as string)) as IntegrationSecrets };
  } catch {
    return null;
  }
}

/**
 * Claim one delivery. False when the tool already delivered this id — every
 * tool retries, and a retried order must not send its confirmation twice.
 */
export async function claimEvent(i: Integration, e: { externalId: string | null; eventKey: string; phone: string }): Promise<string | null> {
  const { data, error } = await serviceDb().from("wa_integration_events").insert({
    tenant_id: i.tenantId, integration_id: i.id, external_id: e.externalId, event_key: e.eventKey,
    outcome: "received", phone_last4: e.phone ? e.phone.slice(-4) : null,
  }).select("id").single();
  if (error) {
    if ((error as { code?: string }).code !== "23505") throw new Error(error.message);
    // Delivered before. Only a delivery that FAILED may run again — that is
    // what the tool's retry is for — and the conditional update means two
    // retries racing cannot both take it.
    const { data: again } = await serviceDb().from("wa_integration_events")
      .update({ outcome: "received", detail: null })
      .eq("integration_id", i.id).eq("external_id", e.externalId ?? "").eq("outcome", "failed")
      .select("id");
    return ((again ?? []) as { id: string }[])[0]?.id ?? null;
  }
  return (data as { id: string }).id;
}

// ── The outbound path: an event in Mindbird, told to the business's tools ───

/**
 * This business's live (not paused) connections to `kinds`, with their
 * credentials. Service client with the tenant named: it runs after the
 * response, where no session vouches for anyone. Empty before 0115, or when a
 * row cannot be decrypted, rather than an error that could reach a webhook.
 */
export async function connectedWithSecrets(tenantId: string, kinds: string[]): Promise<{ row: Integration; secrets: IntegrationSecrets }[]> {
  if (!kinds.length) return [];
  const { data, error } = await serviceDb().from("wa_integrations")
    .select(`${PUBLIC_COLUMNS},secret_enc`).eq("tenant_id", tenantId).in("kind", kinds).eq("status", "connected");
  if (error) return [];
  return ((data ?? []) as Record<string, unknown>[]).flatMap(r => {
    try { return [{ row: mapRow(r), secrets: JSON.parse(decryptValue(r.secret_enc as string)) as IntegrationSecrets }]; }
    catch { return []; }
  });
}

export async function settleEvent(eventId: string, outcome: IntegrationEvent["outcome"], detail: string): Promise<void> {
  await serviceDb().from("wa_integration_events").update({ outcome, detail: detail.slice(0, 500) }).eq("id", eventId);
}

export async function noteActivity(i: Integration, p: { eventKey?: string; error?: string | null }): Promise<void> {
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = p.error
    ? { last_error: p.error.slice(0, 500), last_error_at: now }
    : { last_event_at: now, last_event_key: p.eventKey ?? null, last_error: null, last_error_at: null };
  await serviceDb().from("wa_integrations").update(patch).eq("id", i.id).eq("tenant_id", i.tenantId);
}
