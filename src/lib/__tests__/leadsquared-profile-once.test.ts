// Getting a paid lead's own details onto their CRM record.
//
// The bug this covers, measured 5 October: a PPC lead's LeadSquared record is
// created by the ad click three to five seconds BEFORE their first WhatsApp
// message reaches us, carrying a phone and nothing else. Our name only ever
// went out on the branch that CREATES a lead — which never runs, because the
// lead is already there — and the backfill was wired to fire only when a form
// had just supplied an email or a city.
//
// So finishing the form was the only route by which a lead got a name. Of 35
// sampled leads who did not finish it, 21 sat in the CRM as "[No Name]" while
// we held their WhatsApp profile name the whole time.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  contact: null as { phone: string; name?: string | null; email?: string | null; attributes: Record<string, string> } | null,
  written: [] as { phone: string; attrs: Record<string, string> }[],
}));

vi.mock("../store", () => ({
  getSetting: async (_k: string, fallback: unknown) => fallback,
  getContactByPhoneLoose: async () => h.contact,
  setContactAttributes: async (phone: string, attrs: Record<string, string>) => { h.written.push({ phone, attrs }); },
}));

import { syncLeadProfile, syncLeadProfileOnce, PROFILE_SYNC_ATTR } from "../leadsquared";

const calls: { url: string; body?: string }[] = [];
const updates = () => calls.filter(c => c.url.includes("Lead.Update"));
const sentFields = () => updates().flatMap(u => JSON.parse(u.body!) as { Attribute: string; Value: string }[]);

