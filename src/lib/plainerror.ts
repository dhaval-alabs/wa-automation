// Errors in plain words (4 Dec).
//
// Mindbird is used by people with no technical background. A server reply like
// `HTTP 429 (lead …): {"ExceptionType":"MXAPIRateLimitExceededException"}` or
// "(#132012) Parameter format does not match" tells them nothing. Every error
// a person sees says what happened and what to do; the technical text stays
// behind "Details", with phone numbers, emails and keys masked.
//
// Pure and safe for the browser. Applying it twice, or to a sentence that is
// already plain, changes nothing, so a route and the screen can both use it.

import { explainSendFailure } from "./sendfailure";

export interface PlainError { message: string; fix?: string; detail?: string }

export const GENERIC_FIX = "Try again in a minute. If it keeps happening, contact support and share the details.";
const SUPPORT_FIX = "Contact support. Nothing you did caused this.";
const GENERIC = { message: "Something went wrong on our side.", fix: GENERIC_FIX };

/** The text inside any thrown value (Error, Supabase error object, string). */
function rawText(raw: unknown): string {
  if (raw == null) return "";
  if (typeof raw === "string") return raw;
  if (raw instanceof Error) return raw.message;
  if (typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    for (const k of ["message", "error_description", "error", "details", "hint"]) {
      if (typeof o[k] === "string" && o[k]) return o[k] as string;
    }
    try { return JSON.stringify(raw); } catch { /* fall through */ }
  }
  return String(raw);
}

