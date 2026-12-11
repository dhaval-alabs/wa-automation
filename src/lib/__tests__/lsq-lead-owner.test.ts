// LeadSquared reads and the one write the "Personal chat" button needs.
//
// The owner lookup must tell "LeadSquared says nobody owns this lead" apart from
// "LeadSquared did not answer": the first gives the lead a team member and
// makes them the owner, the second must never change an owner on a guess.
// And an owner change is only a success when LeadSquared says Success: it
// answers HTTP 200 to requests it quietly ignores.
import { describe, it, expect, vi, beforeEach } from "vitest";

const calls: { url: string; body: unknown }[] = [];
let reply: (url: string) => { ok: boolean; status: number; body: unknown } = () => ({ ok: true, status: 200, body: [] });

vi.mock("../extfetch", () => ({
  extFetch: async (url: string, init?: { body?: string }) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    const r = reply(String(url));
    return { ok: r.ok, status: r.status, text: async () => JSON.stringify(r.body), json: async () => r.body };
  },
}));

beforeEach(() => {
  calls.length = 0;
  reply = () => ({ ok: true, status: 200, body: [] });
  process.env.LSQ_ACCESS_KEY = "ak";
  process.env.LSQ_SECRET_KEY = "sk";
  process.env.LSQ_API_HOST = "https://api-test.leadsquared.com";
  process.env.LSQ_ACTIVITY_CODE = "100";
  vi.resetModules();
});

const lsq = () => import("../leadsquared");

