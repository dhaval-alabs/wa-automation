// Paid WhatsApp leads: one Source, the page label in mx_Type_Filter.
//
// Spec, 5 Oct 2026 (Sabrish via Dhaval). Reports group on Source, and eleven
// separate ppc-wa-* values split every paid figure eleven ways. So a new lead
// from a paid landing-page tap gets Source "PPC-whatsapp" and the per-page
// label (ppc-wa-ds-delhi, …) moves to mx_Type_Filter.
//
// mx_Type_Filter is a Select. The spec assumed an unlisted option would make
// LeadSquared discard the whole payload, taking mx_gclid and mx_sclx_id with
// it. Tested against the live CRM on 5 Oct 2026, that is NOT what this field
// does: an arbitrary string is accepted and stored. The label is still written
// in its own request — see setLeadTypeFilter for why that stays — so the click
// identifiers cannot be collateral either way.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { setLeadTypeFilter, PPC_WA_LABEL, pushWaActivity, waLeadAttribution, PAID_WA_SOURCE } from "../leadsquared";

type Call = { url: string; body?: string };

function stub(calls: Call[], opts: { existingLead?: string | null; existingTypeFilter?: string; capturedId?: string; typeFilterReply?: { status: number; body: string } } = {}) {
  calls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: { body?: string }) => {
    const u = String(url);
    calls.push({ url: u, body: init?.body });
    if (u.includes("RetrieveLeadByPhoneNumber")) {
      const leads = opts.existingLead
        ? [{ ProspectID: opts.existingLead, ...(opts.existingTypeFilter ? { mx_Type_Filter: opts.existingTypeFilter } : {}) }]
        : [];
      return { ok: true, status: 200, json: async () => leads, text: async () => JSON.stringify(leads) } as unknown as Response;
    }
    if (u.includes("Lead.Update") && String(init?.body).includes("mx_Type_Filter")) {
      const r = opts.typeFilterReply ?? { status: 200, body: '{"Status":"Success"}' };
      return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => r.body, json: async () => JSON.parse(r.body) } as unknown as Response;
    }
    if (u.includes("Lead.Capture")) {
      return { ok: true, status: 200, json: async () => ({ Message: { Id: opts.capturedId ?? "NEW-LEAD" } }), text: async () => "" } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => ({ Status: "Success" }), text: async () => '{"Status":"Success"}' } as unknown as Response;
  }));
}

const ENV = { ...process.env };
beforeEach(() => {
  process.env = { ...ENV, LSQ_ACCESS_KEY: "ak", LSQ_SECRET_KEY: "sk", LSQ_API_HOST: "https://lsq.test", LSQ_ACTIVITY_CODE: "210" };
  delete process.env.LSQ_AUTOCREATE_LEADS;   // defaults ON
});
afterEach(() => { vi.unstubAllGlobals(); process.env = { ...ENV }; });

