import { NextResponse, after } from "next/server";
import { upsertContacts, getContactByPhone } from "@/lib/store";
import { fireTrigger } from "@/lib/autosend";
import { keyScoped } from "@/lib/routescope";
import { apiFailure } from "@/lib/apierror";

// POST /api/contacts — push contacts in (server-to-server).
// Body: { contacts: [{ phone, name?, email?, tags?, attributes? }], overwriteAttributes? }
// `attributes` is text → text. An existing contact keeps the attributes it has
// unless `overwriteAttributes` is true (the sender's values then win).
// Newly-added contacts fire the 'contact_added' auto-send (if configured).

// One request, one batch. Without a cap the array is whatever the caller sends,
// and the automation pass below is one round trip PER ROW — so a nightly sync
// posting its whole 40,000-contact list did 40,000 sequential queries inside a
// single HTTP request. It never finished: the platform killed the invocation
// somewhere in the middle, the caller saw a timeout rather than an error, and
// retried the identical body. The contacts were already written by then, so
// each retry re-walked the same list from the start.
//
// 1,000 is not arbitrary — it is PostgREST's own response ceiling, the number
// this codebase has already been bitten by once, so a batch that fits here is
// a batch that behaves predictably everywhere downstream.
const MAX_BATCH = 1000;

const MAX_ATTRS = 30, MAX_ATTR_LEN = 500;
function validAttributes(a: unknown): a is Record<string, string> {
  if (!a || typeof a !== "object" || Array.isArray(a)) return false;
  const entries = Object.entries(a as Record<string, unknown>);
  return entries.length <= MAX_ATTRS
    && entries.every(([k, v]) => k.length > 0 && k.length <= 100 && typeof v === "string" && v.length <= MAX_ATTR_LEN);
}

export const POST = keyScoped("contacts", async (req: Request) => {
  let body: { contacts?: { phone: string; name?: string; email?: string; tags?: string[]; attributes?: Record<string, string> }[]; overwriteAttributes?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const rows = Array.isArray(body.contacts) ? body.contacts : [];
  if (rows.length === 0) return NextResponse.json({ error: "contacts[] required" }, { status: 400 });
  if (rows.length > MAX_BATCH) {
    // Refused whole rather than silently truncated. A caller who sends 5,000
    // and is told "ok" for the first 1,000 has no way to discover which 4,000
    // are missing, and will find out from the customers who never got messaged.
    return NextResponse.json(
      { error: `Too many contacts in one request (${rows.length}). Send at most ${MAX_BATCH} per call.` },
      { status: 413 },
    );
  }

  // Checked before anything is written: one bad row is a 400 the caller can
  // fix, not a batch that landed halfway.
  const bad = rows.findIndex(r => r.attributes !== undefined && !validAttributes(r.attributes));
  if (bad >= 0) {
    return NextResponse.json(
      { error: `contacts[${bad}].attributes must be text values (at most ${MAX_ATTRS} keys, ${MAX_ATTR_LEN} characters each).` },
      { status: 400 },
    );
  }

  try {
    const result = await upsertContacts(rows, "api", undefined, { overwriteAttributes: body.overwriteAttributes === true });

    // Fire 'contact_added' for the newly inserted contacts — AFTER the response.
    //
    // This was inline, and it is the expensive half of the request: a lookup per
    // row, then possibly a send. None of it changes the answer the caller gets,
    // which is the count upsertContacts already returned, so making them wait
    // for it only widened the window in which a timeout could strand the work.
    //
    // after() runs once the response is sent, so a slow automation pass now
    // costs the caller nothing and cannot turn a successful import into a 504.
    after(async () => {
      for (const r of rows) {
        try {
          const c = await getContactByPhone(r.phone);
          // source === "api" identifies the ones this call actually inserted:
          // the upsert ignores duplicates, so a contact that already existed
          // keeps whatever source first created it and is not re-nudged.
          if (c && c.source === "api") {
            await fireTrigger({ trigger: "contact_added", triggerKey: null, contactId: c.id, phone: c.phone, name: c.name });
          }
        } catch (e) {
          // One bad row must not stop the rest of the batch being welcomed.
          console.error("[contacts] contact_added failed", r.phone, e);
        }
      }
    });

    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    return apiFailure("contacts", err);
  }
});