const TECHNICAL: RegExp[] = [
  /[{[]\s*"/,                                   // JSON
  /\bHTTP \d{3}\b/,
  /\(#\d+\)|#\d{3,}/,                           // Meta codes
  /\b[A-Z][A-Za-z]+(Exception|Error)\b/,        // MXFooException, TypeError
  /\[[A-Za-z ]+Error\]/,
  /\b[a-z0-9]+_[a-z0-9_]+\b/,                   // table / column names
  /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/,              // env names
  /\b(undefined|null|NaN)\b/,
  /\bE[A-Z]{4,}\b/,                             // ECONNREFUSED, ETIMEDOUT
  /\bat [\w.<>]+ \(/,                           // stack line
  /\bPGRST\d+|violates|relation "|schema cache|statement timeout/,
  /\.sql\b|\bmigration \d/i,
  /fetch failed|is not a function|is not defined|Cannot read propert|Unexpected token|not valid JSON/,
];

/** True when a person would read this as code rather than a sentence. */
export function looksTechnical(s: string): boolean {
  const t = s.replace(/\{[a-z_]+\}/gi, "");     // {first_name} is a placeholder people use
  return TECHNICAL.some(r => r.test(t));
}

type Family = { test: RegExp; message: string; fix: string } | { test: RegExp; send: true };

// Order matters: the first match wins.
const FAMILIES: Family[] = [
  // LeadSquared
  { test: /MXAPIRateLimit|\bMX\w*Exception[\s\S]*\b429\b|\b429\b[\s\S]*\bMX\w*Exception/, message: "LeadSquared is busy right now.", fix: "Updates will go through by themselves in a few minutes. Nothing to do." },
  { test: /leadsquared[\s\S]*(\b401\b|access key)|Invalid Access Key|MXUnAuthorized/i, message: "LeadSquared refused Mindbird's access key.", fix: "Check the LeadSquared keys in Settings, under Integrations." },
  { test: /MXInvalidEntityException|Lead does not exist/, message: "LeadSquared couldn't find this lead. It may have been merged or deleted.", fix: "Open the lead in LeadSquared to check, then try again." },
  { test: /MXDuplicateEntryException/, message: "This lead already exists in LeadSquared.", fix: "Nothing to do: the existing lead is used." },
  // AI provider (before Meta's rate limit: both say "Too Many Requests")
  { test: /exceeded your current quota|RESOURCE_EXHAUSTED|(GoogleGenerativeAI|gemini|openai|anthropic|generativelanguage)[\s\S]*(\b429\b|quota)/i, message: "The AI service has reached its limit for now.", fix: "Try again later. If it keeps happening, check the AI plan or key in Settings." },
  { test: /API key not valid|Incorrect API key|invalid x-api-key|API_KEY_INVALID/i, message: "The AI key was refused.", fix: "Check the AI key in Settings." },
  { test: /blocked due to SAFETY|finishReason\W+SAFETY|content_filter|PROHIBITED_CONTENT/, message: "The AI declined to answer this one.", fix: "Rephrase it and try again." },
  // No WhatsApp number behind the request: the deployment's own number is the
  // company's, so for anyone else this means "pick your number" (10 Dec).
  { test: /Missing META_WA_(ACCESS_TOKEN|WABA_ID|PHONE_NUMBER_ID)/, message: "No WhatsApp number is chosen for this.", fix: "Pick your number at the top of the screen. If none is listed, connect one under Numbers." },
  // Meta
  { test: /\(#190\)|OAuthException|Error validating access token|Session has expired|access token (has )?expired|Invalid OAuth access token/i, message: "The connection to Meta has expired.", fix: "Reconnect the number or page in Settings." },
  { test: /\(#(3|10|200|294)\)|Application does not have permission|missing permissions/i, message: "Meta didn't give Mindbird permission to do this.", fix: "Reconnect in Settings and allow every permission Meta asks for." },
  { test: /\(#(4|17|32|613|8000[4-8])\)|too many calls|rate limit|Too Many Requests/i, message: "Meta is limiting requests right now.", fix: "Try again in a few minutes." },
  { test: /\(#13[0-3]\d{3}\)|\b13[0-3]\d{3}\b|healthy ecosystem/, send: true },
  { test: /\(#100\)/, message: "Meta didn't accept one of the values sent.", fix: "Check the details you entered and try again." },
  // Database
  { test: /duplicate key|\b23505\b/, message: "This already exists.", fix: "Use a different name or open the existing one." },
  { test: /relation "[^"]+" does not exist|schema cache|column [\w.]+ does not exist|function [\w.]+(\([^)]*\))? does not exist|Could not find the function|PGRST20[0-5]/, message: "This part of Mindbird isn't set up yet.", fix: SUPPORT_FIX },
  { test: /statement timeout|canceling statement/, message: "That took too long to load.", fix: "Try again in a minute." },
  { test: /violates foreign key/, message: "This is linked to something that no longer exists.", fix: "Refresh the page and try again." },
  { test: /violates (not-null|check) constraint|invalid input syntax|value too long/, message: "Some of the information wasn't in the right form.", fix: "Check what you entered and try again." },
  // Files
  { test: /EntityTooLarge|Payload Too Large|exceeds the maximum allowed size|HTTP 413|FUNCTION_PAYLOAD_TOO_LARGE/, message: "That file is too big.", fix: "Use a smaller file and try again." },
  { test: /Unsupported Media Type|HTTP 415|InvalidMimeType/i, message: "That kind of file isn't supported.", fix: "Use a JPG, PNG, MP4 or PDF file." },
  // Network
  { test: /fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|\bETIMEDOUT\b|socket hang up|NetworkError|Load failed|Failed to fetch/, message: "Couldn't reach the service.", fix: "Check your connection and try again." },
  { test: /aborted due to timeout|timed out|TimeoutError|AbortError|ESOCKETTIMEDOUT|FUNCTION_INVOCATION_TIMEOUT|HTTP 504/, message: "That took too long to answer.", fix: "Try again in a minute." },
  // Our own setup
  { test: /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b (is )?(not set|missing|required)|\.sql\b|\bmigration \d{3,4}\b/, message: "Mindbird isn't fully set up for this yet.", fix: SUPPORT_FIX },
  // A program fault
  { test: /\b(TypeError|ReferenceError|SyntaxError|RangeError)\b|Cannot read propert|is not a function|is not defined|Unexpected token|not valid JSON/, ...GENERIC },
  // A bare status
  { test: /\bHTTP 5\d\d\b/, message: "The service had a problem on its side.", fix: GENERIC_FIX },
  { test: /\bHTTP 404\b/, message: "It couldn't be found. It may have been deleted.", fix: "Refresh the page and try again." },
  { test: /\bHTTP 40[13]\b/, message: "The service refused access.", fix: "Reconnect it in Settings, or sign in again." },
  { test: /\bHTTP 429\b/, message: "The service is busy right now.", fix: "Try again in a few minutes." },
];

function matchFamily(s: string): { message: string; fix: string } | null {
  // LeadSquared refuses the activity type Mindbird writes: the code is what a person must fix.
  if (/MXInvalidActivityException/.test(s)) {
    const code = /event (\d+)/i.exec(s)?.[1];
    return { message: `LeadSquared doesn't accept the activity type Mindbird writes to${code ? ` (code ${code})` : ""}.`, fix: "Check that this activity type exists and is active in LeadSquared settings." };
  }
  for (const f of FAMILIES) {
    if (!f.test.test(s)) continue;
    if ("send" in f) { const e = explainSendFailure(s); return { message: e.reason, fix: e.fix }; }
    return { message: f.message, fix: f.fix };
  }
  return null;
}

// "Could not queue the retry: duplicate key …": the start names what failed.
const ACTION_HEAD = /^(could ?n[o']?t|couldn't|can't|cannot|failed to|unable to|not sent|not saved|didn't)\b/i;

function splitHead(s: string): { head: string; tail: string } | null {
  const m = /: | — | - /.exec(s);
  if (!m) return null;
  const head = s.slice(0, m.index).trim();
  const tail = s.slice(m.index + m[0].length).trim();
  if (!tail || head.length > 120 || !ACTION_HEAD.test(head) || looksTechnical(head)) return null;
  return { head: head.replace(/[.\s]+$/, ""), tail };
}

// Sentences written for people on purpose, passed through untouched.
//  • tenantsecrets.unreadableSecretMessage: "Your saved LeadSquared access key
//    can't be read…" matched the LeadSquared-refused family and lost the
//    instruction to paste it again.
//  • templateguard.describeTemplates: the hijack early warning names the new
//    templates, and template names have underscores, so the whole alert read
//    as code and became "Something went wrong on our side" (12 Dec).
const ALREADY_PLAIN: RegExp[] = [
  /^Your saved [\w ]+ can't be read any more, so it isn't being used\. Paste it again in [^.]+ and press Save\.$/,
  /^\d+ TEMPLATES? THIS PORTAL DID NOT CREATE — /,
];

/** What went wrong and what to do, from any thrown value or error text. */
export function explainError(raw: unknown): PlainError {
  const s = rawText(raw).trim();
  if (!s) return { message: "Something went wrong.", fix: GENERIC_FIX };
  if (ALREADY_PLAIN.some(r => r.test(s))) return { message: s };
  const detail = redactDetail(s);

  const split = splitHead(s);
  if (split) {
    const fam = matchFamily(split.tail);
    if (fam) return { message: `${split.head}. ${fam.message}`, fix: fam.fix, detail };
    if (looksTechnical(split.tail)) return { message: `${split.head}.`, fix: GENERIC_FIX, detail };
    return { message: s };
  }
  const fam = matchFamily(s);
  if (fam) return { ...fam, detail };
  if (looksTechnical(s)) return { ...GENERIC, detail };
  return { message: s };
}

/** One sentence to show a person. */
export function plainError(raw: unknown): string {
  if (raw == null || raw === "") return "";
  const e = explainError(raw);
  return e.fix ? `${e.message} ${e.fix}` : e.message;
}

/**
 * A System health finding, for the person who has to act on it (15 Dec).
 *
 * A finding is a sentence a check wrote on purpose, not a thrown error. When it
 * names a setting or a table, that name is the instruction. plainError swapped
 * every such sentence for "Something went wrong on our side… contact support",
 * shown to the owner, who is support, about things that had not gone wrong.
 * A raw error inside a finding ("Meta unreachable: fetch failed") still gets
 * plain words. Only the "looks like code" fallback is dropped.
 */
export function plainFinding(raw: unknown): string {
  if (raw == null || raw === "") return "";
  const s = rawText(raw).trim();
  if (!s) return "";
  return splitHead(s) || matchFamily(s) ? plainError(s) : s;
}

/** The technical text, safe to show: phones, emails, keys and tokens masked; at most 400 characters. */
export function redactDetail(raw: string): string {
  let d = String(raw)
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<email>")
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, "<token>")
    .replace(/\bBearer\s+\S+/gi, "Bearer <token>")
    .replace(/([?&\s](?:access_token|api_?key|key|token|secret|signature|sig|password)=)[^&\s"']+/gi, "$1<hidden>")
    .replace(/\b(EAA[A-Za-z0-9]{20,}|AIza[\w-]{20,}|sk-[\w-]{16,})/g, "<token>")
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, "<token>")
    .replace(/\+?\d{8,}/g, m => `…${m.slice(-3)}`);
  if (d.length > 400) d = `${d.slice(0, 399)}…`;
  return d;
}

/** What a portal route sends: `{ error }` in plain words, plus masked `errorDetail`. */
export function errorBody<T>(raw: T): { error: string | T; errorDetail?: string } {
  if (raw == null || (raw as unknown) === "") return { error: raw };
  const e = explainError(raw);
  const error = e.fix ? `${e.message} ${e.fix}` : e.message;
  return e.detail ? { error, errorDetail: e.detail } : { error };
}
