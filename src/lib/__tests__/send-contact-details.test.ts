// A blank filled from each person's own details (11 Dec 2026), at send time.
//
// Whoever has the detail gets their own value; whoever doesn't is SKIPPED with
// the reason, never sent the message with an empty blank (Meta rejects an empty
// parameter, and a reminder with no link is worse than none). If the details
// can't be read at all, everyone who needs them is held back: fail closed.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const optoutSet = vi.fn(async () => new Set<string>());
const insertLog = vi.fn(async (_rows: unknown[]) => undefined);
const contacts = [
  { phone: "919800000001", email: "asha@example.com", attributes: { mc_join_url: "https://zoom.example/w/1?tk=a", mc_session_date: "Sun, 13 December 2026" } },
  { phone: "919800000002", email: null, attributes: { mc_session_date: "Sun, 13 December 2026" } },
];
let failContacts = false;
const contactReads = vi.fn();
const fakeDb = {
  from(table: string) {
    if (table === "contacts") {
      contactReads();
      return {
        select() {
          return {
            in: async (_c: string, vals: string[]) => failContacts ? { data: null, error: { message: "read failed" } } : { data: contacts.filter(c => vals.includes(c.phone)), error: null },
            or: async () => ({ data: [], error: null }),
          };
        },
      };
    }
    return {
      select() { return { eq() { return { maybeSingle: async () => ({ data: { category: "UTILITY" }, error: null }) }; } }; },
      upsert() { return { then: (ok: () => void) => { ok(); } }; },
    };
  },
};
vi.mock("../store", () => ({ insertLog, optoutSet }));
vi.mock("../audience", () => ({ consentMissing: async () => new Set<string>() }));
vi.mock("../supabase", () => ({ db: () => fakeDb }));
vi.mock("../tenantfilter", () => ({ ownRows: <Q,>(q: Q) => q }));
vi.mock("../links", () => ({ getTrackedUrls: async () => [], mintLinks: async () => [] }));
vi.mock("../leadsquared", () => ({ enqueueCrmSyncBatch: async () => undefined }));

const { sendCampaign, sendTemplateTest } = await import("../whatsapp");

const BODY = "Hi {{1}}, your session is on {{2}}. Join: {{3}}";
const VARS = ["{name}", "{{contact.attr.mc_session_date}}", "{{contact.attr.mc_join_url}}"];
const sent: { to: string; params: string[] }[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  sent.length = 0;
  failContacts = false;
  process.env.META_WA_ACCESS_TOKEN = "tok";
  process.env.META_WA_PHONE_NUMBER_ID = "pnid";
  process.env.META_WA_WABA_ID = "waba";
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: { body?: string }) => {
    if (String(url).includes("message_templates")) {
      return { ok: true, status: 200, json: async () => ({ data: [{ name: "session_reminder", language: "en", category: "UTILITY", components: [{ type: "BODY", text: BODY }] }] }) } as unknown as Response;
    }
    const b = JSON.parse(init?.body ?? "{}");
    const body = (b.template?.components ?? []).find((c: { type: string }) => c.type === "body");
    sent.push({ to: b.to, params: (body?.parameters ?? []).map((p: { text: string }) => p.text) });
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: "wamid.T" }] }) } as unknown as Response;
  }));
});
afterEach(() => vi.unstubAllGlobals());

const logged = () => insertLog.mock.calls.flatMap(c => c[0] as { phone: string; status: string; errorDetail?: string }[]);

describe("sendCampaign with blanks from each person's details", () => {
  it("sends each person their own link and skips, with the reason, whoever has none", async () => {
    const r = await sendCampaign({
      campaignId: "c1", templateName: "session_reminder", languageCode: "en", variables: VARS,
      recipients: [{ phone: "919800000001", fullName: "Asha Verma" }, { phone: "919800000002", fullName: "Rahul Mehta" }],
    });
    expect(sent).toEqual([{ to: "919800000001", params: ["Asha", "Sun, 13 December 2026", "https://zoom.example/w/1?tk=a"] }]);
    expect(r.sentCount).toBe(1);
    expect(r.skippedCount).toBe(1);
    expect(r.attempted).toBe(2);
    expect(r.skipReasons).toEqual(["1 missing their join url"]);
    expect(logged().find(l => l.phone === "919800000002")).toMatchObject({ status: "skipped", errorDetail: "missing their join url" });
  });

  it("holds everyone back when their details can't be read", async () => {
    failContacts = true;
    const r = await sendCampaign({
      campaignId: "c2", templateName: "session_reminder", languageCode: "en", variables: VARS,
      recipients: [{ phone: "919800000001", fullName: "Asha Verma" }],
    });
    expect(sent).toEqual([]);
    expect(r.skippedCount).toBe(1);
    expect(r.skipReasons).toEqual(["1 details check failed"]);
  });

  it("doesn't read contacts again for values filled when the send started", async () => {
    await sendCampaign({
      campaignId: "c3", templateName: "session_reminder", languageCode: "en", variables: VARS,
      recipients: [{ phone: "919800000001", fullName: "Asha Verma", variables: ["{name}", "Sun, 13 December 2026", "https://zoom.example/w/1?tk=a"] }],
    });
    expect(contactReads).not.toHaveBeenCalled();
    expect(sent).toEqual([{ to: "919800000001", params: ["Asha", "Sun, 13 December 2026", "https://zoom.example/w/1?tk=a"] }]);
  });
});

describe("sendCampaign with a blank from an uploaded file", () => {
  it("never sends the raw column placeholder: whoever has no value is skipped with the reason", async () => {
    const r = await sendCampaign({
      campaignId: "c4", templateName: "session_reminder", languageCode: "en", variables: ["{name}", "Sunday", "{{file.Join link}}"],
      recipients: [
        { phone: "919800000001", fullName: "Asha Verma", variables: ["{name}", "Sunday", "https://zoom.example/w/9"] },
        { phone: "919800000002", fullName: "Rahul Mehta" },
      ],
    });
    expect(sent).toEqual([{ to: "919800000001", params: ["Asha", "Sunday", "https://zoom.example/w/9"] }]);
    expect(r.skipReasons).toEqual(["1 missing a value from the uploaded file"]);
    expect(logged().find(l => l.phone === "919800000002")).toMatchObject({ status: "skipped", errorDetail: "missing a value from the uploaded file" });
  });
});

describe("test send", () => {
  it("fills the test number's own details when it is a contact", async () => {
    await sendTemplateTest({ phone: "919800000001", name: "Asha Verma", templateName: "session_reminder", languageCode: "en", variables: VARS });
    expect(sent[0].params).toEqual(["Asha", "Sun, 13 December 2026", "https://zoom.example/w/1?tk=a"]);
  });
  it("shows what would go there when the test number doesn't have the detail", async () => {
    await sendTemplateTest({ phone: "919800000002", name: "Rahul", templateName: "session_reminder", languageCode: "en", variables: VARS });
    expect(sent[0].params).toEqual(["Rahul", "Sun, 13 December 2026", "(their join url)"]);
  });
  it("refuses a column placeholder instead of sending it as text", async () => {
    const r = await sendTemplateTest({ phone: "919800000001", name: "Asha", templateName: "session_reminder", languageCode: "en", variables: ["{name}", "Sunday", "{{file.Join link}}"] });
    expect(sent).toEqual([]);
    expect(r.error).toMatch(/column of your file/);
  });
});
