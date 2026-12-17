import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

// ── An in-memory stand-in for the two tables and the settings row ───────────
const h = vi.hoisted(() => ({
  seen: new Set<string>(),                     // `${stage}|${phone10}`
  events: [] as Record<string, unknown>[],
  setting: {} as unknown,
  pages: new Map<number, { phones: string[]; rows: number }>(),
  changed: [] as unknown[],
  stageReads: 0,
  tenant: "t-1" as string | null,
}));

vi.mock("../supabase", () => {
  const select = (table: string) => {
    const filters: Record<string, unknown> = {};
    const q = {
      eq(col: string, v: unknown) { filters[col] = v; return q; },
      in(col: string, vs: string[]) { filters[col] = vs; return q; },
      limit() { return q; },
      then(res: (v: unknown) => unknown) {
        if (table !== "wa_crm_stage_seen") return Promise.resolve({ data: [], error: null }).then(res);
        const stage = filters.stage as string;
        const phones = (filters.phone10 as string[]) ?? [];
        return Promise.resolve({ data: phones.filter(p => h.seen.has(`${stage}|${p}`)).map(phone10 => ({ phone10 })), error: null }).then(res);
      },
    };
    return q;
  };
  return {
    db: () => ({
      from: (table: string) => ({
        select: () => select(table),
        upsert: async (rows: Record<string, unknown>[]) => {
          if (table === "wa_crm_stage_seen") for (const r of rows) h.seen.add(`${r.stage}|${r.phone10}`);
          if (table === "wa_contact_events") h.events.push(...rows);
          return { error: null };
        },
        delete: () => {
          const f: Record<string, string> = {};
          const q = {
            eq(col: string, v: string) {
              f[col] = v;
              if (f.stage) for (const k of [...h.seen]) if (k.startsWith(`${f.stage}|`)) h.seen.delete(k);
              return q;
            },
          };
          return q;
        },
      }),
    }),
  };
});
vi.mock("../tenantfilter", () => ({ ownRows: (q: unknown) => q }));
vi.mock("../ai-tenant", () => ({ aiTenantId: () => h.tenant }));
vi.mock("../store", () => ({
  getSetting: async () => h.setting,
  setSetting: async (_k: string, v: unknown) => { h.setting = v; },
}));
vi.mock("../leadsquared", () => ({
  lsqConfigured: async () => true,
  lsqPaused: async () => false,
  leadPhonesOnStage: async (_stage: string, page: number) => h.pages.get(page) ?? { phones: [], rows: 0 },
  leadsOnStageSince: async () => { h.stageReads++; return { changed: h.changed, scanned: h.changed.length, truncated: false }; },
}));

import {
  stageEventKey, parseCrmStageResults, stagesInUse, nextWatched, planArrivals, runCrmStageResults, syncWatchedStages,
  MAX_WATCHED_STAGES, type CrmStageResults,
} from "../crmstageresults";
import type { ChangedLead } from "../leadsquared";

const phone = (n: number) => `98765${String(n).padStart(5, "0")}`;
const lead = (n: number, at: number, raw?: string) => ({ ev: { phone: raw ?? `91${phone(n)}` }, modifiedAt: at }) as unknown as ChangedLead;

beforeEach(() => {
  h.seen.clear(); h.events.length = 0; h.setting = {}; h.pages.clear(); h.changed = []; h.stageReads = 0; h.tenant = "t-1";
});

