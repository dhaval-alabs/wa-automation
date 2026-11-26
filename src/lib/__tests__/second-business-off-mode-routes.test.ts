// The API routes that decide "which business" with aiTenantId(), run as
// business B's key with enforcement OFF (companion to
// second-business-off-mode.test.ts).
//
// keyScoped() now refuses another business's key outright while enforcement is
// off, so it is passed through here: this checks the layer BELOW that guard —
// if a key does reach the handler, its work is filed under its own business,
// not the company's. keyScoped records the key's business as the caller the
// same way callerStore.run does below (tenantcontext withTenantIfEnabled).
import { describe, it, expect, vi, beforeEach } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";

const h = vi.hoisted(() => ({
  saved: [] as string[],
  status: [] as string[],
  consent: [] as string[],
}));

vi.mock("../../lib/routescope", () => ({
  keyScoped: (_scope: string, handler: (req: Request) => Promise<Response>) => handler,
}));
vi.mock("../../lib/creatives", () => ({
  SET_KEY_RE: /^[a-z0-9_-]+$/,
  parseCreativeSet: () => ({ ok: true, value: {} }),
  saveCreativeSet: async (t: string) => { h.saved.push(t); return { ok: true }; },
  roundStatus: async (t: string) => { h.status.push(t); return null; },
  missingTemplates: () => [],
}));
vi.mock("../../lib/channels", () => ({ listWhatsappChannelsStrict: async () => [], credsFor: async () => ({}) }));
vi.mock("../../lib/whatsapp", () => ({ imageHeaderTemplates: async () => [] }));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: () => {} }));
vi.mock("../../lib/store", () => ({
  upsertContacts: async (rows: unknown[]) => ({ inserted: 0, updated: rows.length, skipped: 0, insertedPhones: [] }),
  getContactByPhone: async () => null,
  contactIdsForPhones: async () => new Map(),
}));
vi.mock("../../lib/audience", () => ({ ensureBatchIds: async () => new Map(), addBatchMembers: async () => 0 }));
vi.mock("../../lib/autosend", () => ({ fireTrigger: async () => true }));
vi.mock("../../lib/apiconsent", () => ({
  consentProblem: () => null,
  grantConsentFromApi: async (t: string, rows: unknown[]) => { h.consent.push(t); return rows.length; },
}));

// In production keyScoped lives in routescope.ts, which loads tenantcontext.ts
// and with it the resolver ai-tenant.ts asks "who is calling?". The pass-through
// mock above does not, so load it here the same way.
await import("../tenantcontext");
const { callerStore } = await import("../tenantstore");
const asB = <T,>(fn: () => Promise<T>) => callerStore.run(B, fn);

beforeEach(() => {
  delete process.env.MINDBIRD_TENANT_DB;
  h.saved = []; h.status = []; h.consent = [];
});

describe("creatives route — the key's business, never the company's", () => {
  it("PUT and GET file B's round under B", async () => {
    const { PUT, GET } = await import("../../app/api/creatives/route");
    await asB(() => PUT(new Request("https://x/api/creatives", { method: "PUT", body: "{}" })));
    await asB(() => GET(new Request("https://x/api/creatives?set=masterclass&ref=r1")));
    expect(h.saved).toEqual([B]);
    expect(h.status).toEqual([B]);
  });

  it("positive control: the company's platform key is the company's", async () => {
    const { PUT } = await import("../../app/api/creatives/route");
    await PUT(new Request("https://x/api/creatives", { method: "PUT", body: "{}" }));
    expect(h.saved).toEqual([COMPANY]);
  });
});

describe("contacts route — consent is recorded for the key's business", () => {
  const post = () => import("../../app/api/contacts/route").then(({ POST }) => POST(new Request("https://x/api/contacts", {
    method: "POST",
    body: JSON.stringify({ contacts: [{ phone: "919000000001", consent: { text: "Yes, message me", grantedAt: "2026-11-25T09:00:00Z" } }] }),
  })));

  it("B's opt-ins are B's", async () => {
    expect((await asB(post)).status).toBe(200);
    expect(h.consent).toEqual([B]);
  });

  it("positive control: the company's are the company's", async () => {
    expect((await post()).status).toBe(200);
    expect(h.consent).toEqual([COMPANY]);
  });
});
