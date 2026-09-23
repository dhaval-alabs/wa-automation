// What an external caller is told when something breaks on our side.
//
// ── The problem ─────────────────────────────────────────────────────────────
//
// Five routes on the integration API answered a 500 with `String(err)` or
// errorMessage(err) — whatever the Supabase client, the Graph client or a
// thrown object happened to contain. That hands a customer's integration our
// table names, constraint names, internal error codes, and occasionally a URL
// with a key in it. It is also useless to them: "duplicate key value violates
// unique constraint wa_contacts_tenant_phone_key" tells an integration author
// nothing they can act on, while telling anyone else quite a lot about the
// schema.
//
// The routes that already got this right show the shape: /api/crm/broadcast
// returns its typed BroadcastError message (written for a caller) and a flat
// "Internal error" for anything else.
//
// ── Why not a new error envelope ────────────────────────────────────────────
//
// The audit that found this recommended standardising every response on
// { success: false, error: { code, message, details } }. That is a nicer shape
// and it is a BREAKING change to a live API: the CRM panel, the LeadSquared
// automations and any customer script all read `error` as a string today, and
// a silent reshape turns their error handling into `[object Object]` at the
// exact moment something has already gone wrong.
//
// So the envelope stays. What changes is what goes inside it, which is the
// part that was actually a defect.

import { NextResponse } from "next/server";

/**
 * A failure the CALLER caused and can fix. The message is shown to them.
 *
 * Throw this for "templateName required", "that number is opted out", "the
 * template is not approved" — anything where the answer is something the
 * integration author does differently next time.
 */
export class ApiError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Turn a thrown value into a response for an external caller.
 *
 * ApiError passes its own message through, because it was written for them.
 * Everything else becomes a flat sentence and is logged in full server-side,
 * with `where` naming the route so the log line is findable.
 *
 * The status is kept at 500 rather than dressed up: a caller's retry logic
 * keys on the status, and turning our fault into a 400 would stop them
 * retrying something that might well succeed on the second attempt.
 */
export function apiFailure(where: string, err: unknown): NextResponse {
  if (err instanceof ApiError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  console.error(`[${where}] unhandled`, err);
  return NextResponse.json({ error: "Internal error" }, { status: 500 });
}
