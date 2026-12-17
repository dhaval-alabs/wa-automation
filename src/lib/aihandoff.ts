// When the AI hands a chat to a person, tell the CRM.
//
// Before this, a hand-off marked the chat Escalated inside Mindbird and logged
// the hand-off line on the CRM timeline — and stopped there. A team that works
// from the CRM was never told a customer was waiting, which is how frustrated
// customers get lost while the AI is being tuned. Now, when a business switches
// it on, each hand-off creates a CRM task, due within the hour, for:
//   1. the person the matching AI audience rule names (aiaudience.ts), else
//   2. the lead's owner in the CRM, else
//   3. nobody in particular (the CRM gives it to the API user).
//
// One task per hand-off: a chat that is already Escalated gets no second one.
// WhatsApp only: the sender's number is verified by Meta, so the CRM record
// found for it really is this person's. Off by default. Never throws — the
// customer has already been answered; this only tells the team.

import { getSetting, setSetting } from "./store";
import { lsqConfigured, lookupLeadOwner, createLeadTask } from "./leadsquared";
import { channelLabel, identityIsPhone, type Platform } from "./channel-label";
import { logActivity } from "./team";
import type { CrmView } from "./aiaudience";

export const AI_HANDOFF_SETTING = "ai_handoff_task";
export interface AiHandoffSetting { enabled: boolean }
export const AI_HANDOFF_DEFAULT: AiHandoffSetting = { enabled: false };

export function parseAiHandoff(raw: unknown): AiHandoffSetting {
  return { enabled: !!raw && typeof raw === "object" && (raw as Record<string, unknown>).enabled === true };
}
export async function getAiHandoff(): Promise<AiHandoffSetting> {
  return parseAiHandoff(await getSetting<unknown>(AI_HANDOFF_SETTING, null));
}
export async function setAiHandoff(v: unknown): Promise<AiHandoffSetting> {
  const next = parseAiHandoff(v);
  await setSetting(AI_HANDOFF_SETTING, next);
  return next;
}

export type HandoffReason = "asked" | "ai";

const MAX_QUOTE = 400;

export function handoffTaskText(p: { platform: Platform; reason: HandoffReason; question: string }): { name: string; notes: string } {
  const q = (p.question ?? "").replace(/\s+/g, " ").trim();
  const quote = q.length > MAX_QUOTE ? `${q.slice(0, MAX_QUOTE - 1)}…` : q;
  const why = p.reason === "asked"
    ? "The customer asked to speak to a person, so the AI handed the chat to your team."
    : "The AI couldn't answer this confidently, so it handed the chat to your team.";
  return {
    name: `Customer needs a person (${channelLabel(p.platform)})`,
    notes: [why, quote ? `Their last message: "${quote}"` : "", "Reply from Live Chat in Mindbird."].filter(Boolean).join("\n"),
  };
}

export type HandoffTarget =
  | { create: true; leadId: string | null; ownerEmail: string | null }
  | { create: false; why: string };

/** Whether to create a task, and for which record and person — before any network call. */
export function handoffTarget(
  conv: { platform?: string | null; status?: string | null },
  plan: { handoffTo: string | null; crm: CrmView | null } | null,
): HandoffTarget {
  if (conv.status === "escalated") return { create: false, why: "already handed over" };
  if (!identityIsPhone((conv.platform ?? "whatsapp") as Platform)) return { create: false, why: "not a verified number" };
  const lead = plan?.crm?.ok ? plan.crm.leads.find(l => l.ProspectID) : undefined;
  return {
    create: true,
    leadId: lead?.ProspectID ?? null,
    ownerEmail: plan?.handoffTo ?? lead?.OwnerIdEmailAddress ?? null,
  };
}

/**
 * The AI just handed `conv` to a person. `conv.status` must be the status
 * BEFORE the hand-off, so a chat that was already Escalated is not tasked twice.
 */
export async function onAiHandoff(
  conv: { id: string; phone: string; platform?: string | null; status?: string | null },
  plan: { handoffTo: string | null; crm: CrmView | null } | null,
  p: { reason: HandoffReason; question: string },
): Promise<void> {
  try {
    const target = handoffTarget(conv, plan);
    if (!target.create) return;
    if (!(await getAiHandoff()).enabled) return;
    if (!(await lsqConfigured())) return;
    let { leadId, ownerEmail } = target;
    if (!leadId) {
      const found = await lookupLeadOwner(conv.phone);
      if (!found.reached || !found.leadId) {
        console.log(JSON.stringify({ tag: "ai_handoff_task", conversationId: conv.id, created: false, why: found.reached ? "no CRM record" : "CRM unreachable" }));
        return;
      }
      leadId = found.leadId;
      ownerEmail = ownerEmail ?? found.ownerEmail;
    }
    const text = handoffTaskText({ platform: ((conv.platform ?? "whatsapp") as Platform), reason: p.reason, question: p.question });
    const created = await createLeadTask(leadId, { ...text, ownerEmail, dueDate: new Date(Date.now() + 3_600_000).toISOString() });
    console.log(JSON.stringify({ tag: "ai_handoff_task", conversationId: conv.id, created, to: plan?.handoffTo ? "rule" : ownerEmail ? "lead owner" : "nobody" }));
    if (created) logActivity(null, "ai.handoff_task", `CRM task for …${(conv.phone || "").replace(/\D/g, "").slice(-4)} (${p.reason === "asked" ? "asked for a person" : "AI couldn't answer"})`);
  } catch (e) {
    console.error("[aihandoff]", e instanceof Error ? e.message : e);
  }
}
