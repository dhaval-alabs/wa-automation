// Who the AI answers.
//
// A business can let the AI answer only the people its rules pick: for example
// "CRM stage is <value> → answer as the support agent", with everyone else left
// to the team. The rules are ordered and the first match wins.
//
// What this suite pins, in the words a business would use:
//   · Off (the default) changes nothing: the AI answers everyone as before.
//   · A CRM condition is only ever satisfied by data read from the CRM, never by
//     a contact detail of the same name (a customer can fill contact details
//     through a flow or the AI's own form capture).
//   · When the CRM could not be read, rules that need it are skipped, so the
//     person is treated as "everyone else" — never guessed into a rule.
//   · A person with two CRM records matches a rule if either record does.
//   · A broken or empty rule matches nobody (the opposite of drip audiences,
//     where garbage means "everyone"): an AI answering the wrong people is the
//     failure this whole feature exists to prevent.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  parseAiAudience, validateAiAudience, decideAiAudience, crmFieldsUsed, describeRule, audienceDecided,
  AI_AUDIENCE_DEFAULT, CRM_PREFIX, MAX_RULES,
  type AiAudience, type AiAudienceRule,
} from "@/lib/aiaudience";

const rule = (p: Partial<AiAudienceRule> & Pick<AiAudienceRule, "who">): AiAudienceRule => ({
  id: p.id ?? "r1", reply: p.reply ?? "answer", agentId: p.agentId ?? null, kbTag: p.kbTag ?? null, handoffTo: p.handoffTo ?? null, who: p.who,
});
const on = (rules: AiAudienceRule[], everyoneElse: "answer" | "silent" = "silent"): AiAudience => ({ enabled: true, rules, everyoneElse });
const stageIs = (v: string) => ({ attrIn: { [`${CRM_PREFIX}ProspectStage`]: [v] } });
const crm = (...leads: Record<string, string>[]) => ({ ok: true, leads });

describe("off by default", () => {
  it("a business that never set it up gets the AI for everyone, as before", () => {
    expect(AI_AUDIENCE_DEFAULT).toEqual({ enabled: false, rules: [], everyoneElse: "answer" });
    const d = decideAiAudience(parseAiAudience(undefined), null, null);
    expect(d.answer).toBe(true);
    expect(d.ruleIndex).toBeNull();
  });

  it("rules saved but switched off are ignored", () => {
    const a = { ...on([rule({ who: stageIs("Enrolled"), reply: "silent" })], "silent"), enabled: false };
    expect(decideAiAudience(a, null, crm({ ProspectStage: "Enrolled" })).answer).toBe(true);
  });
});

describe("first matching rule wins", () => {
  const a = on([
    rule({ id: "a", who: stageIs("Enrolled"), agentId: "agent-support", kbTag: "support", handoffTo: "ops@example.com" }),
    rule({ id: "b", who: { hasTag: ["vip"] }, reply: "silent" }),
  ]);

  it("a person the first rule picks is answered as that rule's agent, from its knowledge topic", () => {
    const d = decideAiAudience(a, { attributes: {}, tags: ["vip"] }, crm({ ProspectStage: "Enrolled" }));
    expect(d).toMatchObject({ answer: true, ruleIndex: 0, agentId: "agent-support", kbTag: "support", handoffTo: "ops@example.com" });
  });

  it("a rule can keep the AI silent for the people it picks", () => {
    const d = decideAiAudience(a, { attributes: {}, tags: ["VIP"] }, crm({ ProspectStage: "New Lead" }));
    expect(d).toMatchObject({ answer: false, ruleIndex: 1 });
  });

  it("nobody matched → 'everyone else' decides", () => {
    expect(decideAiAudience(a, { attributes: {}, tags: [] }, crm({ ProspectStage: "New Lead" }))).toMatchObject({ answer: false, ruleIndex: null });
    expect(decideAiAudience({ ...a, everyoneElse: "answer" }, { attributes: {}, tags: [] }, crm())).toMatchObject({ answer: true, ruleIndex: null, agentId: null, kbTag: null });
  });

  it("stage values are compared without case or stray spaces, like every other audience", () => {
    expect(decideAiAudience(a, null, crm({ ProspectStage: " enrolled " })).ruleIndex).toBe(0);
  });
});