describe("stage events", () => {
  it("names a stage's result event safely, with spaces as _", () => {
    expect(stageEventKey("Paid")).toBe("crm_stage:Paid");
    expect(stageEventKey("Not Reachable")).toBe("crm_stage:Not_Reachable");
    expect(stageEventKey(" Won / Closed ")).toBe("crm_stage:Won_Closed");
    expect(/^[A-Za-z0-9_.:-]{1,100}$/.test(stageEventKey("x".repeat(300)))).toBe(true);
  });

  it("finds the stages counted by any template or broadcast, by the CRM's own names", () => {
    const templates = { invite: [{ event: "crm_stage:Paid", label: "Paid" }, { event: "registered", label: "Signed up" }] };
    const broadcasts = { "c-1": [{ event: "crm_stage:Not_Reachable", label: "x" }, { event: "crm_stage:Gone", label: "y" }] };
    expect(stagesInUse(templates, broadcasts, ["Paid", "Not Reachable"])).toEqual(["Paid", "Not Reachable"]);
  });

  it("keeps progress for kept stages, starts new ones learning, drops unused ones", () => {
    const cur: CrmStageResults = { stages: [
      { stage: "Paid", addedAt: "2026-12-01T00:00:00.000Z", seed: null, readyAt: "2026-12-01T00:10:00.000Z", watermark: "2026-12-10T00:00:00.000Z" },
      { stage: "Old", addedAt: "2026-12-01T00:00:00.000Z", seed: null, readyAt: "2026-12-01T00:10:00.000Z", watermark: null },
    ] };
    const { next, added, removed } = nextWatched(cur, ["Paid", "Won"], "2026-12-17T00:00:00.000Z");
    expect(added).toEqual(["Won"]);
    expect(removed).toEqual(["Old"]);
    expect(next.stages[0].watermark).toBe("2026-12-10T00:00:00.000Z");
    expect(next.stages[1]).toMatchObject({ stage: "Won", readyAt: null, seed: { page: 1 } });
  });

  it("reads a broken or oversized setting safely", () => {
    expect(parseCrmStageResults(null).stages).toEqual([]);
    expect(parseCrmStageResults({ stages: [{ stage: "" }, { stage: "A", seed: { page: 0 } }, "junk"] }).stages).toMatchObject([{ stage: "A", seed: null }]);
    const many = { stages: Array.from({ length: 9 }, (_, i) => ({ stage: `S${i}` })) };
    expect(parseCrmStageResults(many).stages).toHaveLength(MAX_WATCHED_STAGES);
  });
});

describe("planArrivals", () => {
  it("drops known people before the cap, so re-reads can never stall the watermark", () => {
    const changed = [lead(1, 10), lead(2, 20), lead(3, 30), lead(4, 40)];
    const seen = new Set([phone(1), phone(2), phone(3)]);
    const r = planArrivals(changed, seen, 5, 999, 1);
    expect(r.arrivals).toEqual([{ phone10: phone(4), at: 40 }]);
    expect(r.watermark).toBe(40);
  });

  it("over the cap, stops the watermark at the last one counted", () => {
    const r = planArrivals([lead(1, 10), lead(2, 20), lead(3, 30)], new Set(), 5, 999, 2);
    expect(r.arrivals.map(a => a.at)).toEqual([10, 20]);
    expect(r.watermark).toBe(20);
  });

  it("a quiet pass moves the watermark to now; one person on two records counts once", () => {
    expect(planArrivals([], new Set(), 5, 999).watermark).toBe(999);
    const r = planArrivals([lead(7, 10), lead(7, 12, phone(7))], new Set(), 5, 999);
    expect(r.arrivals).toHaveLength(1);
  });
});

