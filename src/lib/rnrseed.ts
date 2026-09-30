// The RNR journey, written down once.
//
// Seven messages over four weeks, three of them to a subset of the audience,
// all of them carrying buttons whose exact text is the routing key. Building
// that by hand in the portal means typing nine template names, seven delays
// and three JSON audience rules with no editor for them — and getting one
// button label wrong silently breaks the routing for that step forever.
//
// So it is defined here, beside the tap catalogue it has to agree with, and
// seeded from one call. rnrseed.test.ts checks the agreement.
//
// ── What this does NOT do ──────────────────────────────────────────────────
//
// It does not submit the templates to Meta. Two reasons: approval is an
// outward, irreversible-ish action that somebody should choose to take, and
// R+10's copy makes claims — 90%+ placement, ₹6L minimum CTC, a 50% refund —
// that Tanvi has not verified. templateDrafts() builds the exact payloads so
// that submitting them is one call when somebody decides to.
//
// ── The three things that must be supplied ─────────────────────────────────
//
// The CRM attribute names and their values are LeadSquared's vocabulary, not
// ours, and nobody has confirmed them. They are arguments with documented
// guesses rather than constants, and the two that gate a claim refuse to
// guess at all.

import { RNR_TAPS, normaliseTap } from "./rnrtaps";
import type { AudienceRule } from "./seqaudience";
import type { CreateTemplateInput } from "./whatsapp";

const DAY = 24 * 60;

/** Courses the brief says are online only, so the centre-visit step skips them. */
export const ONLINE_ONLY_COURSES = ["Full Stack AI", "GenAI", "Agentic AI"] as const;

/** Where the brief says the classrooms are: Noida, Gurgaon, HSR Layout Bangalore. */
export const DEFAULT_CENTRE_CITIES = ["Bangalore", "Bengaluru", "Noida", "Gurgaon", "Gurugram", "Delhi", "New Delhi", "Ghaziabad", "Faridabad"] as const;

/** The tag a masterclass registration writes, so R+5 skips those already in. */
export const MASTERCLASS_TAG = "masterclass-registered";

export interface RnrSeedOptions {
  /** The number these go out from. PPC SM — the templates are approved there. */
  channelId: string;
  /** CRM attribute holding the enquired course. LeadSquared's name, not ours. */
  courseAttr?: string;
  /** CRM attribute holding the lead's city. */
  cityAttr?: string;
  /**
   * Programmes that actually carry the ₹6L CTC and 50% refund terms.
   *
   * No default, deliberately. R+10 states those terms as fact; sending it to
   * a programme that does not carry them is a claim we cannot stand behind,
   * and an empty list here omits the step rather than widening it.
   */
  eligibleProgrammes?: string[];
  /** Cities with a classroom centre. */
  centreCities?: string[];
  /** Local hours the drip may send in. The brief says 10 AM to 8 PM. */
  sendStartHour?: number;
  sendEndHour?: number;
  languageCode?: string;
}

export interface RnrStepSpec {
  /** Days after the lead was marked Not Reachable. */
  day: number;
  key: string;
  templateName: string;
  /** The brief's copy, with {{n}} where Meta wants a variable. */
  body: string;
  /** What each {{n}} is, in order — for the operator and for the examples. */
  params: string[];
  exampleValues: string[];
  buttons: string[];
  audience: AudienceRule | null;
  /** Why this step is not for everybody, in one line. */
  note?: string;
}

/**
 * The journey, exactly as the brief states it.
 *
 * Delays below are ABSOLUTE days from the Not Reachable marking; the engine
 * wants each step's wait from the one before it, which buildSteps converts.
 * Keeping the brief's numbers here means a change to the schedule is a change
 * to the same numbers the brief prints.
 */
