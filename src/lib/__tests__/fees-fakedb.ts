// An in-memory stand-in for the slice of the Supabase client the fee module
// uses: select / insert / update / upsert with eq filters, order, range,
// maybeSingle and single. Tables are plain arrays, so a test can seed rows and
// read back exactly what was written. Not a general PostgREST emulator.
type Row = Record<string, unknown>;
type Result = { data: unknown; error: { code?: string; message: string } | null };

export function makeFeeDb(unique: Record<string, string[][]> = {}) {
  const tables: Record<string, Row[]> = {};
  const table = (t: string) => (tables[t] ??= []);
  let seq = 0;

  const violates = (t: string, row: Row, except?: Row) =>
    (unique[t] ?? []).some(cols => table(t).some(r => r !== except && cols.every(c => r[c] !== undefined && r[c] !== null && r[c] === row[c])));

  function query(t: string, op: "select" | "update" | "insert" | "upsert", payload?: Row | Row[], onConflict?: string) {
    const filters: [string, unknown][] = [];
    let order: string | null = null;
    let from = 0, to = Infinity;
    let returning = op === "select";

    const run = (): Result => {
      const match = (r: Row) => filters.every(([k, v]) => r[k] === v);
      if (op === "insert" || op === "upsert") {
        const list = Array.isArray(payload) ? payload : [payload!];
        const out: Row[] = [];
        for (const raw of list) {
          const row: Row = { id: raw.id ?? `id-${++seq}`, ...raw };
          if (op === "upsert" && onConflict) {
            const keys = onConflict.split(",");
            const hit = table(t).find(r => keys.every(k => r[k] === row[k]));
            if (hit) { Object.assign(hit, raw); out.push({ ...hit }); continue; }
          }
          if (violates(t, row)) return { data: null, error: { code: "23505", message: "duplicate key" } };
          table(t).push(row);
          out.push({ ...row });
        }
        return { data: out, error: null };
      }
      if (op === "update") {
        const hits = table(t).filter(match);
        for (const r of hits) Object.assign(r, payload);
        return { data: hits.map(r => ({ ...r })), error: null };
      }
      let rows = table(t).filter(match).map(r => ({ ...r }));
      if (order) rows = rows.sort((a, b) => String(a[order!]).localeCompare(String(b[order!])));
      return { data: rows.slice(from, to === Infinity ? undefined : to + 1), error: null };
    };

    const b = {
      select() { returning = true; return b; },
      eq(k: string, v: unknown) { filters.push([k, v]); return b; },
      order(k: string) { order = k; return b; },
      range(f: number, tt: number) { from = f; to = tt; return b; },
      limit(n: number) { to = n - 1; return b; },
      async maybeSingle(): Promise<Result> {
        const r = run(); if (r.error) return r;
        return { data: (r.data as Row[])[0] ?? null, error: null };
      },
      async single(): Promise<Result> {
        const r = run(); if (r.error) return r;
        const first = (r.data as Row[])[0];
        return first ? { data: first, error: null } : { data: null, error: { code: "PGRST116", message: "no rows" } };
      },
      then(resolve: (v: Result) => void, reject?: (e: unknown) => void) {
        try { const r = run(); resolve(returning || r.error ? r : { data: null, error: null }); } catch (e) { reject?.(e); }
      },
    };
    return b;
  }

  const client = {
    from(t: string) {
      return {
        select: () => query(t, "select"),
        insert: (p: Row | Row[]) => query(t, "insert", p),
        update: (p: Row) => query(t, "update", p),
        upsert: (p: Row | Row[], o?: { onConflict?: string }) => query(t, "upsert", p, o?.onConflict),
      };
    },
  };
  return { client, tables: table, reset: () => { for (const k of Object.keys(tables)) delete tables[k]; seq = 0; } };
}
