// Contact records (0134): full records from a business's other systems, kept
// with the person. The guarantee the caller relies on before deleting its own
// copy: every record comes back with a hash of what Mindbird actually stored.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const T = "00000000-0000-0000-0000-000000000001";
const OTHER = "22222222-2222-2222-2222-222222222222";

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, corrupt: false }));
function query(table: string) {
  const filters: ((r: Row) => boolean)[] = [];
  let head = false;
  const rows = () => (h.tables[table] ??= []);
  const q: Record<string, unknown> = {};
  q.select = (_c?: string, o?: { count?: string; head?: boolean }) => { head = !!o?.head; return q; };
  q.eq = (c: string, v: unknown) => { filters.push(r => r[c] === v); return q; };
  q.in = (c: string, vs: unknown[]) => { filters.push(r => vs.includes(r[c])); return q; };
  q.or = (expr: string) => {
    const ends = expr.split(",").map(p => /^phone\.like\.\*(\d+)$/.exec(p)?.[1]).filter(Boolean) as string[];
    filters.push(r => ends.some(e => String(r.phone).endsWith(e)));
    return q;
  };
  q.order = () => q;
  q.limit = () => q;
  q.range = () => q;
  q.upsert = async (input: Row | Row[], o: { onConflict: string }) => {
    const keys = o.onConflict.split(",");
    for (const row of Array.isArray(input) ? input : [input]) {
      const i = rows().findIndex(r => keys.every(k => r[k] === row[k]));
      const stored = h.corrupt ? { ...row, data: { ...(row.data as Row), changed: true } } : { ...row, data: JSON.parse(JSON.stringify(row.data)) };
      if (i >= 0) rows()[i] = { ...rows()[i], ...stored }; else rows().push(stored);
    }
    return { error: null };
  };
  const run = () => {
    const hit = rows().filter(r => filters.every(f => f(r)));
    return head ? { data: null, count: hit.length, error: null } : { data: hit.map(r => ({ ...r })), count: hit.length, error: null };
  };
  q.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad);
  return q;
}
vi.mock("../supabase", () => ({ db: () => ({ from: (t: string) => query(t) }), serviceDb: () => ({ from: (t: string) => query(t) }) }));

const { stableJson, recordHash, parseRecordBatch, saveRecords, roundCount, recordsForPhone } = await import("../contactrecords");

beforeEach(() => { h.tables = { contacts: [{ id: "c1", tenant_id: T, phone: "919876543210" }, { id: "cX", tenant_id: OTHER, phone: "919811111111" }] }; h.corrupt = false; });

const rec = (id: string, phone: string, data: Row = { full_name: "A", status: "Verified" }) => ({ externalId: id, phone, occurredAt: "2026-11-22T10:00:00Z", data });
const batch = (records: ReturnType<typeof rec>[]) => ({ source: "masterclass", round: "s1", roundLabel: "W013", records });

describe("the hash both sides compute", () => {
  it("ignores key order, at every depth", () => {
    expect(stableJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: null } })).toBe('{"a":{"c":null,"d":[1,{"x":1,"y":2}]},"b":1}');
    expect(recordHash({ a: 1, b: "x" })).toBe(recordHash({ b: "x", a: 1 }));
  });
  it("a pinned value, so the other system's copy can check it computes the same", () => {
    // The masterclass site pins the same input and value (archive.test.ts).
    expect(recordHash({ id: "r1", full_name: "Asha", attended: true, minutes: 54, chat: [{ role: "user", text: "hi" }], fbc: null }))
      .toBe("0e52d66e36b07f4cfd9477d4944c494d866a50251a3a976c26b39e8a27ca637b");
  });
});

describe("what is accepted", () => {
  it("a well-formed batch", () => {
    const r = parseRecordBatch({ ...batch([rec("r1", "+91 98765 43210")]) });
    expect(r.ok && r.value.records[0].phone).toBe("919876543210");
  });
  it("refuses a bad source, no records, too many, repeated ids, non-object data, a bad time", () => {
    expect(parseRecordBatch({ ...batch([rec("r1", "1")]), source: "Bad Source" }).ok).toBe(false);
    expect(parseRecordBatch(batch([])).ok).toBe(false);
    expect(parseRecordBatch(batch(Array.from({ length: 501 }, (_, i) => rec(`r${i}`, "919876543210")))).ok).toBe(false);
    expect(parseRecordBatch(batch([rec("r1", "1"), rec("r1", "2")])).ok).toBe(false);
    expect(parseRecordBatch(batch([{ ...rec("r1", "1"), data: [1] as unknown as Row }])).ok).toBe(false);
    expect(parseRecordBatch(batch([{ ...rec("r1", "1"), occurredAt: "yesterday" }])).ok).toBe(false);
  });
  it("a record too big to keep is refused, not cut short", () => {
    expect(parseRecordBatch(batch([rec("r1", "1", { chat: "x".repeat(300_000) })])).ok).toBe(false);
  });
});