describe("the eleven labels Handle Hub issues", () => {
  // Read out of wa_handle_sources on 5 Oct 2026 — the list Sabrish adds to the
  // dropdown. The spec knew nine; ppc-wa-courses and ppc-wa-da-bangalore are
  // the two it was missing.
  const LABELS = [
    "ppc-wa-courses", "ppc-wa-da-bangalore", "ppc-wa-da-delhi", "ppc-wa-da-gurgaon",
    "ppc-wa-da-noida", "ppc-wa-ds-bangalore", "ppc-wa-ds-delhi", "ppc-wa-ds-gurgaon",
    "ppc-wa-ds-noida", "ppc-wa-ds-specialization", "ppc-wa-placement",
  ];

  it("accepts every one of them", () => {
    for (const l of LABELS) expect(PPC_WA_LABEL.test(l), l).toBe(true);
  });

  it("rejects the Handle Hub labels that are NOT paid search", () => {
    // Relabelling these "PPC-whatsapp" would invent paid traffic nobody bought.
    for (const l of ["GMB_Whatsapp_Noida", "organic-whatsapp", "Masterclass", "Callback",
                     "Classroom", "Brochures - Whatsapp", "Email Templates - Whatsapp"]) {
      expect(PPC_WA_LABEL.test(l), l).toBe(false);
    }
  });

  it("rejects anything that could not be a label at all", () => {
    for (const bad of ["", "ppc-wa-", "ppc-wa", "ppc-wa-x y", "ppc-wa-x'; drop--", "ppc-whatsapp", "PPC-whatsapp"]) {
      expect(PPC_WA_LABEL.test(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("setLeadTypeFilter", () => {
  const calls: Call[] = [];

  it("writes the label alone, by lead id", async () => {
    stub(calls);
    expect(await setLeadTypeFilter("L1", "ppc-wa-ds-delhi")).toBe(true);
    const c = calls.find(x => x.url.includes("Lead.Update"))!;
    expect(c.url).toContain("leadId=L1");
    // ONE attribute. Anything else riding along is what this exists to prevent.
    expect(JSON.parse(c.body!)).toEqual([{ Attribute: "mx_Type_Filter", Value: "ppc-wa-ds-delhi" }]);
  });

  it("refuses a label that isn't ppc-wa-* instead of sending it", async () => {
    stub(calls);
    expect(await setLeadTypeFilter("L1", "Organic")).toBe(false);
    expect(calls.filter(c => c.url.includes("Lead.Update"))).toHaveLength(0);
  });

  it("reports a rejection it CAN see rather than trusting HTTP 200", async () => {
    stub(calls, { typeFilterReply: { status: 200, body: '{"Status":"Error","ExceptionType":"MXUnknownAttributeException"}' } });
    expect(await setLeadTypeFilter("L1", "ppc-wa-ds-delhi")).toBe(false);
  });

  it("sends the label ALONE, whatever LeadSquared does with it", async () => {
    // Measured on the live CRM, 5 Oct 2026: mx_Type_Filter is a Select, but an
    // unlisted value is ACCEPTED and stored, not discarded — the spec assumed
    // otherwise and so did the first version of this test. Reads there lag
    // writes by 7-37s, and a read taken too early returns the old value and
    // looks exactly like a rejection. That is how the wrong conclusion was
    // reached. Allow 40s before believing a read-back of this field.
    //
    // So this is no longer load-bearing for this field. It stays because the
    // whole-payload rejection documented on the inbound path is real on Select
    // fields generally, and the alternative risks the click identifiers to save
    // one call on first contact. Pinned so the isolation is not quietly undone.
    stub(calls, { typeFilterReply: { status: 200, body: '{"Status":"Success","Message":{"AffectedRows":1}}' } });
    expect(await setLeadTypeFilter("L1", "ppc-wa-ds-delhi")).toBe(true);
    const sent = calls.filter(c => c.url.includes("Lead.Update"));
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0].body!)).toHaveLength(1);                     // the label travels ALONE
  });

  it("never throws, whatever LeadSquared does", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("socket hang up"); }));
    await expect(setLeadTypeFilter("L1", "ppc-wa-ds-delhi")).resolves.toBe(false);
  });
});

describe("a new paid lead", () => {
  const calls: Call[] = [];
  const captureBody = () => JSON.parse(calls.find(c => c.url.includes("Lead.Capture"))!.body!);

  it("is created with Source ppc-whatsapp and the label in a SEPARATE call", async () => {
    stub(calls, { existingLead: null });
    await pushWaActivity({
      phone: "+919000000101", direction: "inbound", body: "hi", via: "lead",
      source: "PPC-whatsapp", typeFilter: "ppc-wa-ds-delhi",
      fields: [{ Attribute: "mx_gclid", Value: "Cj0KCQjwTEST_TYPEFILTER_0510" }],
    });

    const capture = captureBody();
    expect(capture).toContainEqual({ Attribute: "Source", Value: "PPC-whatsapp" });
    expect(capture).toContainEqual({ Attribute: "mx_gclid", Value: "Cj0KCQjwTEST_TYPEFILTER_0510" });
    // The click id must NOT share a payload with the dropdown field.
    expect(JSON.stringify(capture)).not.toContain("mx_Type_Filter");

    const update = calls.find(c => c.url.includes("Lead.Update"))!;
    expect(JSON.parse(update.body!)).toEqual([{ Attribute: "mx_Type_Filter", Value: "ppc-wa-ds-delhi" }]);
  });

  it("keeps its gclid even when the label is rejected", async () => {
    // The point of the separation, stated as a test: a dropdown that has not
    // been updated yet costs the label and NOTHING else.
    stub(calls, { existingLead: null, typeFilterReply: { status: 500, body: '{"Status":"Error","IsMXException":true}' } });
    await pushWaActivity({
      phone: "+919000000102", direction: "inbound", body: "hi", via: "lead",
      source: "PPC-whatsapp", typeFilter: "ppc-wa-ds-delhi",
      fields: [{ Attribute: "mx_gclid", Value: "Cj0KCQjwTEST_TYPEFILTER_0510" }],
    });
    const capture = captureBody();
    expect(capture).toContainEqual({ Attribute: "Source", Value: "PPC-whatsapp" });
    expect(capture).toContainEqual({ Attribute: "mx_gclid", Value: "Cj0KCQjwTEST_TYPEFILTER_0510" });
  });
});