beforeEach(() => {
  process.env.LSQ_ACCESS_KEY = "ak";
  process.env.LSQ_SECRET_KEY = "sk";
  process.env.LSQ_API_HOST = "https://api-test.leadsquared.com";
  process.env.LSQ_ACTIVITY_CODE = "100";
  calls.length = 0;
  h.written = [];
  // A lead that exists with NO name — exactly what the ad click leaves behind.
  h.contact = { phone: "919308521994", name: "theeayushkumar", attributes: {} };
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, opts?: { body?: string }) => {
    calls.push({ url: String(url), body: opts?.body });
    if (String(url).includes("RetrieveLeadByPhoneNumber")) {
      return { ok: true, json: async () => [{ ProspectID: "LEAD123", FirstName: "", LastName: "" }] } as unknown as Response;
    }
    return { ok: true, json: async () => ({ Status: "Success" }), text: async () => "" } as unknown as Response;
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("a lead who never filled the form still gets a name", () => {
  it("pushes the WhatsApp profile name to the existing CRM record", async () => {
    await syncLeadProfileOnce("919308521994", { name: "theeayushkumar" });
    expect(sentFields()).toContainEqual({ Attribute: "FirstName", Value: "theeayushkumar" });
  });

  it("updates the lead that is already there rather than making a second one", async () => {
    await syncLeadProfileOnce("919308521994", { name: "theeayushkumar" });
    expect(updates()[0].url).toContain("leadId=LEAD123");
    expect(calls.some(c => c.url.includes("Lead.Capture"))).toBe(false);
  });

  it("splits a full name across FirstName and LastName", async () => {
    h.contact = { phone: "919654767873", name: "Sunny Choudhary", attributes: {} };
    await syncLeadProfileOnce("919654767873", { name: "Sunny Choudhary" });
    expect(sentFields()).toContainEqual({ Attribute: "FirstName", Value: "Sunny" });
    expect(sentFields()).toContainEqual({ Attribute: "LastName", Value: "Choudhary" });
  });
});

describe("which name wins", () => {
  it("a name TYPED into the form beats the WhatsApp account name", async () => {
    // WhatsApp profile names are whatever the person set: "amino house",
    // "All time free". A form answer is what they told US.
    h.contact = { phone: "918864857693", name: "amino house", attributes: { full_name: "Rahul Mehta" } };
    await syncLeadProfileOnce("918864857693", { name: "amino house" });
    expect(sentFields()).toContainEqual({ Attribute: "FirstName", Value: "Rahul" });
    expect(JSON.stringify(sentFields())).not.toContain("amino");
  });

  it("falls back to the stored contact name when the webhook carries none", async () => {
    await syncLeadProfileOnce("919308521994", {});
    expect(sentFields()).toContainEqual({ Attribute: "FirstName", Value: "theeayushkumar" });
  });
});

describe("the rest of the details", () => {
  it("sends email and city once the form supplies them", async () => {
    h.contact = { phone: "919308521994", name: "Ayush", email: "ayush@gmail.com", attributes: { city: "Gurgaon" } };
    await syncLeadProfileOnce("919308521994", { name: "Ayush" });
    expect(sentFields()).toContainEqual({ Attribute: "EmailAddress", Value: "ayush@gmail.com" });
    expect(sentFields()).toContainEqual({ Attribute: "mx_City", Value: "Gurgaon" });
  });

  it("takes the email from a form answer when the contact column is empty", async () => {
    h.contact = { phone: "919308521994", name: "Ayush", attributes: { email: "form@gmail.com" } };
    await syncLeadProfileOnce("919308521994", { name: "Ayush" });
    expect(sentFields()).toContainEqual({ Attribute: "EmailAddress", Value: "form@gmail.com" });
  });
});

describe("it must not hammer the CRM on every message", () => {
  it("writes nothing the second time when nothing has changed", async () => {
    await syncLeadProfileOnce("919308521994", { name: "theeayushkumar" });
    const sig = h.written[0].attrs[PROFILE_SYNC_ATTR];
    expect(sig).toBeTruthy();

    h.contact = { ...h.contact!, attributes: { [PROFILE_SYNC_ATTR]: sig } };
    calls.length = 0;
    await syncLeadProfileOnce("919308521994", { name: "theeayushkumar" });
    expect(calls).toHaveLength(0);          // not even the lead read
  });

  it("syncs AGAIN when the form later adds an email and a city", async () => {
    // The whole reason this is a signature and not a once-only flag.
    await syncLeadProfileOnce("919308521994", { name: "theeayushkumar" });
    const sig = h.written[0].attrs[PROFILE_SYNC_ATTR];

    h.contact = { phone: "919308521994", name: "theeayushkumar", email: "a@b.com",
                  attributes: { [PROFILE_SYNC_ATTR]: sig, city: "Delhi" } };
    calls.length = 0;
    await syncLeadProfileOnce("919308521994", { name: "theeayushkumar" });
    expect(sentFields()).toContainEqual({ Attribute: "EmailAddress", Value: "a@b.com" });
    expect(sentFields()).toContainEqual({ Attribute: "mx_City", Value: "Delhi" });
  });

  it("records what it pushed against the number the contact is STORED under", async () => {
    await syncLeadProfileOnce("9308521994", { name: "theeayushkumar" });   // bare 10-digit
    expect(h.written[0].phone).toBe("919308521994");
  });
});

describe("when there is nothing to say", () => {
  it("makes no CRM call at all", async () => {
    h.contact = { phone: "919308521994", name: "", attributes: {} };
    await syncLeadProfileOnce("919308521994", {});
    expect(calls).toHaveLength(0);
    expect(h.written).toHaveLength(0);
  });

  it("never overwrites a name a counsellor already curated", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, opts?: { body?: string }) => {
      calls.push({ url: String(url), body: opts?.body });
      if (String(url).includes("RetrieveLeadByPhoneNumber")) {
        return { ok: true, json: async () => [{ ProspectID: "LEAD123", FirstName: "Ayush", LastName: "Kumar" }] } as unknown as Response;
      }
      return { ok: true, json: async () => ({ Status: "Success" }), text: async () => "" } as unknown as Response;
    }));
    await syncLeadProfileOnce("919308521994", { name: "theeayushkumar" });
    expect(JSON.stringify(sentFields())).not.toContain("FirstName");
  });
});

