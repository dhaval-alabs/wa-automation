// The server half of "who the AI answers" (rules and reasoning: aiaudience.ts).
//
// Every AI reply pipeline — WhatsApp, Instagram, Messenger, the website chat and
// the cron backstops — asks this one function whether to answer and as whom, so
// the rules cannot behave differently depending on where a message came in.
//
// ── Whose CRM record, and why only on WhatsApp ──────────────────────────────
//
// A WhatsApp sender id is a phone number Meta has verified, so looking it up in
// the CRM identifies the person. An Instagram, Messenger or website visitor has
// no verified number: the only phone we could use is one they TYPED, and typing
// someone else's number would put them in that person's rule. So on those
// channels CRM conditions get no data (ok:false) and rules that need the CRM are
// skipped — the visitor is "everyone else". Contact details and tags still work.

import { getSetting, getContactByPhone, getContactByPhoneLoose, markAudienceSkip, type Contact } from "./store";
import { parseAiAudience, decideAiAudience, crmFieldsUsed, AI_AUDIENCE_SETTING, type AiAudience, type CrmView } from "./aiaudience";
import { crmViewFor, type CrmLookup } from "./crmlookup";
import { effectiveAgentId, effectiveKbTag, type Channel } from "./channels";
import { aiChannel } from "./entitlements";

export async function getAiAudience(): Promise<AiAudience> {
  return parseAiAudience(await getSetting<unknown>(AI_AUDIENCE_SETTING, null));
}

export interface AiReplyPlan {
  answer: boolean;
  /** The agent and knowledge topic to answer with (a rule's choice, else the chat's usual ones). */
  agentId: string | null;
  kbTag: string | null;
  /** A rule chose the agent: topic-based auto-routing must not switch away from it. */
  lockAgent: boolean;
  /** CRM user who gets the task when the AI hands this chat to a person (null = the lead's owner). */
  handoffTo: string | null;
  /** Which rule decided (0-based), or null for "everyone else" / rules off. */
  ruleIndex: number | null;
  /** Rules were on for this decision. */
  rulesOn: boolean;
  crm: CrmLookup | null;
  contact: Contact | null;
}

type ConvLike = { id: string; phone: string; platform?: string | null; agentId?: string | null; primaryKbTag?: string | null };

/**
 * Should the AI answer this chat, and as whom? With the rules off (the default)
 * this is exactly the old behaviour: answer, with the chat's / number's agent
 * and knowledge topic.
 */
export async function aiReplyPlan(conv: ConvLike, channel?: Channel | null, opts: { fresh?: boolean } = {}): Promise<AiReplyPlan> {
  const ch = await aiChannel(channel ?? null);
  const usual = { agentId: effectiveAgentId(conv, ch), kbTag: effectiveKbTag(conv, ch) };
  const audience = await getAiAudience();
  if (!audience.enabled) {
    return { answer: true, ...usual, lockAgent: false, handoffTo: null, ruleIndex: null, rulesOn: false, crm: null, contact: null };
  }

  const onWhatsApp = (conv.platform ?? "whatsapp") === "whatsapp";
  const fields = crmFieldsUsed(audience);
  const [contact, crm] = await Promise.all([
    (onWhatsApp ? getContactByPhoneLoose(conv.phone) : getContactByPhone(conv.phone)).catch(() => null),
    fields.length && onWhatsApp ? crmViewFor(conv.phone, fields, { fresh: opts.fresh }) : Promise.resolve(null),
  ]);
  const view: CrmView | null = crm ? { ok: crm.ok, leads: crm.leads } : null;
  const d = decideAiAudience(audience, contact, view);

  // Masked, and no CRM values: which rule, and whether the CRM could be read.
  console.log(JSON.stringify({
    tag: "ai_audience", conversationId: conv.id, answer: d.answer,
    rule: d.ruleIndex === null ? "everyone_else" : d.ruleIndex + 1,
    crm: crm ? crm.source : "not_needed", crmWhy: crm?.why ?? null, skippedForCrm: d.crmSkipped,
  }));

  if (!d.answer) {
    return { answer: false, ...usual, lockAgent: false, handoffTo: null, ruleIndex: d.ruleIndex, rulesOn: true, crm, contact };
  }
  return {
    answer: true,
    agentId: d.agentId ?? usual.agentId,
    kbTag: d.kbTag ?? usual.kbTag,
    lockAgent: !!d.agentId,
    handoffTo: d.handoffTo,
    ruleIndex: d.ruleIndex,
    rulesOn: true,
    crm,
    contact,
  };
}

/** The plan said no: remember it for this message so the backstop does not re-ask. */
export async function noteAudienceSkip(conversationId: string): Promise<void> {
  await markAudienceSkip(conversationId);
}

/** A short reason for logs and RespondOutcome details. */
export function planDetail(p: AiReplyPlan): string {
  return p.ruleIndex === null ? "not in the AI's audience (everyone else)" : `AI audience rule ${p.ruleIndex + 1}`;
}

export interface NumberCheck {
  answer: boolean;
  /** 1-based rule number that decided, or null for "everyone else". */
  rule: number | null;
  agentId: string | null;
  kbTag: string | null;
  handoffTo: string | null;
  /** Rules that needed the CRM but could not use it. */
  skippedForCrm: number;
  crm: { needed: boolean; source: CrmLookup["source"] | null; why: CrmLookup["why"] | null; records: Record<string, string>[] };
}

/**
 * "What would the AI do for this number?" — for an admin testing rules before
 * switching them on. Evaluates `draft` (unsaved rules) or the saved rules AS IF
 * switched on, asks the CRM fresh, and returns only the CRM fields the rules
 * read (plus the stage), never the whole record.
 */
export async function checkNumber(phone: string, draft?: AiAudience): Promise<NumberCheck> {
  const audience = { ...(draft ?? await getAiAudience()), enabled: true };
  const fields = crmFieldsUsed(audience);
  const [contact, crm] = await Promise.all([
    getContactByPhoneLoose(phone).catch(() => null),
    fields.length ? crmViewFor(phone, fields, { fresh: true }) : Promise.resolve(null),
  ]);
  const d = decideAiAudience(audience, contact, crm ? { ok: crm.ok, leads: crm.leads } : null);
  const shown = new Set(["ProspectStage", ...fields]);
  return {
    answer: d.answer,
    rule: d.ruleIndex === null ? null : d.ruleIndex + 1,
    agentId: d.answer ? d.agentId : null,
    kbTag: d.answer ? d.kbTag : null,
    handoffTo: d.answer ? d.handoffTo : null,
    skippedForCrm: d.crmSkipped,
    crm: {
      needed: fields.length > 0,
      source: crm?.source ?? null,
      why: crm?.why ?? null,
      records: (crm?.leads ?? []).map(l => Object.fromEntries(Object.entries(l).filter(([k]) => shown.has(k)))),
    },
  };
}
