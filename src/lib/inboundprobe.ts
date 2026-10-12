// Is anyone actually calling us?
//
// ── Why this exists ─────────────────────────────────────────────────────────
//
// The LeadSquared stage webhook has never fired. Three days after the
// Automation was reported as built, not one of 3,006 contacts carries an
// lsq_stage. The problem is that from in here, three completely different
// failures look identical:
//
//   · LeadSquared is not calling us at all        → nothing
//   · LeadSquared is calling with the wrong secret → nothing (we answer 401)
//   · LeadSquared is calling the wrong URL         → nothing (404 elsewhere)
//
// Each has a different fix and a different owner, and we had no way to tell
// them apart, so the debugging loop was "change something in the console, wait,
// look at an empty table, guess again". That loop had already run for three
// days when this was written.
//
// So: every attempt is recorded, INCLUDING the rejected ones. A 401 is the
// single most useful thing this can capture, because it proves the automation
// exists and is pointed at the right place — leaving only the credential.
//
// ── What is recorded, and what deliberately is not ──────────────────────────
//
// Timestamps, HTTP status, a short reason, and the SHAPE of the body: which
// field names arrived and whether each had a non-empty value. No values, ever.
//
// The shape is the point. "@{Lead:Phone,}" that LeadSquared failed to resolve
// arrives as a present-but-empty field, which is indistinguishable from a
// correct call when you only count requests — and it is a real failure mode
// here, because ProspectID is not mail-mergeable in this account and silently
// sends nothing. `Phone: false` in a sample says that in one glance.
//
// Secrets are never recorded, not even their length. The only thing said about
// a credential is whether one arrived and whether it matched.
//
// In wa_settings rather than a table so it needs no migration and can be read
// the moment it has data. Read-modify-write is not atomic; at webhook volumes
// a lost increment is noise, and the samples are what get used in practice.
import { getSetting, setSetting } from "./store";
import { parseLooseJson } from "./loosejson";

const MAX_SAMPLES = 25;

/** One probe per entry point, so a quiet webhook is distinguishable from a quiet button. */
export const INBOUND_PROBES = {
  lsqWebhook: "inbound_probe:lsq_webhook",
  rnrNudge: "inbound_probe:rnr_nudge",
} as const;

export type InboundProbeKey = (typeof INBOUND_PROBES)[keyof typeof INBOUND_PROBES];

export interface InboundSample {
  at: string;
  status: number;
  /** Short, non-sensitive: "ok", "no credential", "bad credential", "no phone"… */
  reason: string;
  /** field name → did it arrive with a non-empty value. Names only, never values. */
  shape?: Record<string, boolean>;
  /** Which HTTP method, because a GET where a POST was configured is a real mistake. */
  method?: string;
}

export interface InboundProbeReport {
  firstAt: string;
  lastAt: string;
  seen: number;
  /** HTTP status → count. A wall of 401s is a credential; silence is a console. */
  statuses: Record<string, number>;
  samples: InboundSample[];
}

/**
 * Describe a request body by its field names.
 *
 * Returns which keys arrived and whether each carried a usable value. An
 * unresolved mail-merge token ("@{Lead:Phone,}") counts as EMPTY, because that
 * is what it is to us — LeadSquared sends the literal token when a field is
 * not mail-mergeable, and treating it as present would hide the exact failure
 * this is here to catch.
 */
export function bodyShape(body: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!body || typeof body !== "object" || Array.isArray(body)) return out;
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    if (Object.keys(out).length >= 40) break;              // a runaway payload is not worth storing
    const s = String(v ?? "").trim();
    const unresolved = /^@\{.*\}$/.test(s) || /^(null|undefined)$/i.test(s);
    out[k.slice(0, 40)] = s.length > 0 && !unresolved;
  }
  return out;
}

/**
 * What an UNPARSEABLE body looks like, structurally, with nothing readable
 * left in it.
 *
 * When LeadSquared's button started answering "Invalid JSON" there was no way
 * to see why: bodyShape needs valid JSON, so an unparseable body recorded
 * nothing at all and the next move was a guess.
 *
 * Every run of letters and digits becomes a dot, so only punctuation and
 * structure survive. That is enough to tell these apart at a glance —
 *
 *   {"·":"·","·":"·"}     JSON, so the fault is inside it
 *   ·=·&·=·               form-encoded, wrong Content-Type
 *   "{\"·\":\"·\"}"       JSON encoded twice, sent as a string
 *   {"·":,"·":"·"}        a merge field vanished and took its value with it
 *
 * — and none of them contains a phone number, a name, or a token.
 */
export function bodySkeleton(raw: string): string {
  return raw.slice(0, 300).replace(/[\p{L}\p{N}_+\-@.]+/gu, "·").replace(/\s+/g, "");
}

/**
 * Record one attempt. Never throws, and never delays the answer — a
 * measurement must not be able to break the thing it measures.
 */
export async function recordInbound(
  key: InboundProbeKey,
  s: { status: number; reason: string; shape?: Record<string, boolean>; method?: string },
): Promise<void> {
  try {
    const now = new Date().toISOString();
    const prev = await getSetting<InboundProbeReport | null>(key, null);
    const statuses = { ...(prev?.statuses ?? {}) };
    statuses[String(s.status)] = (statuses[String(s.status)] ?? 0) + 1;
    const sample: InboundSample = {
      at: now, status: s.status, reason: s.reason.slice(0, 120),
      ...(s.shape && Object.keys(s.shape).length ? { shape: s.shape } : {}),
      ...(s.method ? { method: s.method } : {}),
    };
    await setSetting(key, {
      firstAt: prev?.firstAt ?? now,
      lastAt: now,
      seen: (prev?.seen ?? 0) + 1,
      statuses,
      samples: [sample, ...(prev?.samples ?? [])].slice(0, MAX_SAMPLES),
    } satisfies InboundProbeReport);
  } catch {
    // Deliberately silent. If the probe cannot write, the request still works.
  }
}

