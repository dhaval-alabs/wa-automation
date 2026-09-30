// What fills {{1}} for THIS lead.
//
// Every template in the RNR library has variables, and a sequence step's
// params are one fixed list shared by everybody on the journey. "Hi
// {{first_name}}" with a static param sends the same name to four thousand
// people.
//
// So a step's params are written as token strings — `{first_name}`,
// `{course}`, `{min_ctc}` — and resolved per lead at send time through
// canned.ts's resolveCannedParams, which is the same mechanism the one-click
// canned templates in Live Chat already use. This file is the token map.
//
// ── Why the lookup tables are here and not in the CRM ──────────────────────
//
// role_1, role_2, min_ctc and centre_name are not stored against a lead
// anywhere. They are derived from the course and the city by tables that
// live in the message library document. Putting them in code means one place
// to correct when Tanvi confirms them, and a test that fails if a course
// gains a template but not a role.
//
// ── The empty-value rule ───────────────────────────────────────────────────
//
// Meta rejects a template parameter that resolves to an empty string with
// #132000, and a body reading "Hi , greetings from AnalytixLabs" is worse
// than no message at all. So an unresolved token is an error the caller must
// handle, never a silent blank — see missingTokens().

/** Trimmed, lowercased, punctuation and runs of spaces flattened. */
export const normCourse = (v: unknown): string =>
  String(v ?? "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

export interface Roles { role1: string; role2: string }

/**
 * Roles for R+2, from the library's table (draft — Tanvi to confirm).
 *
 * "AI for Managers" is deliberately absent. The library says it "needs its
 * own wording" because those managers are not changing role, so there is no
 * honest pair to put in the sentence. A lead on it therefore has no roles,
 * and R+2's audience excludes them rather than inventing two.
 */
export const COURSE_ROLES: Record<string, Roles> = {
  "data analytics": { role1: "Data Analyst", role2: "Business Analyst" },
  "data science": { role1: "Data Scientist", role2: "Machine Learning Engineer" },
  "business analytics": { role1: "Business Analyst", role2: "Analytics Consultant" },
  "full stack ai": { role1: "AI Engineer", role2: "Machine Learning Engineer" },
  "genai": { role1: "GenAI Engineer", role2: "AI Developer" },
  "agentic ai": { role1: "AI Agent Developer", role2: "AI Engineer" },
};

/**
 * Minimum CTC for R+10, from the placements page via the library.
 *
 * Keyed on the short course name the `course` attribute holds, with the full
 * programme names as aliases because a CRM export may carry either. A course
 * that is not here does not carry the terms and must not receive R+10 — the
 * step's audience enforces that, and an absent key here is the second lock.
 */
export const MIN_CTC: Record<string, string> = {
  "data analytics": "₹6 lakh",
  "advanced certification in data analytics with ai": "₹6 lakh",
  "data science": "₹6 lakh",
  "advanced certification in data science": "₹6 lakh",
  "full stack ai": "₹6 lakh",
  "executive data science and ai": "₹10 lakh",
  "executive certification in data science and ai": "₹10 lakh",
};

// ── Audience lists ──────────────────────────────────────────────────────────
//
// An audience rule matches a CRM value by lowercasing and trimming it, which
// is a DIFFERENT normalisation from normCourse above — normCourse also folds
// "&" into "and" and strips punctuation. So an audience cannot simply reuse
// the table keys: "Executive Data Science & AI" normalises one way for the
// rule and another way for the lookup, and the step would be sent to a lead
// whose min_ctc then resolves to nothing.
//
// The spellings are therefore written out, and leadtokens.test.ts asserts
// every one of them resolves through the table it gates. That is what keeps
// the two normalisers honest about each other.

/** Courses that carry the ₹6L/₹10L CTC and refund terms — R+10's audience. */
export const CTC_COURSE_VALUES = [
  "Data Analytics", "Advanced Certification in Data Analytics with AI",
  "Data Science", "Advanced Certification in Data Science",
  "Full Stack AI",
  "Executive Data Science & AI", "Executive Data Science and AI",
  "Executive Certification in Data Science & AI", "Executive Certification in Data Science and AI",
] as const;

/** Courses with a confirmed role pair — R+2's audience. */
export const ROLE_COURSE_VALUES = [
  "Data Analytics", "Data Science", "Business Analytics",
  "Full Stack AI", "GenAI", "Agentic AI",
] as const;

/**
 * Classroom runs only for these, and only in Bangalore and NCR — R+15.
 *
 * The library's rule, and narrower than the CTC list: Full Stack AI carries
 * the refund terms but is online only, so it gets R+10 and not R+15.
 */
export const CLASSROOM_COURSES = ["Data Analytics", "Data Science", "Business Analytics"] as const;

export interface Centre { name: string; address: string }

/** The three centres, addresses exactly as the library prints them. */
export const CENTRES: Record<string, Centre> = {
  noida: { name: "Noida", address: "1st Floor, A78, A Block, Sector 2, near Metro Gate 3" },
  gurgaon: { name: "Gurgaon", address: "2nd Floor, Sidhartha House, Building 6, Sector 44, near HUDA City Centre Metro" },
  bangalore: { name: "Bangalore", address: "Bldg 51/2, 1st Floor, 12th Main Road, Sector 6, HSR Layout, opposite A2B" },
};

/**
 * City → nearest centre.
 *
 * Delhi maps to Gurgaon, which is a GUESS: both centres serve NCR and
 * nothing in the library says which side of the city a Delhi lead belongs
 * to. It is wrong for east Delhi and nobody has the data to do better, so it
 * is one line to change rather than a rule to unpick.
 */
export const CITY_CENTRE: Record<string, string> = {
  "bangalore": "bangalore", "bengaluru": "bangalore",
  "noida": "noida", "greater noida": "noida", "ghaziabad": "noida",
  "gurgaon": "gurgaon", "gurugram": "gurgaon",
  "delhi": "gurgaon", "new delhi": "gurgaon", "faridabad": "gurgaon",
};

/** Cities the centre-visit step may go to — the keys above, title case. */
export const CENTRE_CITIES = [
  "Bangalore", "Bengaluru", "Noida", "Greater Noida", "Ghaziabad",
  "Gurgaon", "Gurugram", "Delhi", "New Delhi", "Faridabad",
] as const;

/**
 * The first word of a name, which is what every template greets people by.
 *
 * A CRM `name` is whatever the enquiry form captured: "rahul", "Rahul
 * Sharma", "RAHUL SHARMA", sometimes a phone number. A number is not a name
 * and "Hi 9876543210" is worse than not sending, so it comes back empty and
 * the step is skipped.
 */
export function firstName(full: string | null | undefined): string {
  const raw = String(full ?? "").trim();
  if (!raw) return "";
  const first = raw.split(/\s+/)[0].replace(/[^\p{L}\p{M}'-]/gu, "");
  if (!first) return "";
  // All-caps and all-lower both read as shouting or sloppiness in a greeting.
  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

/** Read an attribute case-insensitively — CRM exports disagree about case. */
function attr(attrs: Record<string, string> | null | undefined, key: string): string {
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (k.trim().toLowerCase() === key) return String(v ?? "").trim();
  }
  return "";
}

export interface TokenSubject {
  name?: string | null;
  attributes?: Record<string, string> | null;
}

/**
 * Everything a step's params may refer to, for one lead.
 *
 * Contact attributes go in FIRST so the derived values below cannot be
 * shadowed by an attribute that happens to share a name — a CRM field called
 * `min_ctc` holding something stale must not outrank the table.
 */
export function leadTokens(
  subject: TokenSubject | null | undefined,
  extra: Record<string, string> = {},
): Record<string, string> {
  const attrs = subject?.attributes ?? {};
  const course = attr(attrs, "course");
  const city = attr(attrs, "city");
  const roles = COURSE_ROLES[normCourse(course)];
  const centre = CENTRES[CITY_CENTRE[normCourse(city)] ?? ""];

  return {
    ...Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k.trim().toLowerCase(), String(v ?? "")])),
    name: subject?.name ?? "",
    first_name: firstName(subject?.name),
    course,
    role_1: roles?.role1 ?? "",
    role_2: roles?.role2 ?? "",
    min_ctc: MIN_CTC[normCourse(course)] ?? "",
    centre_name: centre?.name ?? "",
    centre_address: centre?.address ?? "",
    ...extra,
  };
}

/**
 * Which `{token}` references in these params resolve to nothing.
 *
 * Returned rather than substituted-with-blank because Meta rejects an empty
 * parameter outright (#132000), and the half of the time it does not, the
 * lead reads "Hi , greetings from AnalytixLabs". Both are worse than a
 * skipped step with a reason recorded against it.
 */
export function missingTokens(params: readonly string[], tokens: Record<string, string>): string[] {
  const missing = new Set<string>();
  for (const p of params) {
    for (const m of String(p ?? "").matchAll(/\{(\w+)\}/g)) {
      const key = m[1].toLowerCase();
      if (!String(tokens[key] ?? "").trim()) missing.add(m[1]);
    }
  }
  return [...missing];
}
