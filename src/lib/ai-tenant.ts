// Which business an AI answer is being produced for — or null, meaning "we
// cannot tell, so answer from nothing".
//
// Every read on the AI answer path (knowledge-base search, the answer cache,
// AI personas and functions, the contact profile) filters by this value
// EXPLICITLY. Row-level security alone is not enough here, for two reasons
// established in the 2026-11 AI security audit:
//
//   1. The company (AnalytixLabs) runs on the unconfined service client
//      (tenantcontext.ts runAsCompany). A query without its own tenant filter
//      reads every business's rows — so the company bot was searching every
//      customer's knowledge base and answer cache.
//   2. With enforcement switched off, every request runs unconfined.
//
// The rules, in order:
//   - inside a tenant context (webhook, cron pass, signed-in request): that
//     tenant. This is server-derived — never a value from a request body or
//     from the model.
//   - no context, enforcement OFF, but a CALLER recorded (tenantstore
//     callerStore — a signed-in member, an API key, a webhook for a number):
//     that caller. With the switch off currentTenantId() is null for every
//     request, so before this every other business's AI work fell through to
//     the next rule and ran as the company: its personas, functions (and their
//     webhook URLs), prompts, knowledge and consent writes.
//   - no context, no caller, enforcement OFF: the company. In that mode every
//     insert is attributed to the company by the column default, so the
//     company is the only business whose data exists.
//   - no context and enforcement ON: null. Something reached the AI path
//     without a tenant; guessing "the company" would answer one business's
//     customer from another's knowledge. Callers treat null as "no knowledge"
//     and the reply path hands the chat to a person.

import { tenantDbAvailable } from "./tenantdb";
import { COMPANY_TENANT_ID } from "./tenant";

// The same test as tenantcontext.ts enforcementEnabled() — duplicated rather
// than imported because importing tenantcontext registers the confined-client
// resolver as a side effect. A test pins the two together.
export function isolationOn(): boolean {
  return tenantDbAvailable() && (process.env.MINDBIRD_TENANT_DB ?? "").trim().toLowerCase() === "on";
}

// Who is asking — the context tenant, else the recorded caller — comes through
// a resolver rather than an import of tenantstore.ts. store.ts imports this
// module and store.ts is reached from client bundles (app/admin/page.tsx via
// crmdrips/scoredrips), where tenantstore's node:async_hooks breaks the build.
// tenantcontext.ts registers it when it loads, server only — the same pattern
// as tenantfilter.ts. Every context and every caller record is created through
// tenantcontext.ts or routescope.ts (which imports it), so if it has not loaded
// there is no business to report and the rules below apply unchanged.
type BusinessResolver = () => string | null;
let resolveBusiness: BusinessResolver | null = null;

export function setAiBusinessResolver(fn: BusinessResolver): void {
  resolveBusiness = fn;
}

function askingBusiness(): string | null {
  try { return resolveBusiness?.() ?? null; } catch { return null; }
}

export function aiTenantId(): string | null {
  const t = askingBusiness();
  if (t) return t;
  return isolationOn() ? null : COMPANY_TENANT_ID;
}

/** True only for the company — the one business the bundled static FAQ belongs to. */
export function isCompanyTenant(tenantId: string | null | undefined): boolean {
  return tenantId === COMPANY_TENANT_ID;
}
