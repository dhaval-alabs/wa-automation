// A chat's bot comes back on after the team has gone quiet, answers only, and
// never starts a conversation by itself. Numbers and ids are synthetic.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  rows: [] as Record<string, unknown>[],
  updates: [] as { patch: Record<string, unknown>; filters: [string, string, unknown][] }[],
  reads: [] as [string, string, unknown][][],
  channels: [] as { id: string; mode: string }[],
  error: null as { message: string } | null,
}));

vi.mock("../supabase", () => {
  const from = () => {
    const filters: [string, string, unknown][] = [];
    let patch: Record<string, unknown> | null = null;
    let head = false;
    const q: Record<string, unknown> = {
      select: (_c: string, o?: { head?: boolean }) => { head = !!o?.head; return q; },
      eq: (k: string, v: unknown) => { filters.push(["eq", k, v]); return q; },
      lte: (k: string, v: unknown) => { filters.push(["lte", k, v]); return q; },
      in: (k: string, v: unknown) => { filters.push(["in", k, v]); return q; },
      or: (v: string) => { filters.push(["or", "", v]); return q; },
      order: () => q, limit: () => q,
      update: (p: Record<string, unknown>) => { patch = p; return q; },
      then: (ok: (x: unknown) => unknown) => {
        if (h.error) return Promise.resolve(ok({ data: null, error: h.error, count: null }));
        if (patch) { h.updates.push({ patch, filters: [...filters] }); return Promise.resolve(ok({ data: h.rows.map(r => ({ id: r.id, phone: r.phone })), error: null })); }
        if (head) return Promise.resolve(ok({ count: 7, error: null }));
        h.reads.push([...filters]);
        return Promise.resolve(ok({ data: h.rows, error: null }));
      },
    };
    return q;
  };
  return { db: () => ({ from }), serviceDb: () => ({ from }) };
});
vi.mock("../store", () => ({
  getSetting: async (k: string, d: unknown) => (k in h.settings ? h.settings[k] : d),
  setSetting: async (k: string, v: unknown) => { h.settings[k] = v; },
}));
// The real noAutomation, so the test checks the same rule the sweep uses.
vi.mock("../channels", async (orig) => ({ ...(await orig<typeof import("../channels")>()), listChannels: async () => h.channels }));
vi.mock("../team", () => ({ logActivity: () => undefined }));

const br = await import("../botresume");
const NOW = Date.parse("2026-11-05T12:00:00Z");
const HOUR = 3_600_000;
const ago = (hrs: number) => new Date(NOW - hrs * HOUR).toISOString();

beforeEach(() => {
  h.settings = {}; h.rows = []; h.updates = []; h.reads = []; h.channels = []; h.error = null;
});

describe("the setting", () => {
  it("is on by default, after 12 hours", async () => {
    expect(await br.getBotResume()).toEqual({ enabled: true, afterHours: 12 });
  });
  it("keeps hours between 1 and 168, and junk or zero never means 'immediately'", () => {
    expect([0, -5, "abc", null, 3, 500].map(br.clampHours)).toEqual([12, 12, 12, 12, 3, 168]);
  });
  it("can be switched off", async () => {
    await br.setBotResume({ enabled: false, afterHours: 6 });
    expect(await br.getBotResume()).toEqual({ enabled: false, afterHours: 6 });
    expect(await br.drainBotResume(NOW)).toEqual({ resumed: 0, reason: "disabled" });
  });
});