// This account's real lead fields (LeadSquared metadata, read 8 Dec 2026):
//   Phone  → shown as "Phone Number"     — the lead's MAIN number, unique
//   Mobile → shown as "Alternate Number" — the secondary number, unique
// The old code had these the wrong way round and wrote a typed number into
// Phone. That replaced the main number on 89 leads, removed the WhatsApp
// number entirely from 12, and left 77 people with two or more leads.
function leadOnFile(lead: Record<string, unknown> | null) {
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, opts?: { body?: string }) => {
    calls.push({ url: String(url), body: opts?.body });
    if (String(url).includes("RetrieveLeadByPhoneNumber")) {
      return { ok: true, json: async () => (lead ? [lead] : []) } as unknown as Response;
    }
    return { ok: true, json: async () => ({ Status: "Success" }), text: async () => "" } as unknown as Response;
  }));
}
const WA_LEAD = { ProspectID: "LEAD123", FirstName: "Ayush", LastName: "", Phone: "9308521994", Mobile: "" };

describe("a number the lead typed into the form", () => {
  it("goes to Alternate Number (Mobile) when it differs from the number they message from", async () => {
    leadOnFile(WA_LEAD);
    h.contact = { phone: "919308521994", name: "Ayush", attributes: { mobile_number: "9876543210" } };
    await syncLeadProfileOnce("919308521994", { name: "Ayush" });
    expect(sentFields()).toContainEqual({ Attribute: "Mobile", Value: "9876543210" });
  });

  it("never touches Phone Number, the lead's main number", async () => {
    leadOnFile(WA_LEAD);
    h.contact = { phone: "919308521994", name: "Ayush", attributes: { mobile_number: "9876543210" } };
    await syncLeadProfileOnce("919308521994", { name: "Ayush" });
    expect(JSON.stringify(sentFields())).not.toContain('"Phone"');
  });

  it("recognises the main number in LeadSquared's stored +91- form", async () => {
    leadOnFile({ ...WA_LEAD, Phone: "+91-9308521994" });
    h.contact = { phone: "919308521994", name: "Ayush", attributes: { mobile_number: "9876543210" } };
    await syncLeadProfileOnce("919308521994", { name: "Ayush" });
    expect(sentFields()).toContainEqual({ Attribute: "Mobile", Value: "9876543210" });
  });

  it("replaces an Alternate Number that only repeats the WhatsApp number", async () => {
    // Leads we create carry the WhatsApp number in both fields.
    leadOnFile({ ...WA_LEAD, Mobile: "9308521994" });
    h.contact = { phone: "919308521994", name: "Ayush", attributes: { mobile_number: "9876543210" } };
    await syncLeadProfileOnce("919308521994", { name: "Ayush" });
    expect(sentFields()).toContainEqual({ Attribute: "Mobile", Value: "9876543210" });
  });

  it("leaves Alternate Number alone when the WhatsApp number lives only there", async () => {
    // Overwriting it would erase the only copy of the number they message
    // from, and the next lookup would miss and create a duplicate.
    leadOnFile({ ...WA_LEAD, Phone: "9999911111", Mobile: "9308521994" });
    h.contact = { phone: "919308521994", name: "Ayush", attributes: { mobile_number: "9876543210" } };
    await syncLeadProfileOnce("919308521994", { name: "Ayush" });
    expect(JSON.stringify(sentFields())).not.toContain('"Mobile"');
    expect(JSON.stringify(sentFields())).not.toContain('"Phone"');
  });

  it("does not overwrite an alternate number someone already entered", async () => {
    leadOnFile({ ...WA_LEAD, Mobile: "9811122233" });
    h.contact = { phone: "919308521994", name: "Ayush", attributes: { mobile_number: "9876543210" } };
    await syncLeadProfileOnce("919308521994", { name: "Ayush" });
    expect(JSON.stringify(sentFields())).not.toContain('"Mobile"');
  });

  it("is NOT sent when it is just their WhatsApp number again", async () => {
    leadOnFile(WA_LEAD);
    h.contact = { phone: "919308521994", name: "Ayush", attributes: { mobile_number: "9308521994" } };
    await syncLeadProfileOnce("919308521994", { name: "Ayush" });
    expect(JSON.stringify(sentFields())).not.toMatch(/"(Phone|Mobile)"/);
  });

  it("ignores a half-typed number rather than writing rubbish", async () => {
    leadOnFile(WA_LEAD);
    h.contact = { phone: "919308521994", name: "Ayush", attributes: { mobile_number: "98765" } };
    await syncLeadProfileOnce("919308521994", { name: "Ayush" });
    expect(JSON.stringify(sentFields())).not.toMatch(/"(Phone|Mobile)"/);
  });

  it("a junk number on its own does not even provoke a CRM round-trip", async () => {
    // The length check here is not redundant with syncLeadProfile's own: without
    // it, five stray digits count as "something to say", so we read the lead and
    // write a signature for a push that was never going to send a field.
    h.contact = { phone: "919308521994", name: "", attributes: { mobile_number: "98765" } };
    await syncLeadProfileOnce("919308521994", {});
    expect(calls).toHaveLength(0);
    expect(h.written).toHaveLength(0);
  });

  it("is enough on its own — a number with no name still syncs", async () => {
    leadOnFile(WA_LEAD);
    h.contact = { phone: "919308521994", name: "", attributes: { mobile_number: "9876543210" } };
    await syncLeadProfileOnce("919308521994", {});
    expect(sentFields()).toContainEqual({ Attribute: "Mobile", Value: "9876543210" });
  });

  it("re-syncs when the lead later supplies one", async () => {
    leadOnFile(WA_LEAD);
    await syncLeadProfileOnce("919308521994", { name: "theeayushkumar" });
    const sig = h.written[0].attrs[PROFILE_SYNC_ATTR];
    h.contact = { phone: "919308521994", name: "theeayushkumar",
                  attributes: { [PROFILE_SYNC_ATTR]: sig, mobile_number: "9876543210" } };
    calls.length = 0;
    await syncLeadProfileOnce("919308521994", { name: "theeayushkumar" });
    expect(sentFields()).toContainEqual({ Attribute: "Mobile", Value: "9876543210" });
  });

  it("a number typed in a plain chat message lands the same way", async () => {
    // The WhatsApp webhook calls syncLeadProfile directly with phoneAlt.
    leadOnFile(WA_LEAD);
    await syncLeadProfile({ phone: "919308521994", phoneAlt: "9876543210" });
    expect(sentFields()).toContainEqual({ Attribute: "Mobile", Value: "9876543210" });
    expect(JSON.stringify(sentFields())).not.toContain('"Phone"');
  });
});

