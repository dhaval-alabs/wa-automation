// A search box must not be able to rewrite the filter it is searched with.
//
// PostgREST filter expressions are a comma-separated language. The contact
// search interpolated the raw query straight into one, so a comma did not
// widen the search — it added a disjunct. See pgfilter.ts for why that is an
// injection into the filter TREE rather than into SQL.
import { describe, it, expect, vi } from "vitest";
import { pgFilterValue, pgILikeContains } from "@/lib/pgfilter";

describe("pgFilterValue — reserved characters become data", () => {
  it("quotes a plain value", () => {
    expect(pgFilterValue("smith")).toBe('"smith"');
  });

  it("a COMMA cannot end the disjunct", () => {
    // Unquoted this was two filter terms; quoted it is one value.
    expect(pgFilterValue("a,tenant_id.not.is.null")).toBe('"a,tenant_id.not.is.null"');
  });

  it("PARENTHESES cannot open a nested group", () => {
    expect(pgFilterValue("x,or(id.gt.0)")).toBe('"x,or(id.gt.0)"');
  });

  it("a DOUBLE QUOTE cannot close the quoting", () => {
    // The whole point: an unescaped " would end the quoted value and put
    // everything after it back into syntax position.
    expect(pgFilterValue('a"b')).toBe('"a\\"b"');
  });

  it("a BACKSLASH cannot escape the escaping", () => {
    // Escaped first, so the trailing quote can't be neutralised by a lone \.
    expect(pgFilterValue("a\\")).toBe('"a\\\\"');
  });

  it('the \\" + " combination stays inert', () => {
    // If \ were escaped AFTER ", this would produce \\" and break out.
    expect(pgFilterValue('a\\"b')).toBe('"a\\\\\\"b"');
  });

  it("leaves ordinary punctuation alone", () => {
    expect(pgFilterValue("O'Brien & Sons — 50%")).toBe('"O\'Brien & Sons — 50%"');
  });

  it("handles the empty string", () => {
    expect(pgFilterValue("")).toBe('""');
  });
});

describe("pgILikeContains — wildcards stay inside the quotes", () => {
  it("wraps in % and quotes the whole pattern", () => {
    expect(pgILikeContains("smith")).toBe('"%smith%"');
  });

  it("an injected comma is inside the pattern, not beside it", () => {
    expect(pgILikeContains("a,b")).toBe('"%a,b%"');
  });

  it("does not escape % or _ — they are ILIKE wildcards, not syntax", () => {
    // Escaping these would change long-standing search behaviour without
    // closing any hole: they cannot alter the filter tree.
    expect(pgILikeContains("50%_x")).toBe('"%50%_x%"');
  });
});

// ── The call site ───────────────────────────────────────────────────────────
//
// The helper being correct is worth nothing if listContacts still interpolates
// raw. This drives the real function against a fake query builder and reads
// back the filter string it actually built.
describe("listContacts — the search reaches .or() already quoted", () => {
  async function captureOr(search: string): Promise<string> {
    let captured = "";
    const q: Record<string, unknown> = {};
    const chain = () => q;
    for (const m of ["select", "order", "contains", "eq", "gte", "lte", "not", "ilike", "range", "limit"]) {
      q[m] = vi.fn(chain);
    }
    q.or = vi.fn((s: string) => { captured = s; return q; });
    q.then = (res: (v: unknown) => unknown) => res({ data: [], count: 0, error: null });

    vi.resetModules();
    vi.doMock("@/lib/supabase", () => ({ db: () => ({ from: () => q }) }));
    const { listContacts } = await import("@/lib/store");
    await listContacts({ search });
    return captured;
  }

  it("quotes an ordinary search", async () => {
    expect(await captureOr("smith")).toBe('name.ilike."%smith%",phone.ilike."%smith%"');
  });

  it("a comma in the search does NOT add a filter term", async () => {
    const or = await captureOr("a,tenant_id.not.is.null");
    // Exactly two disjuncts — name and phone — however many commas were typed.
    // Splitting on the commas that sit OUTSIDE quotes is the real test.
    const outside = or.split(/,(?=(?:[^"\\]|\\.|"(?:[^"\\]|\\.)*")*$)/);
    expect(outside).toHaveLength(2);
    expect(outside[0]).toBe('name.ilike."%a,tenant_id.not.is.null%"');
    expect(outside[1]).toBe('phone.ilike."%a,tenant_id.not.is.null%"');
  });

  it("a double quote in the search cannot break out of the quoting", async () => {
    const or = await captureOr('a"b');
    expect(or).toBe('name.ilike."%a\\"b%",phone.ilike."%a\\"b%"');
  });

  it("no search → no .or() at all", async () => {
    expect(await captureOr("")).toBe("");
  });
});
