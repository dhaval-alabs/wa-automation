import { describe, it, expect, vi, beforeEach } from "vitest";

// Two schedulers drive the queue drain (Vercel Cron every minute plus the
// GitHub Actions pinger), so two drains of the same campaign overlap routinely.
// claimPending used to be a bare SELECT of status='pending' rows, and rows only
// leave 'pending' AFTER the whole chunk has gone to Meta — so both drains read
// the same recipients and both sent to them. That shipped 1,739 duplicate
// marketing templates to real phones across two August 2026 campaigns.
//
// The fake below models the one Postgres guarantee the fix rests on: under READ
// COMMITTED an UPDATE re-evaluates its WHERE clause after taking the row lock,
// so a row already claimed by a concurrent writer no longer matches and is
// skipped. Rows are mutated when the UPDATE resolves, not when it is built,
// which is what lets two interleaved claims race here the way they do in prod.

interface QRow { id: string; campaign_id: string; phone: string; recipient_name: string; status: string; processed_at: string | null; created_at: string; [k: string]: unknown }
interface LRow { campaign_id: string; phone: string; status: string; [k: string]: unknown }

const h = vi.hoisted(() => ({
  queue: [] as QRow[],
  log: [] as LRow[],
  rpcAvailable: false,   // migration 0072 deployed?
  updateCalls: 0,
}));

// Interprets only the filters this code actually issues.
function matches(row: Record<string, unknown>, f: { eq: [string, unknown][]; inList: [string, unknown[]][]; or: string | null; like: string[] }): boolean {
  for (const [k, v] of f.eq) if (row[k] !== v) return false;
  for (const [k, vs] of f.inList) if (!vs.includes(row[k])) return false;
  if (f.or) {
    const ok = f.or.split(",").some(clause => {
      if (clause === "processed_at.is.null") return row.processed_at === null;
      const lt = clause.match(/^processed_at\.lt\.(.+)$/);
      if (lt) return row.processed_at !== null && String(row.processed_at) < lt[1];
      const like = clause.match(/^phone\.like\.\*(.+)$/);
      if (like) return String(row.phone).endsWith(like[1]);
      return false;
    });
    if (!ok) return false;
  }
  return true;
}

vi.mock("../supabase", () => {
  const table = (name: string) => (name === "wa_send_queue" ? h.queue : h.log) as Record<string, unknown>[];
  return {
    db: () => ({
      rpc: async (_fn: string, _args: unknown) =>
        h.rpcAvailable
          ? { data: (() => { const hit = h.queue.filter(r => r.status === "pending" && r.processed_at === null); for (const r of hit) r.processed_at = new Date().toISOString(); return hit.map(r => ({ id: r.id, phone: r.phone, recipient_name: r.recipient_name })); })(), error: null }
          : { data: null, error: { message: "function claim_send_queue does not exist" } },
      from(name: string) {
        const f = { eq: [] as [string, unknown][], inList: [] as [string, unknown[]][], or: null as string | null, like: [] as string[] };
        let orderKey = "id", lim = Infinity, rangeFrom = 0, rangeTo = Infinity;
        const rows = () => {
          const out = table(name).filter(r => matches(r, f));
          out.sort((a, b) => String(a[orderKey]).localeCompare(String(b[orderKey])));
          return out.slice(rangeFrom, Math.min(rangeTo + 1, rangeFrom + lim));
        };
        const b: Record<string, unknown> = {
          eq(k: string, v: unknown) { f.eq.push([k, v]); return b; },
          in(k: string, v: unknown[]) { f.inList.push([k, v]); return b; },
          or(s: string) { f.or = s; return b; },
          order(k: string) { orderKey = k; return b; },
          limit(n: number) { lim = n; return b; },
          range(a: number, z: number) { rangeFrom = a; rangeTo = z; return b; },
          select(_c?: string, opts?: { count?: string; head?: boolean }) {
            if (opts?.head) { Object.assign(b, { then: (res: (v: unknown) => unknown) => Promise.resolve({ count: rows().length, error: null }).then(res) }); return b; }
            return b;
          },
          // The UPDATE resolves asynchronously and re-checks the predicate at
          // that moment — exactly where the race is won or lost.
          update(patch: Record<string, unknown>) {
            const u: Record<string, unknown> = {
              eq(k: string, v: unknown) { f.eq.push([k, v]); return u; },
              in(k: string, v: unknown[]) { f.inList.push([k, v]); return u; },
              or(s: string) { f.or = s; return u; },
              select() {
                return Promise.resolve().then(() => {
                  h.updateCalls++;
                  const hit = table(name).filter(r => matches(r, f));
                  for (const r of hit) Object.assign(r, patch);
                  return { data: hit.map(r => ({ ...r })), error: null };
                });
              },
              then(res: (v: unknown) => unknown) {
                return Promise.resolve().then(() => {
                  for (const r of table(name).filter(rr => matches(rr, f))) Object.assign(r, patch);
                  return { error: null };
                }).then(res);
              },
            };
            return u;
          },
          then(res: (v: unknown) => unknown) { return Promise.resolve({ data: rows().map(r => ({ ...r })), error: null }).then(res); },
        };
        return b;
      },
    }),
  };
});