describe("a lead who is not in LeadSquared yet", () => {
  // A fresh number per test: the module remembers leads it created for ten
  // minutes, so a shared number would let one test answer for the next.
  function noLeadUntilCreated(wa10: string) {
    let created = false;
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, opts?: { body?: string }) => {
      calls.push({ url: String(url), body: opts?.body });
      const u = String(url);
      if (u.includes("Lead.Capture")) { created = true; return { ok: true, json: async () => ({ Status: "Success", Message: { Id: "X" } }), text: async () => "" } as unknown as Response; }
      if (u.includes("RetrieveLeadByPhoneNumber")) {
        return { ok: true, json: async () => (created ? [{ ProspectID: "NEW1", Phone: wa10, Mobile: wa10 }] : []) } as unknown as Response;
      }
      return { ok: true, json: async () => ({ Status: "Success" }), text: async () => "" } as unknown as Response;
    }));
  }

  it("is created under the WhatsApp number, never the typed one", async () => {
    noLeadUntilCreated("9111222333");
    await syncLeadProfile({ phone: "919111222333", phoneAlt: "9876543210" });
    const capture = calls.find(c => c.url.includes("Lead.Capture"));
    expect(capture).toBeTruthy();
    const attrs = JSON.parse(capture!.body!) as { Attribute: string; Value: string }[];
    expect(capture!.body).not.toContain("9876543210");
    expect(attrs.filter(a => a.Attribute === "Phone")).toEqual([{ Attribute: "Phone", Value: "9111222333" }]);
  });

  it("then gets the typed number as its Alternate Number", async () => {
    noLeadUntilCreated("9111222444");
    await syncLeadProfile({ phone: "919111222444", phoneAlt: "9876543210" });
    const alt = updates().find(u => u.body?.includes("9876543210"));
    expect(alt?.url).toContain("leadId=NEW1");
    expect(JSON.parse(alt!.body!)).toEqual([{ Attribute: "Mobile", Value: "9876543210" }]);
  });
});
