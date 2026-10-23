// Whose request may use the company's own Meta credentials.
//
// META_WA_ACCESS_TOKEN, META_WA_WABA_ID, META_ADS_ACCESS_TOKEN and
// META_AD_ACCOUNT_ID are AnalytixLabs' accounts. They are the fallback when a
// call names no channel, which made them the fallback for EVERY workspace: a
// trial tenant's admin who left channelId off could list, rename or delete the
// company's WhatsApp forms and templates, and pause, re-budget or duplicate the
// company's ad campaigns, all with the company's token.
//
// The rule: the env accounts belong to the company workspace, and to work that
// has no signed-in caller at all (cron, webhooks, the owner console), which is
// what they were always used for. A request from any other workspace gets no
// credentials, and the call fails with "not configured" — the same answer it
// would get on a deployment with no env token. Tenants use their own channels.
import { callerTenantId } from "./tenantstore";
import { COMPANY_TENANT_ID } from "./tenant";

export function platformCredsAllowed(): boolean {
  const t = callerTenantId();
  return t === null || t === COMPANY_TENANT_ID;
}

/** A Graph node id taken from a request: digits only, so it cannot be steered at another path. */
export function isGraphId(id: unknown): id is string {
  return typeof id === "string" && /^\d{1,30}$/.test(id);
}
