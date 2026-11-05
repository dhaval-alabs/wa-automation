// Asking Mindbird's customers for a rating, and sending only the happy ones to
// a public review page. Emails and businesses are synthetic.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  user: { email: "asha@acme.test", role: "admin", tenantId: "t-acme" } as Record<string, unknown> | null,
  owner: false,
  inserts: [] as Record<string, unknown>[],
  updates: [] as { patch: Record<string, unknown>; filters: [string, unknown][] }[],
  latest: null as Record<string, unknown> | null,
  replies: 120,
  born: "2026-09-01T00:00:00Z",
  tableError: null as { message: string } | null,
}));

vi.mock("@/lib/auth", () => ({ currentUser: async () => h.user, isPlatformOwner: async () => h.owner }));
vi.mock("@/lib/routescope", () => ({ scoped: <T,>(fn: T) => fn }));
vi.mock("@/lib/tenant", () => ({ listTenants: async () => [{ id: "t-acme", name: "Acme Tutors" }, { id: "t-bloom", name: "Bloom Clinic" }] }));
vi.mock("../supabase", () => {
  const from = (table: string) => {
    const filters: [string, unknown][] = [];
    let patch: Record<string, unknown> | null = null;
    let head = false;
    const q: Record<string, unknown> = {
      select: (_c: string, o?: { head?: boolean }) => { head = !!o?.head; return q; },
      eq: (k: string, v: unknown) => { filters.push([k, v]); return q; },
      not: () => q, order: () => q, limit: () => q,
      range: async () => (h.tableError ? { data: null, error: h.tableError } : { data: [
        { id: "1", tenant_id: "t-acme", email: "asha@acme.test", score: 10, comment: "Saves us hours", quote: "Leads never go cold now.", quote_ok: true, review_clicked_at: "2026-11-01", created_at: "2026-11-01" },
        { id: "2", tenant_id: "t-bloom", email: "meena@bloom.test", score: 4, comment: "Setup was hard", quote: "", quote_ok: false, review_clicked_at: null, created_at: "2026-11-02" },
        { id: "3", tenant_id: "t-bloom", email: "ravi@bloom.test", score: 8, comment: "", quote: "Private", quote_ok: false, review_clicked_at: null, created_at: "2026-11-03" },
      ], error: null }),
      maybeSingle: async () => {
        if (h.tableError) return { data: null, error: h.tableError };
        if (table === "tenants") return { data: { created_at: h.born }, error: null };
        return { data: h.latest, error: null };
      },
      insert: (row: Record<string, unknown>) => { h.inserts.push(row); return { select: () => ({ single: async () => ({ data: { id: "new" }, error: null }) }) }; },
      update: (p: Record<string, unknown>) => { patch = p; return q; },
      then: (ok: (x: unknown) => unknown) => {
        if (patch) h.updates.push({ patch, filters: [...filters] });
        if (head) return Promise.resolve(ok({ count: h.replies, error: null }));
        return Promise.resolve(ok({ data: null, error: null }));
      },
    };
    return q;
  };
  return { serviceDb: () => ({ from }), db: () => ({ from }) };
});

const fb = await import("../feedback");
const route = await import("../../app/api/admin/feedback/route");
const owner = await import("../../app/api/owner/feedback/route");

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-05T00:00:00Z");
const base = { role: "admin", isOwner: false, impersonating: false, workspaceCreatedAt: "2026-10-01T00:00:00Z", replies: 100, last: null, now: NOW };
const post = (body: unknown) => route.POST(new Request("http://x/api/admin/feedback", { method: "POST", body: JSON.stringify(body) }));

beforeEach(() => {
  h.user = { email: "asha@acme.test", role: "admin", tenantId: "t-acme" };
  h.owner = false; h.inserts = []; h.updates = []; h.latest = null; h.replies = 120; h.born = "2026-09-01T00:00:00Z"; h.tableError = null;
  process.env.MINDBIRD_REVIEW_URL = "https://www.g2.com/products/mindbird/reviews";
});

describe("when to ask", () => {
  it("asks an admin of a workspace that has had real use", () => {
    expect(fb.shouldAsk(base)).toBe(true);
  });
  it("never asks members, the platform owner, or the owner while viewing a customer's workspace", () => {
    expect(fb.shouldAsk({ ...base, role: "member" })).toBe(false);
    expect(fb.shouldAsk({ ...base, isOwner: true })).toBe(false);
    expect(fb.shouldAsk({ ...base, impersonating: true })).toBe(false);
  });
  it("waits until the workspace is a week old and has sent 40 replies", () => {
    expect(fb.shouldAsk({ ...base, workspaceCreatedAt: new Date(NOW - 3 * DAY).toISOString() })).toBe(false);
    expect(fb.shouldAsk({ ...base, replies: 39 })).toBe(false);
    expect(fb.shouldAsk({ ...base, workspaceCreatedAt: null })).toBe(false);
  });
  it("leaves 90 days after an answer and 30 after 'not now'", () => {
    expect(fb.shouldAsk({ ...base, last: { at: new Date(NOW - 60 * DAY).toISOString(), answered: true } })).toBe(false);
    expect(fb.shouldAsk({ ...base, last: { at: new Date(NOW - 91 * DAY).toISOString(), answered: true } })).toBe(true);
    expect(fb.shouldAsk({ ...base, last: { at: new Date(NOW - 20 * DAY).toISOString(), answered: false } })).toBe(false);
    expect(fb.shouldAsk({ ...base, last: { at: new Date(NOW - 31 * DAY).toISOString(), answered: false } })).toBe(true);
  });
});

