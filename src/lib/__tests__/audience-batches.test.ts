import { describe, it, expect, vi, beforeEach } from "vitest";

// Batches (named broadcast audiences) and the consent ledger — migration 0071.
//
// The behaviours worth pinning down are the ones where a mistake either sends to
// the wrong people or asserts consent that nothing backs up.
type Row = Record<string, unknown>;

const tables: Record<string, Row[]> = {};
const table = (n: string) => (tables[n] ??= []);
let seq = 0;
/** Records every write so a test can assert what the ledger actually got. */
const writes: { table: string; op: string; payload: unknown }[] = [];
/** Set to a table name to make its inserts fail. */
let failInsertOn: string | null = null;

function makeQuery(name: string, rows: Row[]) {
  const filters: ((r: Row) => boolean)[] = [];
  let cols: string[] = [];
  let rangeFrom = -1, rangeTo = -1;
  const q = {
    select(c?: string, opts?: { count?: string; head?: boolean }) {
      cols = (c ?? "").split(",").map(s => s.trim()).filter(Boolean);
      if (opts?.head) {
        return { ...q, then: (res: (v: unknown) => void) => res({ count: rows.filter(r => filters.every(f => f(r))).length, error: null }) };
      }
      return q;
    },
    eq(k: string, v: unknown) { filters.push(r => r[k] === v); return q; },
    is(k: string, v: null) { filters.push(r => (r[k] ?? null) === v); return q; },
    not(k: string, _op: string, _v: null) { filters.push(r => (r[k] ?? null) !== null); return q; },
    in(k: string, vs: unknown[]) { filters.push(r => vs.includes(r[k])); return q; },
    contains(k: string, v: unknown) {
      filters.push(r => {
        const cur = r[k];
        if (Array.isArray(v)) return Array.isArray(cur) && v.every(x => (cur as unknown[]).includes(x));
        const obj = (cur ?? {}) as Record<string, unknown>;
        return Object.entries(v as Record<string, unknown>).every(([kk, vv]) => obj[kk] === vv);
      });
      return q;
    },
    order() { return q; },
    limit() { return q; },
    range(from: number, to: number) { rangeFrom = from; rangeTo = to; return q; },
    like(k: string, pattern: string) {
      const needle = pattern.replace(/%/g, "");
      filters.push(r => String(r[k] ?? "").endsWith(needle));
      return q;
    },
    // PostgREST or() with like patterns: "phone.like.*123,phone.like.*456"
    or(expr: string) {
      const needles = expr.split(",").map(e => e.split(".like.*")[1]).filter(Boolean);
      filters.push(r => needles.some(n => String(r.phone ?? "").endsWith(n)));
      return q;
    },
    async maybeSingle() {
      const hit = rows.filter(r => filters.every(f => f(r)))[0];
      return { data: hit ? { ...hit } : null, error: null };
    },
    async single() {
      const hit = rows.filter(r => filters.every(f => f(r)))[0];
      return hit ? { data: { ...hit }, error: null } : { data: null, error: { message: "no rows" } };
    },
    then(res: (v: { data: Row[]; error: null; count: number }) => void) {
      const list = rows.filter(r => filters.every(f => f(r)));
      // Emulate PostgREST's embedded-resource join used by resolveBatch.
      const shaped = list.map(r => {
        if (name === "wa_batch_members" && cols.some(c => c.startsWith("wa_batches"))) {
          const b = table("wa_batches").find(x => x.id === r.batch_id);
          return { wa_batches: b ? { id: b.id, name: b.name, kind: b.kind, archived_at: b.archived_at ?? null } : null };
        }
        if (name === "wa_batch_members" && cols.some(c => c.startsWith("contacts"))) {
          const c = table("contacts").find(x => x.id === r.contact_id);
          return {
            contact_id: r.contact_id, added_at: r.added_at ?? null,
            contacts: c ? { id: c.id, phone: c.phone, name: c.name, status: c.status, optin_at: c.optin_at ?? null } : null,
          };
        }
        return { ...r };
      });
      // count is the FULL matching size; data is only the requested page.
      const paged = rangeFrom >= 0 ? shaped.slice(rangeFrom, rangeTo + 1) : shaped;
      res({ data: paged as Row[], error: null, count: shaped.length });
    },
  };
  return q;
}