export async function readInbound(key: InboundProbeKey): Promise<InboundProbeReport | null> {
  return getSetting<InboundProbeReport | null>(key, null);
}

/**
 * The one-line answer to "why is nothing happening?", written for a person
 * who is about to go and change something in a console.
 */
export function diagnose(r: InboundProbeReport | null): string {
  if (!r || !r.seen) return "No request has ever arrived. LeadSquared is not calling this URL — check the Automation exists, is ACTIVE, and that its webhook action has the right address.";
  const unauthorised = (r.statuses["401"] ?? 0) + (r.statuses["403"] ?? 0);
  const ok = r.statuses["200"] ?? 0;
  const last = r.samples[0];
  if (unauthorised && !ok) return `${unauthorised} request(s) arrived and every one was rejected as unauthenticated. The Automation is wired correctly — only the secret is wrong. Last attempt ${r.lastAt}.`;
  if (ok && last?.shape && last.shape.Phone === false && last.shape.Mobile === false) {
    return `Requests are arriving and authenticating, but the last one carried no usable phone number — the mail-merge tokens are not resolving. Check the field names in the webhook body. Last attempt ${r.lastAt}.`;
  }
  if (ok) return `${ok} request(s) have arrived and been accepted. Last at ${r.lastAt}.`;
  return `${r.seen} request(s) arrived; none succeeded. Statuses: ${JSON.stringify(r.statuses)}. Last at ${r.lastAt}.`;
}

/**
 * Wrap a route handler so the attempt is recorded whatever it answers —
 * including the 401 that keyScoped returns before the handler ever runs.
 *
 * Applied OUTSIDE keyScoped (`probed(key, keyScoped(scope, handler))`) for
 * exactly that reason: a rejected credential is the single most diagnostic
 * thing a silent integration can tell you, and from inside the wrapper it is
 * invisible.
 *
 * The body is read through a clone, so the handler still gets to read it.
 */
export function probed<A extends [Request, ...unknown[]], R extends Response>(
  key: InboundProbeKey,
  handler: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  return async (...args: A): Promise<R> => {
    const req = args[0];
    const method = req.method;

    // Which credential route was used — never the value.
    //
    // A 401 with no further detail cost an hour: "LeadSquared sent no token"
    // and "LeadSquared sent the wrong token" are different problems with
    // different fixes, and both look like one word.
    let cred = "none";
    try {
      const u = new URL(req.url);
      const parts: string[] = [];
      if (req.headers.get("authorization")) parts.push("Authorization header");
      if (req.headers.get("x-crm-token")) parts.push("x-crm-token header");
      if (u.searchParams.get("token")) parts.push("?token=");
      else if (u.search) {
        // A parameter NAME can itself be the secret: pasting a bare token
        // into the query string makes URLSearchParams read it as a key with
        // an empty value — which is exactly the mistake made here, and
        // printing the key would put the credential in the log.
        //
        // So a name is only echoed when it plainly is not a secret: short,
        // and not a long run of hex.
        const names = [...u.searchParams.keys()].map(k => {
          // "token=<value>" swallowed whole into the key is a client that
          // encoded the "=" — worth saying so, since it looks identical to a
          // bare paste and has a different cause.
          if (/^token=/i.test(k)) return "<token= with an encoded '='>";
          return k.length > 20 || /^[0-9a-f]{16,}$/i.test(k) ? "<nameless value>" : k;
        });
        parts.push(`?${names.join(",")}`);
      }
      if (parts.length) cred = parts.join(" + ");
    } catch { /* unparseable url */ }

    let shape: Record<string, boolean> | undefined;
    let skeleton = "";
    let contentType = "";
    if (method !== "GET") {
      contentType = (req.headers.get("content-type") ?? "").split(";")[0].trim();
      const raw = await req.clone().text().catch(() => "");
      // The same tolerant parse the routes use, so the probe reports what the
      // handler will actually see rather than what a strict parse would.
      const parsed = raw ? parseLooseJson(raw) : undefined;
      if (parsed !== undefined) shape = bodyShape(parsed);
      else if (raw) skeleton = bodySkeleton(raw);
    }
    let res: R;
    try {
      res = await handler(...args);
    } catch (e) {
      await recordInbound(key, { status: 500, reason: `${e instanceof Error ? e.message : "handler threw"} · credential: ${cred}`, shape, method });
      throw e;
    }
    // The reason comes from the response body where the route gave one, so a
    // refusal reads as the sentence the caller actually received.
    let reason = res.status === 200 ? "ok" : `HTTP ${res.status}`;
    try {
      const d = await res.clone().json() as { error?: unknown; reason?: unknown; why?: unknown; sent?: unknown };
      const said = d?.error ?? d?.reason ?? d?.why;
      if (said) reason = String(said);
      else if (d?.sent === true) reason = "sent";
    } catch { /* not JSON */ }
    // The credential route is named on every refusal, because that is the
    // only question a 401 leaves open.
    if (skeleton) reason = `${reason} · body(${contentType || "no content-type"}): ${skeleton}`;
    await recordInbound(key, { status: res.status, reason: res.status === 401 || res.status === 403 ? `${reason} · credential: ${cred}` : reason, shape, method });
    return res;
  };
}
