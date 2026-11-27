import { NextResponse } from "next/server";
import { scoped } from "@/lib/routescope";
import { requireAdmin } from "@/lib/auth";
import { callerTenantId } from "@/lib/tenantstore";
import { listRules } from "@/lib/apirules";
import { readSeenEvents } from "@/lib/seenevents";
import { buildChoices, contactAttributeKeys, ruleEventFields } from "@/lib/rulechoices";
import { listIntegrations } from "@/lib/integrations/store";
import { CATALOG_BY_ID } from "@/lib/integrations/catalog";

export const dynamic = "force-dynamic";

// GET — what the simple rule editor offers in its dropdowns, for the caller's
// own business (rulechoices.ts). Read-only.
export const GET = scoped(async () => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const tenant = callerTenantId();
  const [seen, rules, integrations, contactAttributes] = await Promise.all([
    readSeenEvents(),
    listRules().catch(() => []),
    tenant ? listIntegrations(tenant).catch(() => []) : Promise.resolve([]),
    contactAttributeKeys().catch(() => []),
  ]);
  const catalogEvents = integrations
    .filter(i => i.status === "connected")
    .flatMap(i => CATALOG_BY_ID.get(i.kind)?.events ?? [])
    .map(e => ({
      key: e.key, label: e.label,
      fields: e.fields.flatMap(f => { const m = /\{\{\s*payload\.([A-Za-z0-9_.]+)\s*\}\}/.exec(f.token); return m ? [{ name: m[1], label: f.label }] : []; }),
    }));
  const events = buildChoices(seen, rules.map(r => ({ key: r.eventKey, fields: ruleEventFields(r) })), catalogEvents);
  return NextResponse.json({ events, contactAttributes });
});
