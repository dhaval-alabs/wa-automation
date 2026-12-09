import { consentProblem, grantConsentFromApi, type ApiConsent } from "@/lib/apiconsent";
import { aiTenantId } from "@/lib/ai-tenant";
import { NextResponse, after } from "next/server";
import { upsertContacts, getContactByPhone, contactIdsForPhones } from "@/lib/store";
import { ensureBatchIds, addBatchMembers } from "@/lib/audience";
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
// Batches a contact may name: created on first use, then reused by name.
const MAX_BATCH_NAMES = 5, MAX_BATCH_NAME_LEN = 80;
function validBatchNames(b: unknown): b is string[] {
  return Array.isArray(b) && b.length <= MAX_BATCH_NAMES
    && b.every(n => typeof n === "string" && n.trim().length > 0 && n.trim().length <= MAX_BATCH_NAME_LEN);
}
function validAttributes(a: unknown): a is Record<string, string> {
  if (!a || typeof a !== "object" || Array.isArray(a)) return false;
  const entries = Object.entries(a as Record<string, unknown>);
  return entries.length <= MAX_ATTRS
    && entries.every(([k, v]) => k.length > 0 && k.length <= 100 && typeof v === "string" && v.length <= MAX_ATTR_LEN);
}

export const POST = keyScoped("contacts", async (req: Request) => {
  // batches: the batches each contact belongs in, by name ("Masterclass"), made on first use.
  // skipAutomations: an import — save the contacts, fire no 'contact_added' for them.
  // consent: the person's marketing opt-in, collected by the caller's own form
  // ({ grantedAt, text, method }): recorded once, never withdrawn (apiconsent.ts).
  let body: { contacts?: { phone: string; name?: string; email?: string; tags?: string[]; attributes?: Record<string, string>; batches?: string[]; consent?: ApiConsent }[]; overwriteAttributes?: boolean; skipAutomations?: boolean };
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

  const badBatch = rows.findIndex(r => r.batches !== undefined && !validBatchNames(r.batches));
  if (badBatch >= 0) {
    return NextResponse.json(
      { error: `contacts[${badBatch}].batches must be at most ${MAX_BATCH_NAMES} names, each 1-${MAX_BATCH_NAME_LEN} characters.` },
      { status: 400 },
    );
  }

  const badConsent = rows.findIndex(r => consentProblem(r.consent) !== null);
  if (badConsent >= 0) {
    return NextResponse.json({ error: `contacts[${badConsent}].${consentProblem(rows[badConsent].consent)}` }, { status: 400 });
  }

  try {
    const { insertedPhones, ...result } = await upsertContacts(rows.map(({ batches: _b, consent: _c, ...r }) => r), "api", undefined, { overwriteAttributes: body.overwriteAttributes === true });

    // Batches before the response: the caller (a broadcast tomorrow) relies on
    // the contact being in them once this returns. One lookup for every
    // batch name in the request, one for the contacts, one insert per batch.
    let batched = 0;
    const named = rows.filter(r => r.batches?.length);
    if (named.length) {
      const names = new Map(named.flatMap(r => r.batches ?? []).map(n => [n.trim().toLowerCase(), n.trim()] as const));
      const batchIds = await ensureBatchIds([...names.values()]);
      const contactIds = await contactIdsForPhones(named.map(r => r.phone));
      const byBatch = new Map<string, string[]>();
      for (const r of named) {
        const cid = contactIds.get(r.phone.replace(/\D/g, ""));
        if (!cid) continue;
        for (const n of r.batches ?? []) {
          const bid = batchIds.get(n.trim().toLowerCase());
          if (bid) byBatch.set(bid, [...(byBatch.get(bid) ?? []), cid]);
        }
      }
      for (const [bid, ids] of byBatch) { await addBatchMembers(bid, ids, "api"); batched += ids.length; }
    }

    // Marketing opt-ins collected by the caller's form, before the response so
    // a broadcast sent straight after can reach them. The business is the
    // key's, never the body's.
    let consented = 0;
    const tenantId = aiTenantId();
    if (tenantId && rows.some(r => r.consent)) {
      consented = await grantConsentFromApi(tenantId, rows).catch(e => { console.error("[contacts] consent not recorded", e); return 0; });
    }

    // Fire 'contact_added' for the newly inserted contacts — AFTER the response.
    //
    // This was inline, and it is the expensive half of the request: a lookup per
    // row, then possibly a send. None of it changes the answer the caller gets,
    // which is the count upsertContacts already returned, so making them wait
    // for it only widened the window in which a timeout could strand the work.
    //
    // after() runs once the response is sent, so a slow automation pass now
    // costs the caller nothing and cannot turn a successful import into a 504.
    // Only the phones this request actually inserted. Checking source === "api"
    // instead re-welcomed every API-created contact on every later update (a
    // status change pushed by the same integration, say). An import that asks
    // for skipAutomations welcomes nobody.
    const fresh = body.skipAutomations === true ? [] : (insertedPhones ?? []);
    after(async () => {
      for (const phone of fresh) {
        try {
          const c = await getContactByPhone(phone);
          if (c) {
            await fireTrigger({ trigger: "contact_added", triggerKey: null, contactId: c.id, phone: c.phone, name: c.name });
          }
        } catch (e) {
          // One bad row must not stop the rest of the batch being welcomed.
          console.error("[contacts] contact_added failed", `…${String(phone ?? "").slice(-4)}`, e);
        }
      }
    });

    return NextResponse.json({ success: true, ...result, batched, consented });
  } catch (err) {
    return apiFailure("contacts", err);
  }
});
