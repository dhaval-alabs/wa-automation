// The contacts API took whatever array you sent it.
//
// The automation pass after the upsert was one round trip PER ROW, inline in
// the request. A nightly sync posting its whole 40,000-contact list therefore
// did 40,000 sequential queries inside one HTTP request: the platform killed
// the invocation partway, the caller saw a timeout rather than an error, and
// retried the identical body — by which point the contacts were already
// written, so every retry re-walked the same list from the start.
//
// Two changes, and they fix different halves. The cap bounds the input. The
// move to after() takes the expensive half off the caller's clock entirely, so
// a slow automation pass can no longer turn a successful import into a 504.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  upserted: [] as unknown[][],
  afterFns: [] as (() => unknown)[],
  lookups: 0,
}));

vi.mock("next/server", async (orig) => {
  const real = await orig<typeof import("next/server")>();
  return {
    ...real,
    // Captured rather than run, so a test can assert what the caller waited
    // for separately from what happens afterwards.
    after: (fn: () => unknown) => { h.afterFns.push(fn); },
  };
});

vi.mock("../../lib/store", () => ({
  upsertContacts: async (rows: { phone: string }[]) => { h.upserted.push(rows); return { inserted: rows.length, skipped: 0, insertedPhones: rows.map(r => r.phone) }; },
  getContactByPhone: async (phone: string) => { h.lookups += 1; return { id: `c_${phone}`, phone, name: "", source: "api" }; },
}));
vi.mock("../../lib/autosend", () => ({ fireTrigger: async () => true }));
vi.mock("../../lib/routescope", () => ({
  keyScoped: (_scope: string, handler: (req: Request) => Promise<Response>) => handler,
}));

beforeEach(() => { h.upserted = []; h.afterFns = []; h.lookups = 0; });

const post = async (body: unknown) => {
  const { POST } = await import("../../app/api/contacts/route");
  return POST(new Request("https://x.test/api/contacts", {
    method: "POST",
    headers: { authorization: "Bearer k" },
    body: JSON.stringify(body),
  }));
};

const contacts = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ phone: `9199999${String(i).padStart(5, "0")}` }));

describe("the batch cap", () => {
  it("accepts a batch at the limit", async () => {
    const res = await post({ contacts: contacts(1000) });
    expect(res.status).toBe(200);
    expect(h.upserted[0]).toHaveLength(1000);
  });

  it("refuses one over, and says how many it got", async () => {
    const res = await post({ contacts: contacts(1001) });
    expect(res.status).toBe(413);
    const body = await res.json();
    expect(body.error).toMatch(/1001/);      // what they sent
    expect(body.error).toMatch(/1000/);      // what is allowed
  });

  it("refuses the whole batch rather than truncating it", async () => {
    // Accepting the first 1,000 of 5,000 and answering "ok" leaves the caller
    // with no way to discover which 4,000 are missing — they find out from the
    // customers who never got messaged.
    await post({ contacts: contacts(5000) });
    expect(h.upserted).toEqual([]);
  });

  it("still rejects an empty or absent list as a 400, not a 413", async () => {
    expect((await post({ contacts: [] })).status).toBe(400);
    expect((await post({})).status).toBe(400);
  });

  it("rejects a malformed body as a 400", async () => {
    const { POST } = await import("../../app/api/contacts/route");
    const res = await POST(new Request("https://x.test/api/contacts", { method: "POST", body: "{not json" }));
    expect(res.status).toBe(400);
  });
});

describe("what the caller waits for", () => {
  it("does not do a lookup per row before responding", async () => {
    // The whole defect: N round trips on the caller's clock.
    const res = await post({ contacts: contacts(500) });
    expect(res.status).toBe(200);
    expect(h.lookups).toBe(0);
    expect(h.afterFns).toHaveLength(1);
  });

  it("answers with the counts the upsert produced", async () => {
    const body = await (await post({ contacts: contacts(3) })).json();
    expect(body).toMatchObject({ success: true, inserted: 3, skipped: 0 });
  });

  it("still fires the automations, just afterwards", async () => {
    await post({ contacts: contacts(4) });
    await h.afterFns[0]();
    expect(h.lookups).toBe(4);
  });
});
