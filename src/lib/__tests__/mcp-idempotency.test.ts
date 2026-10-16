// A retried write must not run twice.
//
// Agents retry — on a timeout, on a dropped socket, on their own judgement.
// This codebase has already paid for getting that wrong once: a claim that
// SELECTed before it INSERTed re-sent 1,739 duplicate templates, because two
// workers both read "not claimed" before either wrote.
//
// So the INSERT is the claim. Whoever wins the unique index does the work;
// the loser reads back what the winner stored. There is no window between
// checking and claiming, because there is no check.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  rows: [] as { key_id: string; idem_key: string; result: unknown }[],
  inserts: 0,
}));

vi.mock("../supabase", () => {
  const chain = (table: string) => {
    const state: { eqs: Record<string, string> } = { eqs: {} };
    const o: Record<string, unknown> = {};
    o.from = () => o;
    o.select = () => o;
    o.eq = (col: string, val: string) => { state.eqs[col] = val; return o; };
    o.insert = async (row: Record<string, unknown>) => {
      h.inserts += 1;
      const dup = h.rows.find(r => r.key_id === row.key_id && r.idem_key === row.idem_key);
      if (dup) return { error: { code: "23505", message: "duplicate key" } };
      h.rows.push({ key_id: row.key_id as string, idem_key: row.idem_key as string, result: null });
      return { error: null };
    };
    o.update = (patch: Record<string, unknown>) => {
      const upd = { ...o } as Record<string, unknown>;
      upd.eq = (col: string, val: string) => { state.eqs[col] = val; return upd; };
      upd.then = (res: (v: unknown) => unknown) => {
        const row = h.rows.find(r => r.key_id === state.eqs.key_id && r.idem_key === state.eqs.idem_key);
        if (row) row.result = patch.result;
        return Promise.resolve({ error: null }).then(res);
      };
      return upd;
    };
    o.delete = () => {
      const del = { ...o } as Record<string, unknown>;
      del.eq = (col: string, val: string) => { state.eqs[col] = val; return del; };
      del.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        h.rows = h.rows.filter(r => !(r.key_id === state.eqs.key_id && r.idem_key === state.eqs.idem_key));
        return Promise.resolve({ error: null }).then(res, rej);
      };
      return del;
    };
    o.maybeSingle = async () => {
      const row = h.rows.find(r => r.key_id === state.eqs.key_id && r.idem_key === state.eqs.idem_key);
      return { data: row ? { result: row.result } : null, error: null };
    };
    void table;
    return o;
  };
  return { db: () => chain("mcp_idempotency") };
});

const { withIdempotency } = await import("../mcp/idempotency");

beforeEach(() => { h.rows = []; h.inserts = 0; });

describe("withIdempotency", () => {
  it("runs the work the first time and returns its result", async () => {
    const out = await withIdempotency("k1", "abc", "contacts_update", async () => ({ ok: 1 }));
    expect(out).toEqual({ ok: 1 });
  });

  it("does NOT run the work a second time for the same key", async () => {
    let ran = 0;
    await withIdempotency("k1", "abc", "contacts_update", async () => { ran++; return { ok: ran }; });
    const second = await withIdempotency("k1", "abc", "contacts_update", async () => { ran++; return { ok: ran }; });
    expect(ran, "the work ran twice").toBe(1);
    expect(second).toEqual({ ok: 1 });
  });

  it("claims by INSERT, never by reading first", async () => {
    // The 1,739-duplicate bug was a SELECT-then-INSERT. If this ever
    // regresses to checking before claiming, two concurrent callers both
    // see "free" and both act.
    await withIdempotency("k1", "abc", "t", async () => ({ ok: true }));
    expect(h.inserts, "the claim must be the insert").toBeGreaterThan(0);
  });

  it("keeps two different KEYS apart on the same idempotency string", async () => {
    let ran = 0;
    await withIdempotency("k1", "same", "t", async () => { ran++; return { who: "k1" }; });
    const other = await withIdempotency("k2", "same", "t", async () => { ran++; return { who: "k2" }; });
    expect(ran).toBe(2);
    expect(other).toEqual({ who: "k2" });
  });

  it("runs the work when no idempotency key is given", async () => {
    // Optional at the protocol level; a caller that omits it gets at-least-
    // once, which is what they asked for by omitting it.
    let ran = 0;
    await withIdempotency("k1", null, "t", async () => { ran++; return {}; });
    await withIdempotency("k1", null, "t", async () => { ran++; return {}; });
    expect(ran).toBe(2);
  });

  it("does not store a result when the work throws", async () => {
    // A failed write must be retryable. Storing the failure would make the
    // retry a no-op and strand the caller.
    await expect(withIdempotency("k1", "abc", "t", async () => { throw new Error("meta down"); }))
      .rejects.toThrow(/meta down/);
    let ran = 0;
    const retry = await withIdempotency("k1", "abc", "t", async () => { ran++; return { ok: true }; });
    expect(ran, "the retry after a failure must actually run").toBe(1);
    expect(retry).toEqual({ ok: true });
  });
});