describe("runCrmStageResults", () => {
  const T0 = Date.parse("2026-12-17T10:00:00.000Z");

  it("does nothing without a business in context (never 'the company')", async () => {
    h.setting = { stages: [{ stage: "Paid", addedAt: new Date(T0).toISOString(), seed: { page: 1, startedAt: new Date(T0).toISOString() }, readyAt: null, watermark: null }] };
    h.tenant = null;
    expect(await runCrmStageResults()).toMatchObject({ ran: false, reason: "no business in context" });
  });

  it("learns who is already on the stage first, counting nobody — then counts only real arrivals", async () => {
    const start = new Date(T0).toISOString();
    h.setting = { stages: [{ stage: "Paid", addedAt: start, seed: { page: 1, startedAt: start }, readyAt: null, watermark: null }] };
    h.pages.set(1, { phones: [phone(1), phone(2)], rows: 1000 });
    h.pages.set(2, { phones: [phone(3)], rows: 1 });
    h.changed = [lead(4, T0 + 1000)];             // changed while the pages were read: treated as already on it

    const first = await runCrmStageResults({ now: new Date(T0 + 60_000) });
    expect(first.stages?.[0].step).toBe("learned");
    expect(h.events).toHaveLength(0);
    expect([...h.seen].sort()).toEqual([1, 2, 3, 4].map(n => `Paid|${phone(n)}`));
    const after = parseCrmStageResults(h.setting).stages[0];
    expect(after.readyAt).not.toBeNull();
    expect(after.seed).toBeNull();

    // A bulk edit touches everyone already on Paid, plus one genuine arrival.
    h.changed = [lead(1, T0 + 120_000), lead(2, T0 + 120_000), lead(3, T0 + 120_000), lead(9, T0 + 130_000)];
    const second = await runCrmStageResults({ now: new Date(T0 + 180_000) });
    expect(second.stages?.[0]).toMatchObject({ step: "counted", counted: 1 });
    expect(h.events).toEqual([expect.objectContaining({
      tenant_id: "t-1", phone10: phone(9), event: "crm_stage:Paid", origin: "crm", source: null,
      occurred_at: new Date(T0 + 130_000).toISOString(),
    })]);

    // Seen again later (left and came back, or just edited): never counted twice.
    h.changed = [lead(9, T0 + 400_000)];
    const third = await runCrmStageResults({ now: new Date(T0 + 500_000) });
    expect(third.stages?.[0].counted).toBe(0);
    expect(h.events).toHaveLength(1);
  });

  it("a big stage is learned a few pages per pass, not all at once", async () => {
    const start = new Date(T0).toISOString();
    h.setting = { stages: [{ stage: "Paid", addedAt: start, seed: { page: 1, startedAt: start }, readyAt: null, watermark: null }] };
    for (let p = 1; p <= 10; p++) h.pages.set(p, { phones: [phone(p)], rows: 1000 });
    const r = await runCrmStageResults({ now: new Date(T0 + 60_000) });
    expect(r.stages?.[0].step).toBe("learning");
    const w = parseCrmStageResults(h.setting).stages[0];
    expect(w.readyAt).toBeNull();
    expect(w.seed?.page).toBe(5);
    expect(h.stageReads).toBe(0);
  });

  it("forgetting a stage deletes its list, so picking it again starts fresh", async () => {
    h.setting = { stages: [{ stage: "Paid", addedAt: new Date(T0).toISOString(), seed: null, readyAt: new Date(T0).toISOString(), watermark: null }] };
    h.seen.add(`Paid|${phone(1)}`);
    await syncWatchedStages({}, {}, ["Paid"]);
    expect(parseCrmStageResults(h.setting).stages).toEqual([]);
    expect(h.seen.size).toBe(0);
  });
});

describe("wiring", () => {
  const read = (p: string) => readFileSync(join(__dirname, "..", "..", "..", p), "utf8");

  it("migration 0139 creates the table with tenant isolation and allows origin 'crm'", () => {
    const sql = read("supabase/migrations/0139_crm_stage_results.sql");
    expect(sql).toMatch(/create table if not exists wa_crm_stage_seen/);
    expect(sql).toMatch(/primary key \(tenant_id, stage, phone10\)/);
    expect(sql).toMatch(/enable row level security/);
    expect(sql).toMatch(/origin in \('api', 'backfill', 'crm'\)/);
  });

  it("the cron runs it, gated like the other CRM reads, and person erase covers it", () => {
    const cron = read("src/app/api/cron/process-queue/route.ts");
    expect(cron).toMatch(/if \(can\("integrations"\)\) try \{ crmStageResults = await runCrmStageResults\(\)/);
    expect(read("src/lib/personerase.ts")).toMatch(/table: "wa_crm_stage_seen", column: "phone10", key: "last10"/);
  });

  it("the results route checks each picked stage is real and caps how many are counted", () => {
    const route = read("src/app/api/admin/campaign-results/route.ts");
    expect(route).toMatch(/crmStageResultsReady\(\)/);
    expect(route).toMatch(/inUse\.length > MAX_WATCHED_STAGES/);
    expect(route).toMatch(/requireAdmin\(\)/);
  });
});