import { claimPending, phonesAlreadySent, countPending, campaignFunnel, logCounts } from "../store";

const C = "camp-1";
function seedQueue(n: number, opts: { processedAt?: string | null; status?: string } = {}) {
  h.queue = Array.from({ length: n }, (_, i) => ({
    id: `q${String(i).padStart(3, "0")}`,
    campaign_id: C,
    phone: `9199990000${String(i).padStart(2, "0")}`,
    recipient_name: `P${i}`,
    status: opts.status ?? "pending",
    processed_at: opts.processedAt ?? null,
    created_at: `2026-08-13T08:00:${String(i).padStart(2, "0")}.000Z`,
  }));
}

// Default to the RPC being ABSENT, so every claim test below exercises the
// migration-free fallback — the path that is live the moment this deploys.
beforeEach(() => { h.queue = []; h.log = []; h.updateCalls = 0; h.rpcAvailable = false; });

describe("claimPending is an exclusive claim, not a read", () => {
  it("two concurrent drains never claim the same recipient", async () => {
    seedQueue(10);
    const [a, b] = await Promise.all([claimPending(C, 10), claimPending(C, 10)]);
    const ids = [...a, ...b].map(r => r.id);
    // The union must cover the queue exactly once. Before the fix both calls
    // returned all 10 and every recipient was messaged twice.
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(10);
  });

  it("five overlapping drains still deliver each recipient to exactly one of them", async () => {
    // 80 rows claimed five times over is precisely what production shows: one
    // full WA_SEND_CHUNK of 80 people with five distinct Meta message ids each.
    seedQueue(80);
    const claims = await Promise.all(Array.from({ length: 5 }, () => claimPending(C, 80)));
    const ids = claims.flat().map(r => r.id);
    expect(ids.length).toBe(80);
    expect(new Set(ids).size).toBe(80);
    expect(claims.filter(c => c.length > 0)).toHaveLength(1);
  });

  it("a claim leaves the row at 'pending' so no CHECK constraint has to change", async () => {
    seedQueue(3);
    await claimPending(C, 3);
    expect(h.queue.every(r => r.status === "pending")).toBe(true);
    expect(h.queue.every(r => r.processed_at !== null)).toBe(true);
  });

  it("does not touch the queue at all when nothing is pending", async () => {
    seedQueue(2, { status: "sent" });
    expect(await claimPending(C, 5)).toEqual([]);
    expect(h.updateCalls).toBe(0);
  });

  it("respects the chunk limit", async () => {
    seedQueue(50);
    expect(await claimPending(C, 8)).toHaveLength(8);
  });

  it("prefers the SKIP LOCKED rpc once migration 0072 is applied", async () => {
    h.rpcAvailable = true;
    seedQueue(4);
    expect(await claimPending(C, 4)).toHaveLength(4);
    expect(h.updateCalls).toBe(0);          // never reached the fallback
  });
});

