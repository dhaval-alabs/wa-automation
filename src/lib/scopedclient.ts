// Every query db() hands out inside a business's context is that business's.
//
// ── Why this exists ──────────────────────────────────────────────────────────
//
// 9 Dec 2026: Analytix Labs → Settings → Team listed MindBird.in's and Alabs AI
// Pvt Ltd's people. The company runs on the unconfined service client
// (tenantcontext.ts runAsCompany), and with the isolation switch off so does
// every business. Isolation therefore rested on each query remembering its own
// `.eq("tenant_id", …)`, and one that forgot leaked every business's rows.
// Fixes went in one query at a time (ownRows, ownedBy, per-route filters) and
// the next forgotten one leaked again.
//
// So the filter is no longer each query's job. db() wraps its client in this
// whenever a business is doing the work, and then:
//   - select / update / delete on a business-owned table carry
//     tenant_id = <that business>;
//   - insert / upsert stamp tenant_id = <that business> on rows that omit it;
//   - a write that NAMES another business is refused before it is sent.
//
// Outside any business — cron housekeeping, the owner console, sign-in,
// webhook routing before the business is known — db() is unchanged. Work that
// is cross-business on purpose says so: serviceDb(), or runUnscoped().
//
// For a business on the confined client (isolation on) this duplicates what
// Postgres already enforces, which costs nothing and still holds if a policy
// is ever dropped.
//
// It imports nothing: supabase.ts is reached from client bundles.

/**
 * Tables with a tenant_id column, from the live schema (9 Dec 2026, 86 tables).
 * A new table must be added here or to PLATFORM_TABLES; company-isolation.test.ts
 * fails on any table the code uses that is in neither.
 */
export const BUSINESS_TABLES: ReadonlySet<string> = new Set([
  "contacts", "fee_installments", "fee_messages", "fee_payment_links", "fee_payments", "fee_settings",
  "kb_chunks", "kb_concepts", "kb_documents", "mcp_idempotency", "mcp_proposals",
  "tenant_api_keys", "tenant_audit", "tenant_secrets",
  "wa_activity_log", "wa_ad_campaign_map", "wa_ad_drafts", "wa_ad_flow_triggers", "wa_ad_rules", "wa_ads_daily",
  "wa_ai_agents", "wa_ai_conv_daily", "wa_ai_functions", "wa_ai_prompts", "wa_ai_spend", "wa_ai_usage",
  "wa_api_rules", "wa_batch_members", "wa_batches", "wa_campaigns", "wa_carts", "wa_channels", "wa_consent_log",
  "wa_contact_events", "wa_contact_records", "wa_conv_messages", "wa_conversation_notes",
  "wa_conversation_owner_history", "wa_conversations", "wa_creative_refs", "wa_creatives", "wa_crm_lookups" /* 0138 */, "wa_crm_session",
  "wa_crm_stage_seen" /* 0139 */,
  "wa_crm_sync", "wa_email_log", "wa_fb_comment_log", "wa_fb_comment_rules", "wa_feedback", "wa_flow_arms",
  "wa_flow_sessions", "wa_flows", "wa_form_links", "wa_form_responses", "wa_grounding_audits", "wa_growth_tools",
  "wa_handle_entry_points", "wa_handle_sources", "wa_ig_comment_log", "wa_ig_comment_rules", "wa_ig_follow_gates",
  "wa_integration_events", "wa_integrations", "wa_links", "wa_media_files", "wa_message_archive", "wa_optouts",
  "wa_orders", "wa_otp_codes", "wa_pipeline_stages", "wa_portal_campaigns", "wa_products", "wa_quick_replies",
  "wa_router_events", "wa_rule_sends", "wa_scheduled_sends", "wa_semantic_cache", "wa_send_daily", "wa_send_log",
  "wa_send_queue", "wa_sequence_enrollments", "wa_sequence_steps", "wa_sequences", "wa_session_refs", "wa_settings",
  "wa_template_meta", "wa_tenant_addons", "wa_users",
]);

/**
 * Tables with NO tenant_id: platform-wide (tenants, plans, add-on catalogue,
 * webhook dedup, rate limits, sign-in throttle), per-login credentials keyed by
 * email (2FA, passkeys, recovery), and two campaign views keyed by campaign id.
 * db() leaves these alone; the code reading them filters by account or campaign.
 */
export const PLATFORM_TABLES: ReadonlySet<string> = new Set([
  "tenants", "wa_addons", "wa_campaign_delivery_stats", "wa_campaign_failure_reasons", "wa_login_attempts",
  "wa_plans", "wa_rate_limits", "wa_user_2fa", "wa_user_passkeys", "wa_user_recovery", "wa_webhook_dedup",
]);

// Which business the current work belongs to. Registered by tenantcontext.ts
// (server only, it needs node:async_hooks); unregistered means no context can
// exist, so "no business" is exact.
type ScopeResolver = () => string | null;
let resolveScopeTenant: ScopeResolver | null = null;

export function setScopeTenantResolver(fn: ScopeResolver): void {
  resolveScopeTenant = fn;
}

/** The business db() confines queries to, or null outside one. */
export function scopeTenant(): string | null {
  try { return resolveScopeTenant?.() ?? null; } catch { return null; }
}

type Row = Record<string, unknown>;
type AnyFn = (...args: unknown[]) => unknown;

function refuse(table: string): never {
  throw new Error(`Refused: a write to ${table} named another business than the one doing the work.`);
}

function stamp(table: string, tenantId: string, rows: unknown): unknown {
  const one = (r: unknown): unknown => {
    if (!r || typeof r !== "object") return r;
    const row = r as Row;
    if (row.tenant_id !== undefined && row.tenant_id !== null && row.tenant_id !== tenantId) refuse(table);
    return { ...row, tenant_id: tenantId };
  };
  return Array.isArray(rows) ? rows.map(one) : one(rows);
}

function scopeTable(builder: object, table: string, tenantId: string): object {
  return new Proxy(builder, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (typeof value !== "function") return value;
      const fn = value as AnyFn;
      switch (prop) {
        case "select":
        case "delete":
          return (...args: unknown[]) => (fn.apply(target, args) as { eq: AnyFn }).eq("tenant_id", tenantId);
        case "update":
          return (patch: unknown, ...rest: unknown[]) => {
            const p = patch as Row | null;
            if (p && p.tenant_id !== undefined && p.tenant_id !== tenantId) refuse(table);
            return (fn.apply(target, [patch, ...rest]) as { eq: AnyFn }).eq("tenant_id", tenantId);
          };
        case "insert":
        case "upsert":
          return (rows: unknown, ...rest: unknown[]) => fn.apply(target, [stamp(table, tenantId, rows), ...rest]);
        default:
          return fn.bind(target);
      }
    },
  });
}

/** `client`, with every query on a business-owned table confined to `tenantId`. */
export function scopeToBusiness<C extends object>(client: C, tenantId: string): C {
  return new Proxy(client, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (prop === "from" && typeof value === "function") {
        return (table: string) => {
          const builder = (value as AnyFn).call(target, table) as object;
          return BUSINESS_TABLES.has(table) ? scopeTable(builder, table, tenantId) : builder;
        };
      }
      return typeof value === "function" ? (value as AnyFn).bind(target) : value;
    },
  });
}
