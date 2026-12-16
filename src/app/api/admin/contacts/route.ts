import { NextResponse } from "next/server";
import { listContacts, upsertContacts, getContactByPhone, type ContactAttrFilter } from "@/lib/store";
import { contactsForCampaign } from "@/lib/campaignfilter";
import { fireTrigger } from "@/lib/autosend";
import { grantConsentBulk, consentMissing, addBatchMembers } from "@/lib/audience";
import { currentUser } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET — CRM-style contact list. Supports search, tag, created-at window,
// last-seen window (last inbound message), and attribute conditions
// (?attrs=[{"key","op":"is"|"is_not"|"contains","value"}] JSON-encoded).
export const GET = scoped(async (req: Request) => {
  const url = new URL(req.url);
  const tag = url.searchParams.get("tag");
  const search = url.searchParams.get("search");
  const offset = parseInt(url.searchParams.get("offset") ?? "0", 10) || 0;
  const limit = Math.min(500, parseInt(url.searchParams.get("limit") ?? "25", 10) || 25);
  let attrs: ContactAttrFilter[] = [];
  try {
    const raw = url.searchParams.get("attrs");
    if (raw) attrs = (JSON.parse(raw) as ContactAttrFilter[]).filter(a => a?.key && ["is", "is_not", "contains"].includes(a.op)).slice(0, 10);
  } catch { /* malformed attrs → ignore */ }
  try {
    // A campaign: everyone it went out to (campaignfilter.ts), with the other
    // filters that apply to a person. The screen never combines it with a batch.
    const campaign = url.searchParams.get("campaign");
    if (campaign) {
      const { data, total } = await contactsForCampaign(campaign, {
        tag, search, offset, limit, attrs,
        status: url.searchParams.get("status"),
        source: url.searchParams.get("source"),
        createdFrom: url.searchParams.get("createdFrom"),
        createdTo: url.searchParams.get("createdTo"),
      });
      if (url.searchParams.get("export") === "1" && offset === 0) {
        logActivity(await currentUser(), "contacts.export", `downloaded the people a campaign went to (${total ?? 0} matching)`);
      }
      return NextResponse.json({ contacts: data, total });
    }
    const { data, total } = await listContacts({
      tag, search, offset, limit, attrs,
      batchId: url.searchParams.get("batchId") || undefined,
      status: url.searchParams.get("status"),
      source: url.searchParams.get("source"),
      createdFrom: url.searchParams.get("createdFrom"),
      createdTo: url.searchParams.get("createdTo"),
      seenFrom: url.searchParams.get("seenFrom"),
      seenTo: url.searchParams.get("seenTo"),
    });
    // A download of the list (the screen pages through with export=1): one
    // record per download, on its first page, for the audit trail.
    if (url.searchParams.get("export") === "1" && offset === 0) {
      logActivity(await currentUser(), "contacts.export", `downloaded the contact list (${total ?? 0} matching)`);
    }
    return NextResponse.json({ contacts: data, total });
  } catch (err) {
    return NextResponse.json({ ...errorBody(err) }, { status: 500 });
  }
});

// POST — import a batch of contacts (from CSV parsed client-side).
// Body: { contacts: [{ phone, name?, email?, tags?, attributes? }],
//         consent?: { source, method, evidence?, at? }, batchId? }
// Extra CSV columns arrive as attributes and land on contacts.attributes.
//
// CONSENT: uploading a file does not create consent, and Meta exposes no way to
// check it, so the importer must declare where the opt-in came from. Declaring
// it is optional — the import still succeeds without it — but those contacts
// then hold no opt-in and the send gate skips them for marketing templates.
// The response says exactly how many, so "why did my broadcast only reach 40 of
// 500?" is answered here rather than after a send.
export const POST = scoped(async (req: Request) => {
  let body: {
    contacts?: { phone: string; name?: string; email?: string; tags?: string[]; attributes?: Record<string, string> }[];
    consent?: { source?: string; method?: string; evidence?: string; at?: string };
    batchId?: string;
    // Ticked "Update details people already have": the file's values replace
    // saved ones (this month's amounts, new dates), so a broadcast filling
    // blanks from their details sends what the file says. Off by default: an
    // import fills, it does not overwrite. Blank cells never erase anything.
    updateDetails?: boolean;
  };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const rows = Array.isArray(body.contacts) ? body.contacts : [];
  if (rows.length === 0) return NextResponse.json({ error: "contacts[] required" }, { status: 400 });
  const consent = body.consent;
  // A half-declared consent record is worse than none: it asserts opt-in while
  // recording nothing that could evidence it.
  if (consent && (!consent.source?.trim() || !consent.method?.trim())) {
    return NextResponse.json({ error: "consent needs both a source and a method describing how opt-in was obtained" }, { status: 400 });
  }
  try {
    const filled = rows.map(r => r.attributes
      ? { ...r, attributes: Object.fromEntries(Object.entries(r.attributes).filter(([, v]) => String(v ?? "").trim())) }
      : r);
    const result = await upsertContacts(filled, "import", undefined, { overwriteAttributes: body.updateDetails === true });
    // Fire 'contact_added' automation for newly imported contacts.
    for (const r of rows) {
      const c = await getContactByPhone(r.phone);
      if (c && c.source === "import") {
        await fireTrigger({ trigger: "contact_added", triggerKey: null, contactId: c.id, phone: c.phone, name: c.name }).catch(() => undefined);
      }
    }
    const who = await currentUser();
    const actor = who?.name || who?.email || "admin";
    const phones = rows.map(r => r.phone);

    let consented = 0;
    if (consent) {
      consented = await grantConsentBulk(phones, {
        source: consent.source!.trim(), method: consent.method!.trim(),
        evidence: consent.evidence?.trim() || null, actor, at: consent.at,
      });
    }
    // Optionally drop the whole import straight into a batch, so "upload a list
    // and broadcast to it" is one flow instead of an upload followed by hunting
    // for the new rows in the contact table.
    let addedToBatch = 0;
    if (body.batchId) {
      const ids: string[] = [];
      for (const r of rows) {
        const c = await getContactByPhone(r.phone);
        if (c) ids.push(c.id);
      }
      addedToBatch = await addBatchMembers(body.batchId, ids, actor);
    }
    const noConsent = (await consentMissing(phones)).size;

    logActivity(who, "contacts.import",
      `${result.inserted} added, ${result.updated ?? 0} updated, ${result.skipped} skipped${consent ? `, ${consented} consent recorded (${consent.source})` : ", no consent declared"}`);
    return NextResponse.json({
      success: true, ...result, consented, addedToBatch, noConsent,
      warning: noConsent > 0
        ? `${noConsent} of ${phones.length} contacts have no opt-in on record and will be skipped on marketing broadcasts.`
        : null,
    });
  } catch (err) {
    return NextResponse.json({ ...errorBody(err) }, { status: 500 });
  }
});