export function rnrSteps(o: RnrSeedOptions): RnrStepSpec[] {
  const courseAttr = o.courseAttr?.trim() || "course";
  const cityAttr = o.cityAttr?.trim() || "city";
  const eligible = (o.eligibleProgrammes ?? []).filter(s => s.trim());
  const cities = (o.centreCities ?? [...DEFAULT_CENTRE_CITIES]).filter(s => s.trim());

  const all: (RnrStepSpec | null)[] = [
    {
      day: 1, key: "about", templateName: "rnr_r1_about",
      body: "Hi {{1}}, greetings from AnalytixLabs.\n\nSince 2011, we have helped 20,000+ learners build careers in data and AI. You can learn the way that suits you: online, in a classroom at our Bangalore and Delhi NCR centres, or a mix of both.\n\nCan we help you find the right course?",
      params: ["first_name"], exampleValues: ["Priya"],
      buttons: ["Call me this evening", "Call me this weekend", "Chat on WhatsApp"],
      audience: null,
    },
    {
      day: 2, key: "course", templateName: "rnr_r2_course",
      body: "{{1}}, our {{2}} course prepares you for roles like {{3}} and {{4}}. You learn through hands-on projects, and our placement team supports you at the end.",
      params: ["first_name", "course", "role_1", "role_2"],
      exampleValues: ["Priya", "Data Science", "Data Analyst", "ML Engineer"],
      buttons: ["Send course details", "Talk to a counsellor"],
      audience: null,
    },
    {
      day: 5, key: "masterclass", templateName: "rnr_r5_masterclass",
      body: "Not sure yet? See how we teach first.\n\nJoin our free live masterclass, {{1}}, on {{2}} at {{3}}. No cost, no commitment.",
      params: ["topic", "day_date", "time"],
      exampleValues: ["Excel to AI", "Saturday 12 October", "11:00 AM"],
      buttons: ["Register me", "Not this time"],
      audience: { lacksTag: [MASTERCLASS_TAG] },
      note: "Skips leads already registered for a masterclass.",
    },
    // R+10 is omitted entirely when nobody has said which programmes carry
    // these terms. Sending an unverified salary claim to an unknown audience
    // is the one failure here with a legal edge, so the absence of an answer
    // removes the step rather than widening it.
    eligible.length
      ? {
          day: 10, key: "results", templateName: "rnr_r10_results",
          body: "Our learners' results, in numbers:\n• 90%+ placement\n• 40% average salary hike\n• ₹6L minimum CTC\n• 50% fee refund if not placed within 6 months",
          params: [], exampleValues: [],
          buttons: ["How the refund works", "Call me"],
          audience: { attrIn: { [courseAttr]: eligible } },
          note: `Only the ${eligible.length} programme(s) that carry these terms.`,
        }
      : null,
    {
      day: 15, key: "centre", templateName: "rnr_r15_centre",
      body: "Prefer learning face to face? Our {{1}} centre runs classroom batches for {{2}}. Walk in to meet a counsellor and see the classroom.",
      params: ["centre", "course"], exampleValues: ["HSR Layout", "Data Science"],
      buttons: ["Book a centre visit", "Call me first"],
      audience: {
        attrIn: { [cityAttr]: cities },
        attrNotIn: { [courseAttr]: [...ONLINE_ONLY_COURSES] },
      },
      note: "Centre cities only, and never the online-only courses.",
    },
    {
      day: 21, key: "batch", templateName: "rnr_r21_batch",
      body: "Our next {{1}} batch starts on {{2}}. EMI options are available.",
      params: ["course", "batch_date"], exampleValues: ["Data Science", "4 November"],
      buttons: ["Share fees and EMI", "Call me"],
      audience: null,
    },
    {
      day: 28, key: "keep_or_close", templateName: "rnr_r28_keep_or_close",
      body: "Hi {{1}}, we haven't been able to connect yet. Should we keep your enquiry open?",
      params: ["first_name"], exampleValues: ["Priya"],
      buttons: ["Yes, call me", "Remind me in 2 weeks", "Close my enquiry"],
      audience: null,
    },
  ];

  return all.filter((s): s is RnrStepSpec => s !== null);
}

/**
 * Every button label must be one the router knows.
 *
 * A template quick-reply comes back as its own text, so a label that is not
 * in RNR_TAPS routes to nothing: the drip keeps running, the tap does
 * nothing, and no error is raised anywhere. This turns that into a failure
 * at seed time.
 *
 * It also checks the length, because our own createTemplate truncates a long
 * label before Meta ever sees it — which produces exactly the same silent
 * mismatch from the opposite direction.
 */
export const MAX_BUTTON_CHARS = 20;

export function validateButtons(steps: RnrStepSpec[]): string[] {
  const known = new Set(RNR_TAPS.map(t => normaliseTap(t.label)));
  const problems: string[] = [];
  for (const s of steps) {
    for (const b of s.buttons) {
      if (!known.has(normaliseTap(b))) {
        problems.push(`${s.templateName}: "${b}" is not in RNR_TAPS, so a tap on it would route to nothing`);
      }
      if (b.length > MAX_BUTTON_CHARS) {
        problems.push(`${s.templateName}: "${b}" is ${b.length} characters — over the ${MAX_BUTTON_CHARS}-character quick-reply limit, and a truncated label matches nothing`);
      }
    }
  }
  return problems;
}

/** The engine wants each step's wait from the previous one, not from day 0. */
export function buildSteps(steps: RnrStepSpec[], languageCode = "en_US"): {
  delayMinutes: number;
  action: { type: "template"; templateName: string; languageCode: string; params: string[] };
  audience: AudienceRule | null;
}[] {
  let previousDay = 0;
  return steps.map(s => {
    const delayMinutes = Math.max(0, s.day - previousDay) * DAY;
    previousDay = s.day;
    return {
      delayMinutes,
      action: { type: "template" as const, templateName: s.templateName, languageCode, params: s.params },
      audience: s.audience,
    };
  });
}

/** The payloads to submit to Meta, built from the same copy the steps use. */
export function templateDrafts(steps: RnrStepSpec[], languageCode = "en_US"): CreateTemplateInput[] {
  return steps.map(s => ({
    name: s.templateName,
    language: languageCode,
    category: "MARKETING" as const,
    bodyText: s.body,
    exampleValues: s.exampleValues,
    buttons: s.buttons.map(text => ({ type: "QUICK_REPLY" as const, text })),
  }));
}

/** The sequence's own settings, as the brief and the meeting agreed them. */
export function rnrSequenceSettings(o: RnrSeedOptions) {
  return {
    name: "RNR follow-up",
    channelId: o.channelId,
    platform: "whatsapp" as const,
    triggerKind: "manual" as const,      // driven by the stage-drip mapping, not a keyword
    team: "sales" as const,
    aidaStage: "interest" as const,
    stopOnReply: true,                   // any tap or reply stops it
    sendStartHour: o.sendStartHour ?? 10,
    sendEndHour: o.sendEndHour ?? 20,
    maxPerDay: 1,                        // "one message per day at most"
    skipIfRecentReplyDays: 3,            // "tapped A or B but still RNR → skip"
  };
}