describe("lsqUsers", () => {
  it("lists people with whether they are still active, emails lower-cased", async () => {
    reply = () => ({ ok: true, status: 200, body: [
      { ID: "u1", FirstName: "Asha", LastName: "V", EmailAddress: "Asha@X.com", StatusCode: "0" },
      { ID: "u2", FirstName: "Old", LastName: "One", EmailAddress: "old@x.com", StatusCode: "1" },
      { ID: "", FirstName: "No", LastName: "Id", EmailAddress: "noid@x.com", StatusCode: "0" },
    ] });
    const { lsqUsers } = await lsq();
    expect(await lsqUsers()).toEqual([
      { id: "u1", email: "asha@x.com", firstName: "Asha", lastName: "V", active: true },
      { id: "u2", email: "old@x.com", firstName: "Old", lastName: "One", active: false },
    ]);
    expect(calls[0].url).toContain("UserManagement.svc/Users.Get");
  });

  it("asks once, then answers from memory for a while", async () => {
    reply = () => ({ ok: true, status: 200, body: [{ ID: "u1", FirstName: "A", LastName: "B", EmailAddress: "a@x.com", StatusCode: "0" }] });
    const { lsqUsers } = await lsq();
    await lsqUsers(); await lsqUsers();
    expect(calls).toHaveLength(1);
  });

  it("null, not an empty list, when LeadSquared can't be read", async () => {
    reply = () => ({ ok: false, status: 500, body: { Status: "Error" } });
    const { lsqUsers } = await lsq();
    expect(await lsqUsers()).toBeNull();
  });

  it("null when LeadSquared isn't set up", async () => {
    delete process.env.LSQ_ACCESS_KEY;
    const { lsqUsers } = await lsq();
    expect(await lsqUsers()).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe("lookupLeadOwner", () => {
  it("the lead and its owner's email", async () => {
    reply = () => ({ ok: true, status: 200, body: [{ ProspectID: "L1", OwnerIdEmailAddress: "Ravi@X.com" }] });
    const { lookupLeadOwner } = await lsq();
    expect(await lookupLeadOwner("919811112222")).toEqual({ reached: true, leadId: "L1", ownerEmail: "ravi@x.com" });
  });

  it("a lead with no owner is an answer, not a failure", async () => {
    reply = () => ({ ok: true, status: 200, body: [{ ProspectID: "L1", OwnerIdEmailAddress: "" }] });
    const { lookupLeadOwner } = await lsq();
    expect(await lookupLeadOwner("919811112222")).toEqual({ reached: true, leadId: "L1", ownerEmail: null });
  });

  it("a number that isn't in LeadSquared is an answer too", async () => {
    const { lookupLeadOwner } = await lsq();
    expect(await lookupLeadOwner("919811112222")).toEqual({ reached: true, leadId: null, ownerEmail: null });
  });

  it("LeadSquared not answering is NOT an answer", async () => {
    reply = () => ({ ok: false, status: 503, body: {} });
    const { lookupLeadOwner } = await lsq();
    expect(await lookupLeadOwner("919811112222")).toEqual({ reached: false, leadId: null, ownerEmail: null });
  });

  it("not set up is not an answer either", async () => {
    delete process.env.LSQ_SECRET_KEY;
    const { lookupLeadOwner } = await lsq();
    expect((await lookupLeadOwner("919811112222")).reached).toBe(false);
  });
});

describe("setLeadOwner", () => {
  it("sends OwnerId with the user's id, and believes only Success", async () => {
    reply = () => ({ ok: true, status: 200, body: { Status: "Success", Message: { AffectedRows: 1 } } });
    const { setLeadOwner } = await lsq();
    expect(await setLeadOwner("L1", "u1")).toBe(true);
    expect(calls[0].url).toContain("Lead.Update");
    expect(calls[0].url).toContain("leadId=L1");
    expect(calls[0].body).toEqual([{ Attribute: "OwnerId", Value: "u1" }]);
  });

  it("HTTP 200 that isn't Success is a failure", async () => {
    reply = () => ({ ok: true, status: 200, body: { Status: "Error", ExceptionMessage: "Invalid user" } });
    const { setLeadOwner } = await lsq();
    expect(await setLeadOwner("L1", "u1")).toBe(false);
  });

  it("refuses blank ids without asking LeadSquared", async () => {
    const { setLeadOwner } = await lsq();
    expect(await setLeadOwner("", "u1")).toBe(false);
    expect(await setLeadOwner("L1", " ")).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

// 11 Dec 2026: two personal lines had dropped off WhatsApp (Meta: "does not
// exist, cannot be loaded due to missing permissions"), so their numbers could
// not be read and Settings saved nothing at all. The person's own mobile is on
// their LeadSquared profile — not in Users.Get, only in the single-user read.
describe("lsqUserMobile", () => {
  it("reads the mobile from the person's LeadSquared profile, as digits", async () => {
    reply = () => ({ ok: true, status: 200, body: { ID: "u1", PhoneMobile: "+91-98000 00005", PhoneMain: "+91-98000 00006" } });
    const { lsqUserMobile } = await lsq();
    expect(await lsqUserMobile("u1")).toBe("919800000005");
    expect(calls[0].url).toContain("UserManagement.svc/User/Retrieve/ByUserId");
    expect(calls[0].url).toContain("userId=u1");
  });

  it("falls back to the main phone when there is no mobile", async () => {
    reply = () => ({ ok: true, status: 200, body: [{ ID: "u1", PhoneMobile: "", PhoneMain: "+91 98000 00006" }] });
    const { lsqUserMobile } = await lsq();
    expect(await lsqUserMobile("u1")).toBe("919800000006");
  });

  // wa.me needs the country code; a bare 10-digit number reaches nobody.
  it("never returns a number without a country code", async () => {
    reply = () => ({ ok: true, status: 200, body: { ID: "u1", PhoneMobile: "9800000005", PhoneMain: "" } });
    const { lsqUserMobile } = await lsq();
    expect(await lsqUserMobile("u1")).toBeNull();
  });

  it("null when LeadSquared can't be read or the profile has no phone", async () => {
    reply = () => ({ ok: false, status: 500, body: { Status: "Error" } });
    const { lsqUserMobile } = await lsq();
    expect(await lsqUserMobile("u1")).toBeNull();
    reply = () => ({ ok: true, status: 200, body: { ID: "u1" } });
    expect(await lsqUserMobile("u1")).toBeNull();
  });

  it("asks nothing for an empty id", async () => {
    const { lsqUserMobile } = await lsq();
    expect(await lsqUserMobile("")).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