describe("an EXISTING lead", () => {
  // Fill if empty, never overwrite. Approved by Dhaval on 7 Oct 2026 after the
  // 487960ac post-mortem: the landing page's own capture usually reaches
  // LeadSquared before the visitor taps through to WhatsApp, so writing the
  // label only on auto-create missed most of the leads it exists to grade.
  //
  // Source is a different rule and keeps it: never touched on an existing lead,
  // because that is the lead's own attribution and ours is only a second
  // opinion.
  const calls: Call[] = [];

  it("fills mx_Type_Filter when the lead has none", async () => {
    stub(calls, { existingLead: "OLD-LEAD" });
    await pushWaActivity({
      phone: "+919000000103", direction: "inbound", body: "hi", via: "lead",
      source: "PPC-whatsapp", typeFilter: "ppc-wa-ds-delhi",
      fields: [{ Attribute: "mx_gclid", Value: "G-123456789012345678901" }],
    });
    expect(calls.find(c => c.url.includes("Lead.Capture"))).toBeFalsy();      // not re-created
    const write = calls.find(c => String(c.body).includes("mx_Type_Filter"))!;
    expect(write.url).toContain("leadId=OLD-LEAD");
    expect(JSON.parse(write.body!)).toEqual([{ Attribute: "mx_Type_Filter", Value: "ppc-wa-ds-delhi" }]);
    expect(JSON.stringify(calls)).toContain("mx_gclid");
  });

  it("leaves a label that is already there, even a different one", async () => {
    // A counsellor or an import graded this lead. A later WhatsApp tap is not
    // grounds to relabel their work, and a report built on the old value would
    // change underneath whoever ran it.
    stub(calls, { existingLead: "OLD-LEAD", existingTypeFilter: "ppc-wa-placement" });
    await pushWaActivity({
      phone: "+919000000113", direction: "inbound", body: "hi", via: "lead",
      source: "PPC-whatsapp", typeFilter: "ppc-wa-ds-delhi",
    });
    expect(JSON.stringify(calls)).not.toContain("mx_Type_Filter");
  });

  it("never writes Source on a lead that already exists", async () => {
    stub(calls, { existingLead: "OLD-LEAD" });
    await pushWaActivity({
      phone: "+919000000123", direction: "inbound", body: "hi", via: "lead",
      source: "PPC-whatsapp", typeFilter: "ppc-wa-ds-delhi",
    });
    expect(JSON.stringify(calls)).not.toContain("\"Source\"");
  });
});

describe("the id a new lead is written against", () => {
  // The 6 Oct failure. Lead.Capture answered with an id that was not the
  // lead's: verified 7 Oct against the live CRM, both ids from that day's logs
  // resolve to zero leads, while the real leads exist with CreatedOn in the
  // same second. The id was then used for the label AND the timeline activity
  // and cached for ten minutes, so one bad value took out everything touching
  // that lead — and the error text blamed the dropdown.
  const calls: Call[] = [];

  it("uses the id a READ returns, not the one Lead.Capture claims", async () => {
    stub(calls, { existingLead: null, capturedId: "NOT-A-LEAD" });
    // After the capture the lead becomes readable: flip the stub's answer.
    let created = false;
    const inner = globalThis.fetch as unknown as (u: unknown, i?: { body?: string }) => Promise<Response>;
    vi.stubGlobal("fetch", vi.fn(async (u: unknown, i?: { body?: string }) => {
      const s = String(u);
      if (s.includes("RetrieveLeadByPhoneNumber") && created) {
        calls.push({ url: s });
        const leads = [{ ProspectID: "REAL-LEAD" }];
        return { ok: true, status: 200, json: async () => leads, text: async () => JSON.stringify(leads) } as unknown as Response;
      }
      if (s.includes("Lead.Capture")) created = true;
      return inner(u, i);
    }));

    await pushWaActivity({
      phone: "+919000000133", direction: "inbound", body: "hi", via: "lead",
      source: "PPC-whatsapp", typeFilter: "ppc-wa-ds-delhi",
    });

    const write = calls.find(c => String(c.body).includes("mx_Type_Filter"));
    expect(write?.url).toContain("leadId=REAL-LEAD");
    expect(JSON.stringify(calls)).not.toContain("NOT-A-LEAD");
  });

  it("falls back to the claimed id when the lead is not readable yet", async () => {
    // Rather than returning null, which the caller treats as a failed create
    // and would eventually re-create the lead.
    stub(calls, { existingLead: null, capturedId: "CLAIMED" });
    await pushWaActivity({ phone: "+919000000143", direction: "inbound", body: "hi", via: "lead" });
    expect(calls.find(c => c.url.includes("Lead.Capture"))).toBeTruthy();
  });
});

