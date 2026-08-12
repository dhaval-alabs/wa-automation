import { describe, it, expect, vi, beforeEach } from "vitest";

// Escalated chats pile up because nobody sets the status back once a handoff is
// dealt with. The monthly sweep resets ones abandoned 30+ days AND re-enables
// the bot — a status-only reset would drop them out of the Escalated queue while
// leaving the AI muted (a human reply turns the bot off), i.e. a chat nobody is
// watching and nothing is answering.
const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  resetCalls: [] as { days: number; limit: number }[],
  resetReturns: [] as { id: string; phone: string; name: string }[],
  resetThrows: null as Error | null,
  activity: [] as { action: string; detail: string }[],
}));

vi.mock("../store", () => ({
  getSetting: async (k: string, fallback: unknown) => (k in h.settings ? h.settings[k] : fallback),
  setSetting: async (k: string, v: unknown) => { h.settings[k] = v; },
  resetStaleEscalations: async (days: number, limit: number) => {
    h.resetCalls.push({ days, limit });
    if (h.resetThrows) throw h.resetThrows;
    return h.resetReturns;
  },
}));
vi.mock("../team", () => ({
  logActivity: (_actor: unknown, action: string, detail: string) => { h.activity.push({ action, detail }); },
}));

import { drainEscalationSweep, STALE_AFTER_DAYS } from "../escalations";

const DAY = 24 * 60 * 60_000;
const NOW = new Date("2026-08-06T09:00:00.000Z").getTime();

describe("monthly escalation sweep", () => {
  beforeEach(() => {
    h.settings = {};
    h.resetCalls = [];
    h.resetReturns = [];
    h.resetThrows = null;
    h.activity = [];
  });

  it("runs on a fresh install and asks for chats escalated 30+ days", async () => {
    h.resetReturns = [{ id: "c1", phone: "919876543210", name: "A" }];
    const r = await drainEscalationSweep(NOW);
    expect(r).toEqual({ ran: true, reset: 1 });
    expect(h.resetCalls[0].days).toBe(30);
    expect(STALE_AFTER_DAYS).toBe(30);
  });

  it("does NOT run again the next minute — this is monthly, not every tick", async () => {
    await drainEscalationSweep(NOW);
    h.resetCalls = [];
    const r = await drainEscalationSweep(NOW + 60_000);
    expect(r).toEqual({ ran: false, reset: 0 });
    expect(h.resetCalls).toHaveLength(0);   // never touched the database
  });

  it("stays quiet for 29 days, then runs on day 30", async () => {
    await drainEscalationSweep(NOW);
    expect((await drainEscalationSweep(NOW + 29 * DAY)).ran).toBe(false);
    expect((await drainEscalationSweep(NOW + 30 * DAY)).ran).toBe(true);
  });

  it("records an audit entry naming the affected numbers", async () => {
    h.resetReturns = [
      { id: "c1", phone: "919876543210", name: "A" },
      { id: "c2", phone: "919812345678", name: "B" },
    ];
    await drainEscalationSweep(NOW);
    expect(h.activity).toHaveLength(1);
    expect(h.activity[0].action).toBe("inbox.escalation_sweep");
    expect(h.activity[0].detail).toContain("reset 2 chat(s)");
    expect(h.activity[0].detail).toContain("bot re-enabled");
    expect(h.activity[0].detail).toContain("919876543210");
  });

  it("caps the audit detail so a big sweep can't write a wall of numbers", async () => {
    h.resetReturns = Array.from({ length: 25 }, (_, i) => ({ id: `c${i}`, phone: `9198765432${String(i).padStart(2, "0")}`, name: "" }));
    await drainEscalationSweep(NOW);
    expect(h.activity[0].detail).toContain("reset 25 chat(s)");
    expect(h.activity[0].detail).toContain("…");
    expect(h.activity[0].detail.match(/9198765432/g)).toHaveLength(10);
  });

  it("logs nothing when there was nothing stale to reset", async () => {
    const r = await drainEscalationSweep(NOW);
    expect(r).toEqual({ ran: true, reset: 0 });
    expect(h.activity).toHaveLength(0);
  });

  it("a failed sweep waits for the next window instead of retrying every minute", async () => {
    h.resetThrows = new Error("db down");
    await expect(drainEscalationSweep(NOW)).rejects.toThrow("db down");
    // The timestamp was stamped before the work, so the next tick is a no-op.
    h.resetThrows = null;
    h.resetCalls = [];
    expect((await drainEscalationSweep(NOW + 60_000)).ran).toBe(false);
    expect(h.resetCalls).toHaveLength(0);
  });
});
