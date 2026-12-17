import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";
import { logActivity } from "@/lib/team";
import { setSetting } from "@/lib/store";
import { listAgents } from "@/lib/aihub";
import { isAiEnabled } from "@/lib/messaging-settings";
import { lsqConfigured, lsqLeadFields, plausiblePhone } from "@/lib/leadsquared";
import { validateAiAudience, crmFieldsUsed, describeRule, AI_AUDIENCE_SETTING, type AiAudience } from "@/lib/aiaudience";
import { getAiAudience, checkNumber } from "@/lib/aiaudienceplan";
import { getAiHandoff, setAiHandoff } from "@/lib/aihandoff";
import { crmLookupsReady } from "@/lib/crmlookup";
import { getAiDisclosure, setAiDisclosure, validateAiDisclosure, DISCLOSURE_LINES } from "@/lib/aidisclosure";

export const dynamic = "force-dynamic";

// Who the AI answers (lib/aiaudience.ts), whether AI hand-offs create a CRM
// task (lib/aihandoff.ts), and the line that says it's an AI (lib/aidisclosure.ts).
// Admins only, reading included: the rules name CRM fields and people, and the
// number check reads a person's CRM record.
//
// GET  → { audience, handoff, disclosure, aiOn, agents, crm: { connected, ready, fields } }
// POST { audience?, handoff?, disclosure? } → save (validated; agents must be this business's)
// POST { check: phone, audience? }  → what the AI would do for that number (draft or saved rules, as if on)

async function context() {
  const [audience, handoff, disclosure, aiOn, agents, connected, ready] = await Promise.all([
    getAiAudience(), getAiHandoff(), getAiDisclosure(), isAiEnabled(), listAgents(), lsqConfigured(), crmLookupsReady(),
  ]);
  const fields = connected ? await lsqLeadFields() : null;
  return {
    audience, handoff, aiOn,
    disclosure: { ...disclosure, defaults: DISCLOSURE_LINES },
    agents: agents.map(a => ({ id: a.id, name: a.name, active: a.active })),
    crm: { connected, ready, fields: fields ?? [] },
  };
}

export const GET = scoped(async () => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  try {
    return NextResponse.json(await context());
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

/** Refuses what would make the rules unsafe to run. Null = fine. */
async function refuse(a: AiAudience): Promise<string | null> {
  const mine = new Set((await listAgents()).map(x => x.id));
  for (let i = 0; i < a.rules.length; i++) {
    const id = a.rules[i].agentId;
    if (id && !mine.has(id)) return `Rule ${i + 1}: that agent isn't one of yours any more. Choose another.`;
  }
  if (crmFieldsUsed({ ...a, enabled: true }).length) {
    if (!(await lsqConfigured())) return "Rules that use CRM fields need LeadSquared connected first (Integrations → LeadSquared).";
    if (!(await crmLookupsReady())) return "Rules that use CRM fields need a database update first (migration 0138). Ask whoever manages your database to apply it.";
  }
  return null;
}

export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { audience?: unknown; handoff?: unknown; disclosure?: unknown; check?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  try {
    if (body.check !== undefined) {
      const phone = String(body.check ?? "").replace(/\D/g, "");
      if (!plausiblePhone(phone)) return NextResponse.json({ error: "Type a full phone number with its country code." }, { status: 400 });
      let draft: AiAudience | undefined;
      if (body.audience !== undefined) {
        const v = validateAiAudience(body.audience);
        if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });
        draft = v.value;
      }
      const result = await checkNumber(phone, draft);
      // Who looked up whom, without the number itself or any CRM value.
      logActivity(await currentUser(), "ai.audience.check", `checked …${phone.slice(-4)}: ${result.answer ? "AI answers" : "left to the team"}${result.rule ? ` (rule ${result.rule})` : ""}`);
      return NextResponse.json({ result });
    }

    const user = await currentUser();
    if (body.audience !== undefined) {
      const v = validateAiAudience(body.audience);
      if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });
      const why = await refuse(v.value);
      if (why) return NextResponse.json({ error: why }, { status: 400 });
      await setSetting(AI_AUDIENCE_SETTING, v.value);
      logActivity(user, "settings.ai_audience",
        `${v.value.enabled ? "on" : "off"} · ${v.value.rules.length} rule(s): ${v.value.rules.map((r, i) => `${i + 1}) ${describeRule(r)} → ${r.reply === "answer" ? "AI answers" : "left to the team"}`).join("; ").slice(0, 600)} · everyone else: ${v.value.everyoneElse === "answer" ? "AI answers" : "left to the team"}`);
    }
    if (body.handoff !== undefined) {
      const h = await setAiHandoff(body.handoff);
      logActivity(user, "settings.ai_handoff_task", h.enabled ? "on" : "off");
    }
    if (body.disclosure !== undefined) {
      const v = validateAiDisclosure(body.disclosure);
      if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });
      await setAiDisclosure(v.value);
      logActivity(user, "settings.ai_disclosure", `${v.value.enabled ? "on" : "off"}${v.value.text ? ` · "${v.value.text.slice(0, 120)}"` : " · default wording"}`);
    }
    return NextResponse.json(await context());
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});