const fakeDb = {
  from(name: string) {
    const rows = table(name);
    return {
      ...makeQuery(name, rows),
      insert(payload: Row | Row[]) {
        writes.push({ table: name, op: "insert", payload });
        if (failInsertOn === name) return Promise.resolve({ data: null, error: { message: "insert blocked" } });
        const list = Array.isArray(payload) ? payload : [payload];
        const made = list.map(o => ({ id: `${name}_${seq++}`, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", ...o }));
        rows.push(...made);
        return { select: () => ({ single: async () => ({ data: made[0], error: null }), then: (r: (v: unknown) => void) => r({ data: made, error: null }) }), then: (r: (v: unknown) => void) => r({ data: made, error: null }) };
      },
      upsert(payload: Row | Row[], opts?: { ignoreDuplicates?: boolean }) {
        writes.push({ table: name, op: "upsert", payload });
        const list = Array.isArray(payload) ? payload : [payload];
        const fresh: Row[] = [];
        for (const o of list) {
          const dup = name === "wa_batch_members" && rows.some(r => r.batch_id === o.batch_id && r.contact_id === o.contact_id);
          if (dup && opts?.ignoreDuplicates) continue;
          const made = { id: `${name}_${seq++}`, ...o };
          rows.push(made); fresh.push(made);
        }
        return { select: () => ({ then: (r: (v: unknown) => void) => r({ data: fresh, error: null }) }) };
      },
      update(patch: Row) {
        const filters: ((r: Row) => boolean)[] = [];
        const b = {
          eq(k: string, v: unknown) { filters.push(r => r[k] === v); return b; },
          in(k: string, vs: unknown[]) { filters.push(r => vs.includes(r[k])); return b; },
          select() {
            const hit = rows.filter(r => filters.every(f => f(r)));
            for (const r of hit) Object.assign(r, patch);
            writes.push({ table: name, op: "update", payload: patch });
            return { then: (res: (v: unknown) => void) => res({ data: hit.map(r => ({ ...r })), error: null }) };
          },
          then(res: (v: unknown) => void) {
            const hit = rows.filter(r => filters.every(f => f(r)));
            for (const r of hit) Object.assign(r, patch);
            writes.push({ table: name, op: "update", payload: patch });
            res({ data: hit, error: null });
          },
        };
        return b;
      },
      delete() {
        const filters: ((r: Row) => boolean)[] = [];
        const b = {
          eq(k: string, v: unknown) { filters.push(r => r[k] === v); return b; },
          in(k: string, vs: unknown[]) { filters.push(r => vs.includes(r[k])); return b; },
          then(res: (v: unknown) => void) {
            for (const r of rows.filter(x => filters.every(f => f(x)))) {
              const i = rows.indexOf(r); if (i >= 0) rows.splice(i, 1);
            }
            res({ error: null });
          },
        };
        return b;
      },
    };
  },
};

vi.mock("../supabase", () => ({ db: () => fakeDb }));

const {
  createBatch, addBatchMembers, addBatchMembersFromFilter, resolveBatch,
  batchSize, consentMissing, grantConsentBulk, grantConsent, withdrawConsent, batchMembers,
  contactIdForPhone, batchesForContact, archiveBatch, deleteBatch, transferBatchMembers,
} = await import("../audience");

function contact(id: string, phone: string, extra: Row = {}) {
  table("contacts").push({ id, phone, name: `C-${id}`, status: "active", tags: [], attributes: {}, source: "inbound", ...extra });
}

describe("batches", () => {
  beforeEach(() => {
    for (const k of Object.keys(tables)) tables[k].length = 0;
    writes.length = 0; failInsertOn = null; seq = 0;
  });

  it("resolves a static batch from its explicit membership", async () => {
    contact("c1", "919000000001"); contact("c2", "919000000002");
    const b = await createBatch({ name: "Weekend batch" });
    await addBatchMembers(b.id, ["c1", "c2"]);

    const r = await resolveBatch(b.id);
    expect(r.map(x => x.phone).sort()).toEqual(["919000000001", "919000000002"]);
    expect(await batchSize(b.id)).toBe(2);
  });

  it("drops a member whose contact is no longer active", async () => {
    // Membership outlives a contact being deactivated, so resolution — not the
    // member list — is what must not send to them.
    contact("c1", "919000000001");
    contact("c2", "919000000002", { status: "blocked" });
    const b = await createBatch({ name: "Static" });
    await addBatchMembers(b.id, ["c1", "c2"]);

    const r = await resolveBatch(b.id);
    expect(r.map(x => x.phone)).toEqual(["919000000001"]);
  });

  it("adding the same contact twice is a no-op, not an error", async () => {
    contact("c1", "919000000001");
    const b = await createBatch({ name: "Dedup" });
    expect(await addBatchMembers(b.id, ["c1"])).toBe(1);
    expect(await addBatchMembers(b.id, ["c1"])).toBe(0);
    expect(await batchSize(b.id)).toBe(1);
  });

  it("resolves a dynamic batch by re-running its filter", async () => {
    contact("c1", "919000000001", { tags: ["webinar"] });
    contact("c2", "919000000002", { tags: ["other"] });
    const b = await createBatch({ name: "Webinar", kind: "dynamic", filter: { tag: "webinar" } });

    expect((await resolveBatch(b.id)).map(x => x.phone)).toEqual(["919000000001"]);

    // A contact tagged AFTER the batch was made is included — that is the point
    // of a dynamic batch, and the reason its past membership isn't recoverable.
    contact("c3", "919000000003", { tags: ["webinar"] });
    expect((await resolveBatch(b.id)).length).toBe(2);
  });

  it("materialises a filter into static membership", async () => {
    contact("c1", "919000000001", { source: "web_chat" });
    contact("c2", "919000000002", { source: "inbound" });
    const b = await createBatch({ name: "From filter" });
    expect(await addBatchMembersFromFilter(b.id, { source: "web_chat" })).toBe(1);
    expect((await resolveBatch(b.id)).map(x => x.phone)).toEqual(["919000000001"]);
  });

  it("lists members with contact ids, so the detail view can remove them", async () => {
    contact("c1", "919000000001", { optin_at: "2026-01-01T00:00:00Z" });
    contact("c2", "919000000002");
    const b = await createBatch({ name: "Detail" });
    await addBatchMembers(b.id, ["c1", "c2"]);

    const { members, total } = await batchMembers(b.id);
    expect(total).toBe(2);
    // resolveBatch returns only what a SEND needs (phone + name) — a UI built
    // on that could show members but never remove one.
    expect(members.map(m => m.id).sort()).toEqual(["c1", "c2"]);
    expect(members.find(m => m.id === "c1")?.optinAt).toBeTruthy();
    expect(members.find(m => m.id === "c2")?.optinAt).toBeNull();
  });

  it("pages members, reporting the full total alongside the page", async () => {
    for (let i = 1; i <= 5; i++) contact(`c${i}`, `91900000000${i}`);
    const b = await createBatch({ name: "Paged" });
    await addBatchMembers(b.id, ["c1", "c2", "c3", "c4", "c5"]);

    const first = await batchMembers(b.id, 0, 2);
    expect(first.members.length).toBe(2);
    expect(first.total).toBe(5);            // the WHOLE batch, not the page
    expect((await batchMembers(b.id, 4, 2)).members.length).toBe(1);
  });

  it("lists a dynamic batch's members from its filter", async () => {
    contact("c1", "919000000001", { tags: ["webinar"] });
    contact("c2", "919000000002", { tags: ["other"] });
    const b = await createBatch({ name: "Dyn", kind: "dynamic", filter: { tag: "webinar" } });
    const { members, total } = await batchMembers(b.id);
    expect(total).toBe(1);
    expect(members[0].id).toBe("c1");
    expect(members[0].addedAt).toBeNull();  // membership is implied, not recorded
  });

  it("returns nothing for a batch that doesn't exist", async () => {
    expect(await batchMembers("nope")).toEqual({ members: [], total: 0 });
  });

  it("resolves a lead's contact even when the country code is missing", async () => {
    // Live Chat keys on a conversation; batches key on contacts.id. The join is
    // the phone, and a lead who typed 10 digits must reach the stored
    // country-coded row rather than looking like someone else.
    contact("c1", "918368872108");
    expect(await contactIdForPhone("8368872108")).toBe("c1");
    expect(await contactIdForPhone("+91 83688 72108")).toBe("c1");
    expect(await contactIdForPhone("918368872108")).toBe("c1");
  });

  it("prefers the country-coded row when both forms exist", async () => {
    contact("short", "8368872108");
    contact("full", "918368872108");
    expect(await contactIdForPhone("8368872108")).toBe("full");
  });

  it("returns null for an unknown or too-short number", async () => {
    contact("c1", "918368872108");
    expect(await contactIdForPhone("919999999999")).toBeNull();
    expect(await contactIdForPhone("12345")).toBeNull();
    expect(await contactIdForPhone("")).toBeNull();
  });

  it("lists the static batches a lead belongs to", async () => {
    contact("c1", "918368872108");
    const a = await createBatch({ name: "Aug weekend" });
    const b = await createBatch({ name: "Dynamic one", kind: "dynamic", filter: { tag: "x" } });
    await addBatchMembers(a.id, ["c1"]);
    await addBatchMembers(b.id, ["c1"]);   // wouldn't happen via the API, but must not leak here

    const got = await batchesForContact("c1");
    // Dynamic batches are excluded: membership there is a filter result, so
    // "remove this person" is not something the UI can honestly offer.
    expect(got.map(x => x.name)).toEqual(["Aug weekend"]);
  });

  it("hides an archived batch from a lead's list", async () => {
    contact("c1", "918368872108");
    const a = await createBatch({ name: "Old batch" });
    await addBatchMembers(a.id, ["c1"]);
    expect((await batchesForContact("c1")).length).toBe(1);
    await archiveBatch(a.id);
    expect(await batchesForContact("c1")).toEqual([]);
  });

  it("rejects a batch with no name", async () => {
    await expect(createBatch({ name: "   " })).rejects.toThrow(/name is required/i);
  });

  it("permanently deletes a batch", async () => {
    const a = await createBatch({ name: "To delete" });
    await deleteBatch(a.id);
    expect(table("wa_batches").find(x => x.id === a.id)).toBeUndefined();
  });

  it("transfers members from one batch to another in move mode", async () => {
    contact("c1", "919000000001");
    contact("c2", "919000000002");
    const a = await createBatch({ name: "Source" });
    const b = await createBatch({ name: "Target" });
    await addBatchMembers(a.id, ["c1", "c2"]);

    const res = await transferBatchMembers(a.id, b.id, "move");
    expect(res.transferred).toBe(2);
    expect((await batchMembers(a.id)).members.length).toBe(0);
    expect((await batchMembers(b.id)).members.length).toBe(2);
  });

  it("copies members from one batch to another in copy mode", async () => {
    contact("c1", "919000000001");
    const a = await createBatch({ name: "Source" });
    const b = await createBatch({ name: "Target" });
    await addBatchMembers(a.id, ["c1"]);

    const res = await transferBatchMembers(a.id, b.id, "copy");
    expect(res.transferred).toBe(1);
    expect((await batchMembers(a.id)).members.length).toBe(1);
    expect((await batchMembers(b.id)).members.length).toBe(1);
  });
});

describe("consent", () => {
  beforeEach(() => {
    for (const k of Object.keys(tables)) tables[k].length = 0;
    writes.length = 0; failInsertOn = null; seq = 0;
  });

  it("reports who has no opt-in, keyed on the last 10 digits", async () => {
    contact("c1", "919000000001", { optin_at: "2026-01-01T00:00:00Z" });
    contact("c2", "919000000002");                                  // imported, no consent

    const missing = await consentMissing(["919000000001", "919000000002"]);
    expect(missing.has("9000000002")).toBe(true);
    expect(missing.has("9000000001")).toBe(false);
  });

  it("matches a TYPED number against the stored country-coded contact", async () => {
    // The bug this covers: a pasted recipient "8368872108" was compared with an
    // exact match against contacts.phone "918368872108", found nothing, and was
    // skipped as "no opt-in on record" — despite having consented. Every
    // paste-list broadcast to a 10-digit number sent to nobody.
    contact("c1", "918368872108", { optin_at: "2026-07-06T00:00:00Z" });
    expect((await consentMissing(["8368872108"])).size).toBe(0);
    expect((await consentMissing(["+91 83688 72108"])).size).toBe(0);
    expect((await consentMissing(["918368872108"])).size).toBe(0);
  });

  it("still reports a typed number whose contact has NOT opted in", async () => {
    // The tolerant match must not become a blanket pass.
    contact("c1", "918368872108");            // no optin_at
    expect((await consentMissing(["8368872108"])).has("8368872108")).toBe(true);
  });

  it("counts a number that isn't a contact at all as missing consent", async () => {
    // A pasted or typed-in number has no record, and "no record" must never be
    // read as permission — this is the case the gate exists for.
    const missing = await consentMissing(["919999999999"]);
    expect(missing.has("9999999999")).toBe(true);
  });

  it("ignores malformed phone input instead of throwing", async () => {
    expect((await consentMissing(["", "abc", "12345"])).size).toBe(0);
  });

  it("records both the contact state and the ledger entry on a grant", async () => {
    contact("c1", "919000000001");
    await grantConsent({ phone: "+91 90000 00001", source: "website_form", method: "ticked the WhatsApp box", evidence: "form#42", actor: "asha" });

    expect(table("contacts")[0].optin_at).toBeTruthy();
    expect(table("contacts")[0].optin_source).toBe("website_form");
    const ledger = table("wa_consent_log")[0];
    expect(ledger).toMatchObject({ event: "granted", source: "website_form", evidence: "form#42", actor: "asha", phone: "919000000001" });
  });

  it("back-dates a bulk import to when consent was really given", async () => {
    contact("c1", "919000000001"); contact("c2", "919000000002");
    const at = "2026-07-01T09:00:00Z";
    const n = await grantConsentBulk(["919000000001", "919000000002"], {
      source: "csv_import", method: "signed enrolment form", evidence: "june-walkins.csv", at, actor: "asha",
    });
    expect(n).toBe(2);
    // Not "now": a list collected in July must not claim consent from today.
    expect(table("contacts").every(c => c.optin_at === at)).toBe(true);
    expect(table("wa_consent_log").every(l => l.created_at === at)).toBe(true);
  });

  it("refuses to assert consent it cannot evidence", async () => {
    // If the ledger write fails, contacts.optin_at would claim opt-in with
    // nothing behind it. That is the one failure mode worse than erroring out.
    contact("c1", "919000000001");
    failInsertOn = "wa_consent_log";
    await expect(grantConsentBulk(["919000000001"], { source: "csv_import", method: "form" }))
      .rejects.toMatchObject({ message: "insert blocked" });
  });

  it("withdrawal clears the opt-in and appends to the ledger", async () => {
    contact("c1", "919000000001", { optin_at: "2026-01-01T00:00:00Z" });
    await withdrawConsent("919000000001", "replied STOP", "system");
    expect(table("contacts")[0].optin_at).toBeNull();
    expect(table("wa_consent_log")[0]).toMatchObject({ event: "withdrawn", method: "replied STOP" });
    // And the gate now reports them as missing consent.
    expect((await consentMissing(["919000000001"])).has("9000000001")).toBe(true);
  });
});