describe("saving", () => {
  it("stores each record once, links it to the business's own contact, and returns the hash of what was stored", async () => {
    const p = parseRecordBatch(batch([rec("r1", "919876543210"), rec("r2", "919811111111")]));
    if (!p.ok) throw new Error(p.error);
    const out = await saveRecords(T, p.value);
    expect(out.records).toEqual([
      { externalId: "r1", sha256: recordHash({ full_name: "A", status: "Verified" }), contactFound: true },
      { externalId: "r2", sha256: recordHash({ full_name: "A", status: "Verified" }), contactFound: false },   // another business's contact is never linked
    ]);
    expect(h.tables.wa_contact_records.map(r => [r.tenant_id, r.external_id, r.contact_id, r.round, r.round_label])).toEqual([[T, "r1", "c1", "s1", "W013"], [T, "r2", null, "s1", "W013"]]);
    await saveRecords(T, p.value);   // a rerun replaces, never duplicates
    expect(h.tables.wa_contact_records).toHaveLength(2);
    expect(await roundCount(T, "masterclass", "s1")).toBe(2);
    expect(await roundCount(OTHER, "masterclass", "s1")).toBe(0);
  });
  it("a record stored differently from what was sent comes back with a different hash", async () => {
    h.corrupt = true;
    const p = parseRecordBatch(batch([rec("r1", "919876543210")]));
    if (!p.ok) throw new Error(p.error);
    const out = await saveRecords(T, p.value);
    expect(out.records[0].sha256).not.toBe(recordHash({ full_name: "A", status: "Verified" }));
  });
  it("a person's history is read for the business only", async () => {
    const p = parseRecordBatch(batch([rec("r1", "919876543210")]));
    if (!p.ok) throw new Error(p.error);
    await saveRecords(T, p.value);
    expect((await recordsForPhone(T, "919876543210")).map(r => r.externalId)).toEqual(["r1"]);
    expect(await recordsForPhone(OTHER, "919876543210")).toEqual([]);
  });
});

describe("the table and the route", () => {
  const sql = read("supabase/migrations/0134_contact_records.sql");
  it("is per business, unique per record, and merging a contact never deletes history", () => {
    expect(sql).toContain("tenant_id       uuid not null references tenants(id) on delete cascade");
    expect(sql).toContain("references contacts(id) on delete set null");
    expect(sql).toContain("unique (tenant_id, source, external_id)");
    expect(sql).toContain("enable row level security");
  });
  it("the route takes the business from the key, never the body, under its own scope", () => {
    const route = read("src/app/api/records/route.ts");
    expect(route).toContain('keyScoped("records"');
    expect(route).toContain("const tenantId = aiTenantId();");
    expect(read("src/lib/apikeys.ts")).toContain('{ key: "records", label: "Contact records"');
  });
  it("a departing business gets its records in the export", () => {
    expect(read("src/lib/tenantexport.ts")).toContain('{ table: "wa_contact_records"');
  });
});

describe("how a record reads in the profile", () => {
  it("short facts first, without contact details, ids, links or click ids", async () => {
    const { recordHighlights } = await import("../recordview");
    expect(recordHighlights({
      id: "r1", full_name: "Asha", email: "a@x.in", phone: "91987", status: "Verified", attended: true, attendance_duration_min: 54,
      lead_score: "hot", zoom_join_url: "https://zoom.us/w/1", fbc: "fb.1.x", chat_conversation: [{ a: 1 }], city: "Pune", note: "x".repeat(200), session_id: "uuid",
    })).toEqual([["Status", "Verified"], ["Attended", "Yes"], ["Attendance duration min", "54"], ["Lead score", "hot"], ["City", "Pune"]]);
  });
  it("the profile asks for the business's own records", () => {
    const route = read("src/app/api/admin/contacts/profile/route.ts");
    expect(route).toContain("recordsForPhone(tenant, digits)");
    expect(read("src/app/admin/page.tsx")).toContain("History from other systems");
  });
});

describe("review fixes (30 Nov)", () => {
  it("finds the person's contact the way contacts are matched: the same number with or without the country code", async () => {
    h.tables.contacts.push({ id: "c2", tenant_id: T, phone: "9812345678" });
    const p = parseRecordBatch(batch([rec("r9", "919812345678")]));
    if (!p.ok) throw new Error(p.error);
    const out = await saveRecords(T, p.value);
    expect(out.records[0].contactFound).toBe(true);
    expect(h.tables.wa_contact_records[0].contact_id).toBe("c2");
  });
  it("a record id already kept under another round is refused, never overwritten", async () => {
    const first = parseRecordBatch(batch([rec("r1", "919876543210", { v: 1 })]));
    if (!first.ok) throw new Error(first.error);
    await saveRecords(T, first.value);
    const other = parseRecordBatch({ ...batch([rec("r1", "919876543210", { v: 2 })]), round: "s2" });
    if (!other.ok) throw new Error(other.error);
    await expect(saveRecords(T, other.value)).rejects.toThrow(/already kept under another round/);
    expect(h.tables.wa_contact_records[0].data).toEqual({ v: 1 });
    expect(read("src/app/api/records/route.ts")).toContain("RecordConflictError");
  });
  it("the profile finds the history whether or not the number has its country code", async () => {
    const p = parseRecordBatch(batch([rec("r5", "919876543210")]));
    if (!p.ok) throw new Error(p.error);
    await saveRecords(T, p.value);
    expect((await recordsForPhone(T, "9876543210")).map(r => r.externalId)).toEqual(["r5"]);
    expect(await recordsForPhone(T, "9876543211")).toEqual([]);
  });
});