describe("which chats come back on", () => {
  const cutoff = NOW - 12 * HOUR;
  const manual = new Set(["ch-personal"]);
  it("the bot has been off, and nothing was sent, for longer than the setting", () => {
    expect(br.isDue({ bot_off_at: ago(13), last_outbound_at: ago(20), channel_id: "ch-1" }, cutoff, manual)).toBe(true);
    expect(br.isDue({ bot_off_at: ago(13), last_outbound_at: null, channel_id: null }, cutoff, manual)).toBe(true);
  });
  it("not while the team is still replying, or the bot went off recently", () => {
    expect(br.isDue({ bot_off_at: ago(30), last_outbound_at: ago(2), channel_id: "ch-1" }, cutoff, manual)).toBe(false);
    expect(br.isDue({ bot_off_at: ago(3), last_outbound_at: ago(30), channel_id: "ch-1" }, cutoff, manual)).toBe(false);
  });
  it("never a personal (manual) number, and never a chat it can't date", () => {
    expect(br.isDue({ bot_off_at: ago(50), last_outbound_at: ago(50), channel_id: "ch-personal" }, cutoff, manual)).toBe(false);
    expect(br.isDue({ bot_off_at: null, last_outbound_at: ago(50), channel_id: "ch-1" }, cutoff, manual)).toBe(false);
  });
});

describe("a pass", () => {
  it("turns the bot back on only where it is still off, and marks it as resumed", async () => {
    h.rows = [{ id: "c1", phone: "910000000001", bot_off_at: ago(20), last_outbound_at: ago(20), channel_id: "ch-1" }];
    expect(await br.drainBotResume(NOW)).toEqual({ resumed: 1 });
    const u = h.updates[0];
    expect(u.patch).toMatchObject({ bot_enabled: true, bot_resumed_at: new Date(NOW).toISOString() });
    expect(u.filters).toContainEqual(["eq", "bot_enabled", false]);   // a person who turned it on meanwhile is not overwritten
  });

  it("filters personal numbers in the query, so they can't crowd out due chats", async () => {
    h.channels = [{ id: "ch-personal", mode: "manual" }, { id: "ch-1", mode: "full" }, { id: "ch-campaigns", mode: "broadcast" }];
    await br.drainBotResume(NOW);
    // A broadcast-only number is just as quiet as a personal one.
    expect(h.reads[0]).toContainEqual(["or", "", "channel_id.is.null,channel_id.not.in.(ch-personal,ch-campaigns)"]);
  });

  it("does nothing, without an error, before migration 0119", async () => {
    h.error = { message: "column bot_off_at does not exist" };
    expect(await br.drainBotResume(NOW)).toEqual({ resumed: 0, reason: "unavailable" });
    expect((await br.botResumeStatus(NOW)).available).toBe(false);
  });
});

describe("a resumed bot answers, it never starts anything", () => {
  it("is 'resumed and quiet' until the customer writes again", () => {
    expect(br.resumedQuiet({ bot_resumed_at: ago(1), last_inbound_at: ago(5) })).toBe(true);
    expect(br.resumedQuiet({ bot_resumed_at: ago(5), last_inbound_at: ago(1) })).toBe(false);
    expect(br.resumedQuiet({ bot_resumed_at: null, last_inbound_at: ago(1) })).toBe(false);
  });

  it("AI follow-ups and inactivity drips both skip such a chat", () => {
    const read = (p: string) => readFileSync(`${process.cwd()}/src/lib/${p}`, "utf8");
    expect(read("followups.ts")).toMatch(/if \(resumedQuiet\(r as/);
    expect(read("sequences.ts")).toMatch(/if \(resumedQuiet\(c as/);
  });

  it("a person taking over stamps when the bot went off, without risking the takeover itself", () => {
    const store = readFileSync(`${process.cwd()}/src/lib/store.ts`, "utf8");
    expect(store).toMatch(/update\(\{ bot_enabled: enabled \}\)\.eq\("id", id\);\n[\s\S]{0,400}enabled \? \{ bot_resumed_at: null \} : \{ bot_off_at: new Date\(\)\.toISOString\(\) \}[\s\S]{0,80}\.then\(\(\) => \{\}, \(\) => \{\}\)/);
  });

  it("runs in the cron and is changeable in Settings → Automatic messages", () => {
    expect(readFileSync(`${process.cwd()}/src/app/api/cron/process-queue/route.ts`, "utf8")).toMatch(/botResume = await drainBotResume\(\)/);
    const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
    const auto = page.slice(page.indexOf('{section === "automation" && (<>'), page.indexOf('{section === "replies" && (<>'));
    expect(auto).toContain("<BotResumeCard isAdmin={isAdmin} />");
  });
});
