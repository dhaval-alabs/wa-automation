// Who the AI answers.
//
// Until now the AI's only gates were per number (full / counsellor / broadcast
// only), per chat (bot on or off) and one business-wide switch. Nothing looked
// at WHO was writing, so turning the AI on meant turning it on for everybody.
// That made a careful start impossible: a business that wanted the AI to answer
// only its existing customers, say, while its team kept every new enquiry, had
// no way to say so.
//
// So a business can now list rules. Each rule names who it is for — a CRM
// field, a contact detail, a tag — and what the AI does for those people:
// answer (optionally as a chosen agent, from a chosen knowledge topic, with
// hand-offs going to a chosen person), or stay silent. The first rule that
// matches decides; nobody matched means "everyone else", which has its own
// setting. Off, the default, changes nothing at all.
//
// ── Why CRM conditions read only the CRM ────────────────────────────────────
//
// Contact details can be written by a customer: a flow saves their answers, and
// the AI's own form capture saves what it extracts from the chat. If "CRM stage
// is X" could be satisfied by a contact detail called the same thing, anyone
// could talk their way into a rule. So conditions on CRM fields carry the
// `crm:` prefix, are checked against data read from the CRM itself (see
// crmlookup.ts), and any contact detail that happens to carry the prefix is
// dropped before matching.
//
// ── Why a broken rule matches NOBODY ───────────────────────────────────────
//
// Drip audiences (seqaudience.ts) read a garbled rule as "everyone", because a
// drip that silently sends to nobody is the worse failure there. Here it is the
// other way round: a rule that wrongly matched everybody would put the AI in
// front of the very people the business wanted kept away from it. A rule with
// no conditions is therefore dropped on read and refused on save, and when the
// CRM cannot be read the rules that need it are skipped, so the person falls
// through to "everyone else" instead of being guessed into a rule.
//
// Pure: no database, no network. The server half is aiaudienceplan.ts.

import { matchesAudience, type AudienceRule } from "./seqaudience";

export const AI_AUDIENCE_SETTING = "ai_audience";
export const CRM_PREFIX = "crm:";
export const MAX_RULES = 20;
const MAX_VALUES = 50;
const MAX_VALUE_LEN = 200;
const MAX_KEY_LEN = 100;
const CRM_FIELD_RE = /^[A-Za-z][A-Za-z0-9_]{0,99}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type AiReply = "answer" | "silent";

export interface AiAudienceRule {
  id: string;
  /** Who the rule is for. CRM fields are keyed `crm:<FieldName>`; anything else is a contact detail. */
  who: AudienceRule;
  reply: AiReply;
  /** Answer as this agent (null = the agent the chat would normally get). */
  agentId: string | null;
  /** Answer from this knowledge topic (null = the usual knowledge). */
  kbTag: string | null;
  /** When the AI hands one of these chats to a person, the CRM task goes to this user (null = the lead's owner). */
  handoffTo: string | null;
}

export interface AiAudience {
  enabled: boolean;
  rules: AiAudienceRule[];
  everyoneElse: AiReply;
}

export const AI_AUDIENCE_DEFAULT: AiAudience = { enabled: false, rules: [], everyoneElse: "answer" };

/** What the CRM said about this person. `ok: false` = it could not be read (not configured, down, refused). */
export interface CrmView {
  ok: boolean;
  /** One entry per CRM record for the number, holding only the fields asked for. */
  leads: Record<string, string>[];
}

export interface ContactView {
  attributes?: Record<string, string> | null;
  tags?: string[] | null;
}

export type AiAudienceDecision =
  | { answer: true; ruleIndex: number | null; agentId: string | null; kbTag: string | null; handoffTo: string | null; crmSkipped: number }
  | { answer: false; ruleIndex: number | null; crmSkipped: number };

// ── Reading and checking ────────────────────────────────────────────────────

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function cleanValues(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) {
    const s = str(x);
    if (s && s.length <= MAX_VALUE_LEN && !out.includes(s)) out.push(s);
    if (out.length >= MAX_VALUES) break;
  }
  return out;
}

function keyOk(key: string): boolean {
  if (!key || key.length > MAX_KEY_LEN) return false;
  if (key.startsWith(CRM_PREFIX)) return CRM_FIELD_RE.test(key.slice(CRM_PREFIX.length));
  return true;
}

function cleanAttrMap(v: unknown): Record<string, string[]> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: Record<string, string[]> = {};
  for (const [k, vals] of Object.entries(v as Record<string, unknown>)) {
    const key = k.trim();
    if (!keyOk(key)) return null;          // one bad key makes the whole rule unreadable
    const values = cleanValues(vals);
    if (values.length) out[key] = values;
  }
  return out;
}