describe("scores", () => {
  it("buckets and NPS follow the standard definition", () => {
    expect([10, 9, 8, 7, 6, 0].map(fb.bucketOf)).toEqual(["promoter", "promoter", "passive", "passive", "detractor", "detractor"]);
    expect(fb.npsOf([10, 9, 8, 3])).toBe(25);
    expect(fb.npsOf([])).toBeNull();
  });
  it("accepts only whole numbers 0 to 10", () => {
    expect([0, 10, "7"].map(fb.parseScore)).toEqual([0, 10, 7]);
    expect([-1, 11, 7.5, "", null, "abc"].map(fb.parseScore)).toEqual([null, null, null, null, null, null]);
  });
  it("only an https review address is used", () => {
    process.env.MINDBIRD_REVIEW_URL = "javascript:alert(1)";
    expect(fb.reviewUrl()).toBeNull();
    process.env.MINDBIRD_REVIEW_URL = "";
    expect(fb.reviewUrl()).toBeNull();
  });
});

describe("answering", () => {
  it("files the answer under the session's business and person, whatever the body claims", async () => {
    const r = await post({ action: "answer", score: 9, comment: "Great", tenantId: "t-bloom", email: "meena@bloom.test" });
    expect(r.status).toBe(200);
    expect(h.inserts[0]).toMatchObject({ tenant_id: "t-acme", email: "asha@acme.test", score: 9, comment: "Great" });
  });

  it("sends a promoter to the review page, and never a detractor", async () => {
    expect(await (await post({ action: "answer", score: 10 })).json()).toMatchObject({ bucket: "promoter", reviewUrl: "https://www.g2.com/products/mindbird/reviews" });
    expect(await (await post({ action: "answer", score: 3 })).json()).toMatchObject({ bucket: "detractor", reviewUrl: null });
    expect(await (await post({ action: "answer", score: 8 })).json()).toMatchObject({ bucket: "passive", reviewUrl: null });
  });

  it("refuses a bad score, a member, and the owner viewing someone else's workspace", async () => {
    expect((await post({ action: "answer", score: 11 })).status).toBe(400);
    h.user = { email: "ravi@acme.test", role: "member", tenantId: "t-acme" };
    expect((await post({ action: "answer", score: 9 })).status).toBe(403);
    h.user = { email: "owner@mindbird.test", role: "admin", tenantId: "t-acme", impersonating: { ofTenantId: "t-acme" } };
    expect((await post({ action: "answer", score: 9 })).status).toBe(403);
    expect(h.inserts).toEqual([]);
  });

  it("a quote only attaches to the person's own latest answer", async () => {
    h.latest = { id: "mine", score: 10, created_at: "2026-11-04" };
    expect((await post({ action: "quote", quote: "Leads never go cold", quoteOk: true, id: "someone-elses" })).status).toBe(200);
    expect(h.updates[0].patch).toMatchObject({ quote: "Leads never go cold", quote_ok: true });
    expect(h.updates[0].filters).toEqual([["id", "mine"], ["tenant_id", "t-acme"], ["email", "asha@acme.test"]]);
  });

  it("'not now' is recorded so the person isn't asked again for a month", async () => {
    await post({ action: "dismiss" });
    expect(h.inserts[0]).toMatchObject({ score: null, tenant_id: "t-acme" });
  });
});

describe("whether the card shows", () => {
  it("shows for an eligible admin", async () => {
    expect(await (await route.GET()).json()).toMatchObject({ ask: true });
  });
  it("stays hidden, without an error, when the table isn't there yet", async () => {
    h.tableError = { message: "relation wa_feedback does not exist" };
    const r = await route.GET();
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ask: false });
  });
  it("is never shown to the platform owner", async () => {
    h.owner = true;
    expect(await (await route.GET()).json()).toEqual({ ask: false });
  });
});

describe("the owner's view", () => {
  it("is owner-only", async () => {
    expect((await owner.GET()).status).toBe(403);
  });
  it("adds up the score and lists only quotes the customer agreed to publish", async () => {
    h.owner = true;
    const d = await (await owner.GET()).json();
    expect(d).toMatchObject({ available: true, answered: 3, promoters: 1, passives: 1, detractors: 1, nps: 0, reviewClicks: 1 });
    expect(d.rows.map((r: { business: string }) => r.business)).toEqual(["Acme Tutors", "Bloom Clinic", "Bloom Clinic"]);
    // The page filters on quote_ok; the private quote is marked as such.
    expect(d.rows.filter((r: { quote: string; quote_ok: boolean }) => r.quote && r.quote_ok).map((r: { quote: string }) => r.quote)).toEqual(["Leads never go cold now."]);
  });
  it("says so plainly when the table isn't there", async () => {
    h.owner = true; h.tableError = { message: "missing" };
    expect(await (await owner.GET()).json()).toMatchObject({ available: false, problem: expect.stringMatching(/0118/) });
  });
});
