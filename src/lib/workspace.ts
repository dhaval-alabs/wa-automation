// Which workspace (tenant) the current work is for, for code that must filter
// by it EXPLICITLY.
//
// Inside a real tenant's context db() is a confined client and a forgotten
// tenant filter is harmless. The company is different: it runs on the
// unconfined service client (tenantcontext.ts runAsCompany), as does every
// pass while enforcement is off — there, a query without `.eq("tenant_id", …)`
// reads every business's rows. Reports that leave the building (the daily
// digest) or answer free-form questions (Ask your data) filter by this rather
// than trusting the client to.

import { currentTenantId, callerTenantId } from "./tenantstore";
import { COMPANY_TENANT_ID } from "./tenant";

export function workspaceId(): string {
  // The signed-in caller counts too. With enforcement off there is no tenant
  // context, so another business's admin asking "Ask your data" (or pressing
  // "send a test digest") was answered with the COMPANY's numbers.
  //
  // Kept fallback: no context and no caller is the cron's single unscoped pass
  // (enforcement off), whose digest is the company's own.
  return currentTenantId() ?? callerTenantId() ?? COMPANY_TENANT_ID;
}