function cleanWho(v: unknown): AudienceRule | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const attrIn = r.attrIn === undefined ? {} : cleanAttrMap(r.attrIn);
  const attrNotIn = r.attrNotIn === undefined ? {} : cleanAttrMap(r.attrNotIn);
  if (attrIn === null || attrNotIn === null) return null;
  const hasTag = cleanValues(r.hasTag);
  const lacksTag = cleanValues(r.lacksTag);
  const who: AudienceRule = {};
  if (Object.keys(attrIn).length) who.attrIn = attrIn;
  if (Object.keys(attrNotIn).length) who.attrNotIn = attrNotIn;
  if (hasTag.length) who.hasTag = hasTag;
  if (lacksTag.length) who.lacksTag = lacksTag;
  return conditionCount(who) ? who : null;
}

function conditionCount(who: AudienceRule): number {
  return Object.keys(who.attrIn ?? {}).length + Object.keys(who.attrNotIn ?? {}).length
    + (who.hasTag ?? []).length + (who.lacksTag ?? []).length;
}

const reply = (v: unknown, fallback: AiReply): AiReply => (v === "answer" || v === "silent" ? v : fallback);

type RuleResult = { rule: AiAudienceRule } | { error: string };

function cleanRule(v: unknown, i: number, newId: () => string): RuleResult {
  const n = i + 1;
  if (!v || typeof v !== "object" || Array.isArray(v)) return { error: `Rule ${n} couldn't be read.` };
  const r = v as Record<string, unknown>;
  const who = cleanWho(r.who);
  if (!who) {
    const empty = r.who && typeof r.who === "object" && !Array.isArray(r.who)
      && cleanAttrMap((r.who as Record<string, unknown>).attrIn ?? {}) !== null
      && cleanAttrMap((r.who as Record<string, unknown>).attrNotIn ?? {}) !== null;
    return { error: empty ? `Rule ${n} doesn't say who it's for. Add at least one condition.` : `Rule ${n} has a field name that can't be used.` };
  }
  const rep = reply(r.reply, "answer");
  const handoff = str(r.handoffTo).toLowerCase();
  if (rep === "answer" && handoff && !EMAIL_RE.test(handoff)) return { error: `Rule ${n}: the hand-off person must be an email address from your CRM.` };
  const kbTag = str(r.kbTag);
  if (kbTag.length > 80) return { error: `Rule ${n}: the knowledge topic name is too long.` };
  const agentId = str(r.agentId);
  if (agentId.length > 64) return { error: `Rule ${n}: that agent couldn't be found.` };
  return {
    rule: {
      id: str(r.id).slice(0, 64) || newId(),
      who,
      reply: rep,
      agentId: rep === "answer" && agentId ? agentId : null,
      kbTag: rep === "answer" && kbTag ? kbTag : null,
      handoffTo: rep === "answer" && handoff ? handoff : null,
    },
  };
}

let counter = 0;
const defaultId = () => {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID ? c.randomUUID() : `rule-${Date.now().toString(36)}-${(counter++).toString(36)}`;
};

/** The stored setting, read safely: anything unreadable falls back to the safe value for that part. */
export function parseAiAudience(raw: unknown): AiAudience {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...AI_AUDIENCE_DEFAULT, rules: [] };
  const r = raw as Record<string, unknown>;
  const rules: AiAudienceRule[] = [];
  if (Array.isArray(r.rules)) {
    r.rules.slice(0, MAX_RULES).forEach((x, i) => {
      const c = cleanRule(x, i, defaultId);
      if ("rule" in c) rules.push(c.rule);       // a broken rule is dropped: it matches nobody
    });
  }
  return { enabled: r.enabled === true, rules, everyoneElse: reply(r.everyoneElse, "answer") };
}

/** A setting about to be saved: refused with a plain reason, never silently trimmed. */
export function validateAiAudience(raw: unknown, newId: () => string = defaultId): { ok: true; value: AiAudience } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "The setting couldn't be read." };
  const r = raw as Record<string, unknown>;
  const list = r.rules === undefined ? [] : r.rules;
  if (!Array.isArray(list)) return { ok: false, error: "The rules couldn't be read." };
  if (list.length > MAX_RULES) return { ok: false, error: `Up to ${MAX_RULES} rules can be saved.` };
  const rules: AiAudienceRule[] = [];
  for (let i = 0; i < list.length; i++) {
    const c = cleanRule(list[i], i, newId);
    if ("error" in c) return { ok: false, error: c.error };
    rules.push(c.rule);
  }
  const ids = new Set<string>();
  for (const x of rules) { if (ids.has(x.id)) x.id = newId(); ids.add(x.id); }
  return { ok: true, value: { enabled: r.enabled === true, rules, everyoneElse: reply(r.everyoneElse, "answer") } };
}