describe("the organic path is untouched", () => {
  const calls: Call[] = [];

  it("still creates a lead with Source WhatsApp and no label", async () => {
    stub(calls, { existingLead: null });
    await pushWaActivity({ phone: "+919000000104", direction: "inbound", body: "hi", via: "lead" });
    const capture = JSON.parse(calls.find(c => c.url.includes("Lead.Capture"))!.body!);
    expect(capture).toContainEqual({ Attribute: "Source", Value: "WhatsApp" });
    expect(JSON.stringify(calls)).not.toContain("mx_Type_Filter");
  });
});

describe("which Source a lead gets", () => {
  const at = (label: string | null, hasSession = false, channelSource = "PPC SM") =>
    waLeadAttribution({ label, hasSession, channelSource });

  it("files a paid page under ppc-whatsapp and keeps its label", () => {
    expect(at("ppc-wa-ds-delhi")).toEqual({ source: "PPC-whatsapp", typeFilter: "ppc-wa-ds-delhi" });
    expect(at("ppc-wa-placement")).toEqual({ source: "PPC-whatsapp", typeFilter: "ppc-wa-placement" });
  });

  it("leaves the non-paid Handle Hub labels exactly as they were", () => {
    // These are real labels on live links. Filing them as paid would invent
    // spend nobody committed, and GMB is the free Maps listing.
    expect(at("GMB_Whatsapp_Noida").source).toBe("GMB_Whatsapp_Noida");
    expect(at("Masterclass").source).toBe("Masterclass");
    expect(at("organic-whatsapp").source).toBe("organic-whatsapp");
    expect(at("GMB_Whatsapp_Noida").typeFilter).toBeUndefined();
  });

  it("uses the fixed Source but NO label when the page cannot be named", () => {
    // Came through the paid bridge (it has a session) but the source code
    // behind it no longer resolves. A guessed label would be an unlisted
    // dropdown value, which is the one thing never to send.
    expect(at(null, true)).toEqual({ source: "PPC-whatsapp", typeFilter: undefined });
  });

  it("falls back to the receiving number's own source for an untracked chat", () => {
    expect(at(null, false)).toEqual({ source: "PPC SM", typeFilter: undefined });
  });

  it("leaves a plain organic chat to the generic default", () => {
    expect(waLeadAttribution({ label: null })).toEqual({ source: undefined, typeFilter: undefined });
  });

  it("does not treat a label that merely mentions ppc as paid", () => {
    expect(at("ppc-sm").source).toBe("ppc-sm");          // Meta, not WhatsApp search
    expect(at("PPC-whatsapp").typeFilter).toBeUndefined(); // the Source value itself is not a label
  });
});

describe("the exact Source string", () => {
  it("is PPC-whatsapp, capital PPC", () => {
    // Not cosmetic. Both spellings exist in the CRM and reports treat them as
    // two different values, so the wrong case splits the paid figure in two
    // instead of joining it up — the opposite of what this change is for.
    // Confirmed by Sabrish, 5 Oct 2026, to match the leads already there.
    expect(PAID_WA_SOURCE).toBe("PPC-whatsapp");
    expect(waLeadAttribution({ label: "ppc-wa-ds-delhi" }).source).toBe("PPC-whatsapp");
  });

  // That the case SURVIVES the write is proved end to end by the Lead.Capture
  // assertion above: cleanSource strips zero-width paste artifacts on the way
  // through, and that test would fail if it folded case too.
});
