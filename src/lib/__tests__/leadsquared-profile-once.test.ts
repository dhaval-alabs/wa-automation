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

import { syncLeadProfileOnce, PROFILE_SYNC_ATTR } from "../leadsquared";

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

describe("a number the lead typed into the form", () => {
  it("goes to the CRM when it differs from the number they message from", async () => {
    h.contact = { phone: "919308521994", name: "Ayush", attributes: { mobile_number: "9876543210" } };
    await syncLeadProfileOnce("919308521994", { name: "Ayush" });
    expect(sentFields()).toContainEqual({ Attribute: "Phone", Value: "9876543210" });
  });

  it("is NOT sent when it is just their WhatsApp number again", async () => {
    // Writing the same number into Phone adds nothing and invites a duplicate.
    h.contact = { phone: "919308521994", name: "Ayush", attributes: { mobile_number: "9308521994" } };
    await syncLeadProfileOnce("919308521994", { name: "Ayush" });
    expect(JSON.stringify(sentFields())).not.toContain('"Phone"');
  });

  it("never displaces Mobile, which is the identity everything dedupes on", async () => {
    h.contact = { phone: "919308521994", name: "Ayush", attributes: { mobile_number: "9876543210" } };
    await syncLeadProfileOnce("919308521994", { name: "Ayush" });
    expect(JSON.stringify(sentFields())).not.toContain('"Mobile"');
  });

  it("ignores a half-typed number rather than writing rubbish", async () => {
    h.contact = { phone: "919308521994", name: "Ayush", attributes: { mobile_number: "98765" } };
    await syncLeadProfileOnce("919308521994", { name: "Ayush" });
    expect(JSON.stringify(sentFields())).not.toContain('"Phone"');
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
    h.contact = { phone: "919308521994", name: "", attributes: { mobile_number: "9876543210" } };
    await syncLeadProfileOnce("919308521994", {});
    expect(sentFields()).toContainEqual({ Attribute: "Phone", Value: "9876543210" });
  });

  it("re-syncs when the lead later supplies one", async () => {
    await syncLeadProfileOnce("919308521994", { name: "theeayushkumar" });
    const sig = h.written[0].attrs[PROFILE_SYNC_ATTR];
    h.contact = { phone: "919308521994", name: "theeayushkumar",
                  attributes: { [PROFILE_SYNC_ATTR]: sig, mobile_number: "9876543210" } };
    calls.length = 0;
    await syncLeadProfileOnce("919308521994", { name: "theeayushkumar" });
    expect(sentFields()).toContainEqual({ Attribute: "Phone", Value: "9876543210" });
  });
});