// ── Deciding ────────────────────────────────────────────────────────────────

const usesCrm = (who: AudienceRule) =>
  [...Object.keys(who.attrIn ?? {}), ...Object.keys(who.attrNotIn ?? {})].some(k => k.startsWith(CRM_PREFIX));

/** The CRM fields the rules read (without the prefix), so the lookup fetches exactly those. */
export function crmFieldsUsed(a: AiAudience): string[] {
  if (!a.enabled) return [];
  const out = new Set<string>();
  for (const r of a.rules) {
    for (const k of [...Object.keys(r.who.attrIn ?? {}), ...Object.keys(r.who.attrNotIn ?? {})]) {
      if (k.startsWith(CRM_PREFIX)) out.add(k.slice(CRM_PREFIX.length));
    }
  }
  return [...out];
}

/** The contact's own details, minus anything posing as CRM data. */
function ownDetails(contact: ContactView | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(contact?.attributes ?? {})) {
    if (!k.trim().toLowerCase().startsWith(CRM_PREFIX)) out[k] = v;
  }
  return out;
}

export function decideAiAudience(a: AiAudience, contact: ContactView | null, crm: CrmView | null): AiAudienceDecision {
  if (!a.enabled) return { answer: true, ruleIndex: null, agentId: null, kbTag: null, handoffTo: null, crmSkipped: 0 };
  const own = ownDetails(contact);
  const tags = contact?.tags ?? [];
  let crmSkipped = 0;
  for (let i = 0; i < a.rules.length; i++) {
    const r = a.rules[i];
    let variants: Record<string, string>[] = [own];
    if (usesCrm(r.who)) {
      if (!crm?.ok) { crmSkipped++; continue; }
      if (crm.leads.length) {
        variants = crm.leads.map(lead => {
          const v = { ...own };
          for (const [k, val] of Object.entries(lead)) v[`${CRM_PREFIX}${k}`] = val;
          return v;
        });
      }
    }
    if (!variants.some(attributes => matchesAudience(r.who, { attributes, tags }))) continue;
    return r.reply === "answer"
      ? { answer: true, ruleIndex: i, agentId: r.agentId, kbTag: r.kbTag, handoffTo: r.handoffTo, crmSkipped }
      : { answer: false, ruleIndex: i, crmSkipped };
  }
  return a.everyoneElse === "answer"
    ? { answer: true, ruleIndex: null, agentId: null, kbTag: null, handoffTo: null, crmSkipped }
    : { answer: false, ruleIndex: null, crmSkipped };
}

/**
 * True when the rules already left the chat's latest message to the team, so
 * the every-minute backstop must not take a slot asking again. A newer message
 * from the customer is decided afresh (their CRM record may have changed).
 */
export function audienceDecided(c: { aiSkipAt?: string | null; lastInboundAt?: string | null }): boolean {
  if (!c.aiSkipAt || !c.lastInboundAt) return false;
  return new Date(c.aiSkipAt).getTime() >= new Date(c.lastInboundAt).getTime();
}

// ── Describing ──────────────────────────────────────────────────────────────

/** "CRM stage is Enrolled, and tagged beta". `crmLabels` maps CRM field names to friendly names. */
export function describeRule(r: Pick<AiAudienceRule, "who">, crmLabels: Record<string, string> = {}): string {
  const name = (key: string) => key.startsWith(CRM_PREFIX)
    ? (crmLabels[key.slice(CRM_PREFIX.length)] ?? `CRM ${key.slice(CRM_PREFIX.length)}`)
    : key;
  const or = (vs: string[]) => vs.join(" or ");
  const parts: string[] = [];
  for (const [k, vs] of Object.entries(r.who.attrIn ?? {})) parts.push(`${name(k)} is ${or(vs)}`);
  for (const [k, vs] of Object.entries(r.who.attrNotIn ?? {})) parts.push(`${name(k)} is not ${or(vs)}`);
  if (r.who.hasTag?.length) parts.push(`tagged ${or(r.who.hasTag)}`);
  if (r.who.lacksTag?.length) parts.push(`not tagged ${or(r.who.lacksTag)}`);
  return parts.join(", and ");
}
