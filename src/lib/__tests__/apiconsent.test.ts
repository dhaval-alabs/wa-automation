// Marketing consent that arrives with a contact over the API (apiconsent.ts):
// recorded once, with the exact wording as evidence, only on the calling
// business's own contact, and never withdrawn by a push.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";

const T = "00000000-0000-0000-0000-000000000001";
const OTHER = "22222222-2222-2222-2222-222222222222";
type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, failLedger: false }));
function query(table: string) {
  const filters: ((r: Row) => boolean)[] = [];
  let op: { kind: "select" } | { kind: "update"; patch: Row } | { kind: "insert"; row: Row } = { kind: "select" };
  const rows = () => (h.tables[table] ??= []);
  const q: Record<string, unknown> = {};
  q.select = () => q;
  q.eq = (c: string, v: unknown) => { filters.push(r => r[c] === v); return q; };
  q.in = (c: string, vs: unknown[]) => { filters.push(r => vs.includes(r[c])); return q; };
  q.is = (c: string, v: unknown) => { filters.push(r => (r[c] ?? null) === v); return q; };
  q.update = (patch: Row) => { op = { kind: "update", patch }; return q; };
  q.insert = (row: Row) => {
    if (table === "wa_consent_log" && h.failLedger) return Promise.resolve({ error: { message: "ledger down" } });
    rows().push(row); return Promise.resolve({ error: null });
  };
  const run = () => {
    const hit = rows().filter(r => filters.every(f => f(r)));
    if (op.kind === "update") { const p = op.patch; hit.forEach(r => Object.assign(r, p)); }
    return { data: hit.map(r => ({ ...r })), error: null };
  };
  q.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad);
  return q;
}
vi.mock("../supabase", () => ({ db: () => ({ from: (t: string) => query(t) }) }));

const text = "I agree to receive WhatsApp messages from the business about this event and future ones. Reply STOP anytime.";

beforeEach(() => {
  h.failLedger = false;
  h.tables = {
    contacts: [
      { id: "c1", tenant_id: T, phone: "919800000001", optin_at: null },
      { id: "c2", tenant_id: T, phone: "919800000002", optin_at: "2026-01-01T00:00:00Z" },
      { id: "x1", tenant_id: OTHER, phone: "919800000001", optin_at: null },
    ],
    wa_consent_log: [],
  };
});

describe("checking what was sent", () => {
  it("needs the exact wording; a bad date or a future date is refused", async () => {
    const { consentProblem } = await import("../apiconsent");
    const now = Date.parse("2026-11-25T10:00:00Z");
    expect(consentProblem(undefined)).toBeNull();
    expect(consentProblem({ text, grantedAt: "2026-11-25T09:59:00Z", method: "registration form tick box" }, now)).toBeNull();
    expect(consentProblem({ grantedAt: "2026-11-25T09:00:00Z" }, now)).toMatch(/consent.text is required/);
    expect(consentProblem({ text: "x".repeat(501) }, now)).toMatch(/up to 500/);
    expect(consentProblem({ text, grantedAt: "yesterday-ish" }, now)).toMatch(/not a date/);
    expect(consentProblem({ text, grantedAt: "2026-12-01T00:00:00Z" }, now)).toMatch(/future/);
    expect(consentProblem(true, now)).toMatch(/must be an object/);
  });
});

describe("recording it", () => {
  it("grants the opt-in with the wording as evidence, and writes the ledger row", async () => {
    const { grantConsentFromApi } = await import("../apiconsent");
    const n = await grantConsentFromApi(T, [{ phone: "+91 98000 00001", consent: { text, grantedAt: "2026-11-20T09:00:00Z", method: "registration form tick box" } }]);
    expect(n).toBe(1);
    expect(h.tables.contacts.find(c => c.id === "c1")).toMatchObject({ optin_at: "2026-11-20T09:00:00.000Z", optin_source: "api", optin_method: "registration form tick box", optin_evidence: text });
    expect(h.tables.wa_consent_log).toEqual([expect.objectContaining({ tenant_id: T, contact_id: "c1", event: "granted", evidence: text })]);
  });

  it("never touches another business's contact with the same number", async () => {
    const { grantConsentFromApi } = await import("../apiconsent");
    await grantConsentFromApi(T, [{ phone: "919800000001", consent: { text } }]);
    expect(h.tables.contacts.find(c => c.id === "x1")?.optin_at).toBeNull();
  });

  it("once per person: an existing opt-in is left alone, and a repeat in one request counts once", async () => {
    const { grantConsentFromApi } = await import("../apiconsent");
    const n = await grantConsentFromApi(T, [
      { phone: "919800000002", consent: { text } },
      { phone: "919800000001", consent: { text } },
      { phone: "919800000001", consent: { text } },
    ]);
    expect(n).toBe(1);
    expect(h.tables.contacts.find(c => c.id === "c2")?.optin_at).toBe("2026-01-01T00:00:00Z");
    expect(h.tables.wa_consent_log).toHaveLength(1);
    expect(await grantConsentFromApi(T, [{ phone: "919800000001", consent: { text } }])).toBe(0);   // a later push: nothing new
  });

  it("no consent in the push, or an unknown number: nothing recorded, nothing withdrawn", async () => {
    const { grantConsentFromApi } = await import("../apiconsent");
    expect(await grantConsentFromApi(T, [{ phone: "919800000002" }, { phone: "919899999999", consent: { text } }])).toBe(0);
    expect(h.tables.contacts.find(c => c.id === "c2")?.optin_at).toBe("2026-01-01T00:00:00Z");
  });

  it("if the ledger cannot be written, the opt-in is undone rather than left unevidenced", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.failLedger = true;
    const { grantConsentFromApi } = await import("../apiconsent");
    expect(await grantConsentFromApi(T, [{ phone: "919800000001", consent: { text } }])).toBe(0);
    expect(h.tables.contacts.find(c => c.id === "c1")?.optin_at).toBeNull();
  });
});

describe("the contacts API", () => {
  const route = readFileSync(`${process.cwd()}/src/app/api/contacts/route.ts`, "utf8");
  it("refuses a bad consent before writing anything, and records it for the key's business", () => {
    expect(route.indexOf("const badConsent")).toBeLessThan(route.indexOf("await upsertContacts("));
    expect(route).toContain("const tenantId = aiTenantId();");
    expect(route).toContain("grantConsentFromApi(tenantId, rows)");
    expect(route).toContain("consent: _c, ...r");   // consent is not passed into the contact row itself
  });
});