describe("CRM conditions trust only the CRM", () => {
  const a = on([rule({ who: stageIs("Enrolled") })]);

  it("a contact detail named like the CRM field never satisfies a CRM condition", () => {
    const spoof = { attributes: { "crm:ProspectStage": "Enrolled", ProspectStage: "Enrolled" }, tags: [] };
    expect(decideAiAudience(a, spoof, crm()).answer).toBe(false);
    expect(decideAiAudience(a, spoof, crm({ ProspectStage: "New Lead" })).answer).toBe(false);
  });

  it("CRM unreadable → CRM rules are skipped and the person is 'everyone else'", () => {
    const d = decideAiAudience(a, null, { ok: false, leads: [] });
    expect(d).toMatchObject({ answer: false, ruleIndex: null, crmSkipped: 1 });
    expect(decideAiAudience(a, null, null)).toMatchObject({ answer: false, crmSkipped: 1 });
  });

  it("CRM read but no record for this number → CRM fields are simply empty", () => {
    expect(decideAiAudience(a, null, crm())).toMatchObject({ answer: false, crmSkipped: 0 });
    const notIn = on([rule({ who: { attrNotIn: { "crm:ProspectStage": ["Junk"] } } })]);
    expect(decideAiAudience(notIn, null, crm()).answer).toBe(true);
  });

  it("two CRM records for one number: a rule matches if either record does", () => {
    expect(decideAiAudience(a, null, crm({ ProspectStage: "Not Reachable" }, { ProspectStage: "Enrolled" })).ruleIndex).toBe(0);
  });

  it("a rule mixing a CRM field and a contact detail needs both on the same record", () => {
    const mixed = on([rule({ who: { attrIn: { "crm:ProspectStage": ["Enrolled"], city: ["Pune"] } } })]);
    expect(decideAiAudience(mixed, { attributes: { city: "pune" }, tags: [] }, crm({ ProspectStage: "Enrolled" })).answer).toBe(true);
    expect(decideAiAudience(mixed, { attributes: { city: "Delhi" }, tags: [] }, crm({ ProspectStage: "Enrolled" })).answer).toBe(false);
  });

  it("rules that need no CRM data work without it", () => {
    const tagged = on([rule({ who: { hasTag: ["beta"] } })]);
    expect(decideAiAudience(tagged, { attributes: {}, tags: ["beta"] }, null)).toMatchObject({ answer: true, crmSkipped: 0 });
  });
});

describe("reading what was stored", () => {
  it("a stored rule with no conditions matches nobody instead of everyone", () => {
    const a = parseAiAudience({ enabled: true, everyoneElse: "silent", rules: [{ id: "x", who: {}, reply: "answer" }] });
    expect(a.rules).toEqual([]);
    expect(decideAiAudience(a, { attributes: {}, tags: [] }, crm()).answer).toBe(false);
  });

  it("garbage reads as the safe default for each part", () => {
    expect(parseAiAudience("nonsense")).toEqual(AI_AUDIENCE_DEFAULT);
    const a = parseAiAudience({ enabled: "yes", everyoneElse: "loud", rules: "x" });
    expect(a).toEqual({ enabled: false, rules: [], everyoneElse: "answer" });
  });

  it("only the first MAX_RULES rules are kept", () => {
    const rules = Array.from({ length: MAX_RULES + 5 }, (_, i) => ({ id: `r${i}`, who: { hasTag: [`t${i}`] }, reply: "answer" }));
    expect(parseAiAudience({ enabled: true, rules }).rules).toHaveLength(MAX_RULES);
  });

  it("a silent rule carries no agent, topic or hand-off person", () => {
    const a = parseAiAudience({ enabled: true, rules: [{ id: "s", who: { hasTag: ["x"] }, reply: "silent", agentId: "a", kbTag: "k", handoffTo: "x@y.z" }] });
    expect(a.rules[0]).toMatchObject({ reply: "silent", agentId: null, kbTag: null, handoffTo: null });
  });
});