describe("a claim expires so a dead drain cannot strand recipients", () => {
  it("a fresh claim is not re-claimable", async () => {
    seedQueue(4, { processedAt: new Date(Date.now() - 60_000).toISOString() });
    expect(await claimPending(C, 4)).toEqual([]);
  });

  it("a claim older than the TTL is taken back and sent", async () => {
    seedQueue(4, { processedAt: new Date(Date.now() - 20 * 60_000).toISOString() });
    expect(await claimPending(C, 4)).toHaveLength(4);
  });

  it("countPending reports in-flight work as neither remaining nor lost", async () => {
    seedQueue(6);
    expect(await countPending(C)).toBe(6);
    await claimPending(C, 6);
    expect(await countPending(C)).toBe(0);          // in flight
    for (const r of h.queue) r.processed_at = new Date(Date.now() - 20 * 60_000).toISOString();
    expect(await countPending(C)).toBe(6);          // drain died → sendable again
  });
});

describe("phonesAlreadySent — the guard behind the claim", () => {
  it("matches a stored country-coded log row against a 10-digit queue phone", async () => {
    h.log = [{ campaign_id: C, phone: "918368872108", status: "sent" }];
    const already = await phonesAlreadySent(C, ["8368872108"]);
    // Returns the caller's own string so the caller can filter its own list.
    expect([...already]).toEqual(["8368872108"]);
  });

  it("ignores a 'skipped' row — nothing was sent, so a later attempt is legitimate", async () => {
    h.log = [{ campaign_id: C, phone: "919999000001", status: "skipped" }];
    expect(await phonesAlreadySent(C, ["919999000001"]).then(s => s.size)).toBe(0);
  });

  it("counts a 'failed' row as sent — Meta was already charged for the attempt", async () => {
    h.log = [{ campaign_id: C, phone: "919999000001", status: "failed" }];
    expect(await phonesAlreadySent(C, ["919999000001"]).then(s => s.size)).toBe(1);
  });

  it("does not match a different campaign's log", async () => {
    h.log = [{ campaign_id: "other", phone: "919999000001", status: "sent" }];
    expect(await phonesAlreadySent(C, ["919999000001"]).then(s => s.size)).toBe(0);
  });
});

describe("the funnel counts people, not log rows", () => {
  it("five sends to one phone are one person, not five", async () => {
    h.log = Array.from({ length: 5 }, () => ({ campaign_id: C, phone: "919999021666", status: "sent" }));
    const f = await campaignFunnel(C);
    // 1,431 rows across 670 people is what made the detail page read 1,431 in a
    // workspace of 1,223 contacts.
    expect(f.total).toBe(1);
    expect(f.sent).toBe(1);
  });

  it("keeps each person in their furthest bucket only", async () => {
    h.log = [
      { campaign_id: C, phone: "919999000001", status: "sent" },
      { campaign_id: C, phone: "919999000001", status: "read" },      // same person
      { campaign_id: C, phone: "919999000002", status: "delivered" },
      { campaign_id: C, phone: "919999000003", status: "failed" },
    ];
    const f = await campaignFunnel(C);
    expect(f).toMatchObject({ total: 3, read: 1, delivered: 1, sent: 0, failed: 1 });
  });

  it("treats country-code variants of one number as one person", async () => {
    h.log = [
      { campaign_id: C, phone: "918368872108", status: "sent" },
      { campaign_id: C, phone: "8368872108", status: "sent" },
    ];
    expect((await campaignFunnel(C)).total).toBe(1);
  });

  it("logCounts and the funnel agree on how many were reached", async () => {
    h.log = [
      { campaign_id: C, phone: "919999000001", status: "sent" },
      { campaign_id: C, phone: "919999000001", status: "sent" },
      { campaign_id: C, phone: "919999000002", status: "read" },
    ];
    const [f, c] = [await campaignFunnel(C), await logCounts(C)];
    expect(f.sent + f.delivered + f.read).toBe(c.sent);
  });
});

describe("logCounts reads the whole log", () => {
  it("pages past the 1000-row cap PostgREST applies to an unbounded select", async () => {
    // The 13 Aug campaign had 1,431 log rows and reported 427 sent, because
    // everything past row 1000 was silently dropped.
    h.log = Array.from({ length: 1431 }, (_, i) => ({
      campaign_id: C, phone: `9199${String(i).padStart(8, "0")}`, status: "sent",
    }));
    expect((await logCounts(C)).sent).toBe(1431);
  });
});