describe("saving", () => {
  it("accepts a well-formed setting and gives every rule an id", () => {
    const r = validateAiAudience({ enabled: true, everyoneElse: "silent", rules: [{ who: stageIs("Enrolled"), reply: "answer", agentId: "a1", handoffTo: "Ops@Example.com" }] });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.rules[0].id).toMatch(/\S/);
      expect(r.value.rules[0].handoffTo).toBe("ops@example.com");
    }
  });

  it("refuses a rule that says nothing about who it is for, in plain words", () => {
    const r = validateAiAudience({ enabled: true, rules: [{ who: {}, reply: "answer" }] });
    expect(r).toEqual({ ok: false, error: "Rule 1 doesn't say who it's for. Add at least one condition." });
  });

  it("refuses a hand-off person that is not an email address", () => {
    const r = validateAiAudience({ enabled: true, rules: [{ who: { hasTag: ["a"] }, reply: "answer", handoffTo: "ops team" }] });
    expect(r).toEqual({ ok: false, error: "Rule 1: the hand-off person must be an email address from your CRM." });
  });

  it("refuses a CRM field name that could not be a CRM field", () => {
    const r = validateAiAudience({ enabled: true, rules: [{ who: { attrIn: { "crm:Prospect Stage!": ["x"] } }, reply: "answer" }] });
    expect(r.ok).toBe(false);
  });

  it("refuses more rules than allowed", () => {
    const rules = Array.from({ length: MAX_RULES + 1 }, () => ({ who: { hasTag: ["a"] }, reply: "answer" }));
    expect(validateAiAudience({ enabled: true, rules }).ok).toBe(false);
  });
});

describe("what the lookup needs to fetch", () => {
  it("lists each CRM field the rules read, once, without the prefix", () => {
    const a = on([
      rule({ who: { attrIn: { "crm:ProspectStage": ["Enrolled"] }, attrNotIn: { "crm:mx_Lead_Score": ["Junk"] } } }),
      rule({ who: { attrIn: { "crm:ProspectStage": ["Hot"], city: ["Pune"] } } }),
    ]);
    expect(crmFieldsUsed(a).sort()).toEqual(["ProspectStage", "mx_Lead_Score"]);
    expect(crmFieldsUsed({ ...a, enabled: false })).toEqual([]);
  });
});

describe("describing a rule", () => {
  it("reads as a sentence, naming CRM fields as CRM fields", () => {
    expect(describeRule(rule({ who: stageIs("Enrolled") }), { ProspectStage: "CRM stage" }))
      .toBe("CRM stage is Enrolled");
    expect(describeRule(rule({ who: { attrNotIn: { "crm:mx_Lead_Score": ["Junk", "Cold"] }, hasTag: ["beta"] } })))
      .toBe("CRM mx_Lead_Score is not Junk or Cold, and tagged beta");
  });
});

describe("the backstop does not re-ask about a message already decided", () => {
  it("decided after the latest message → skip; a newer message → decide again", () => {
    expect(audienceDecided({ aiSkipAt: "2026-12-17T10:05:00Z", lastInboundAt: "2026-12-17T10:00:00Z" })).toBe(true);
    expect(audienceDecided({ aiSkipAt: "2026-12-17T10:00:00Z", lastInboundAt: "2026-12-17T10:05:00Z" })).toBe(false);
    expect(audienceDecided({ aiSkipAt: null, lastInboundAt: "2026-12-17T10:05:00Z" })).toBe(false);
  });
  it("the awaiting-reply sweep applies it", () => {
    const store = readFileSync("src/lib/store.ts", "utf8");
    expect(store).toMatch(/\.filter\(c => !audienceDecided\(c\)\)/);
  });
});
