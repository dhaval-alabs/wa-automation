import { describe, it, expect, vi, beforeEach } from "vitest";

// Escalated chats pile up because nobody sets the status back once a handoff is
// dealt with. The sweep resets long-abandoned ones AND re-enables the bot — a
// status-only reset would drop them out of the Escalated queue while leaving the
// AI muted (a human reply turns the bot off), i.e. a chat nobody is watching and
// nothing is answering.
//
// It is OFF by default: it changes conversation status in bulk, so it has to be
// an explicit decision made after previewing the blast radius.
const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  resetCalls: [] as { days: number; limit: number }[],
  resetReturns: [] as { id: string; phone: string; name: string }[],
  resetThrows: null as Error | null,
  staleCount: 0,
  activity: [] as { action: string; detail: string }[],
}));

vi.mock("../store", () => ({
  getSetting: async (k: string, fallback: unknown) => (k in h.settings ? h.settings[k] : fallback),
  setSetting: async (k: string, v: unknown) => { h.settings[k] = v; },
  countStaleEscalations: async () => h.staleCount,
  resetStaleEscalations: async (days: number, limit: number) => {
    h.resetCalls.push({ days, limit });
    if (h.resetThrows) throw h.resetThrows;
    return h.resetReturns;
  },
}));
vi.mock("../team", () => ({
  logActivity: (_a: unknown, action: string, detail: string) => { h.activity.push({ action, detail }); },
}));

import {
  drainEscalationSweep, getEscalationSweep, setEscalationSweep,
  escalationSweepStatus, ESCALATION_SWEEP_DEFAULTS,
} from "../escalations";

const DAY = 86_400_000;
const NOW = new Date("2026-08-06T09:00:00.000Z").getTime();
const enable = (patch: Record<string, unknown> = {}) => {
  h.settings.escalation_sweep = { enabled: true, staleAfterDays: 30, everyDays: 30, ...patch };
};

describe("escalation sweep — configuration", () => {
  beforeEach(() => { h.settings = {}; h.resetCalls = []; h.resetReturns = []; h.resetThrows = null; h.staleCount = 0; h.activity = []; });

  it("is OFF by default — a bulk status change must be opted into", async () => {
    expect((await getEscalationSweep()).enabled).toBe(false);
    expect(ESCALATION_SWEEP_DEFAULTS.enabled).toBe(false);
  });

  it("defaults to 30 days stale / every 30 days", async () => {
    const cfg = await getEscalationSweep();
    expect(cfg.staleAfterDays).toBe(30);
    expect(cfg.everyDays).toBe(30);
  });

  it("rejects a zero/negative staleness rather than clamping it to 1 day", async () => {
    // 0 would mean "reset anything escalated at all"; 1 is barely better. An
    // unusable value must fall back to the conservative default, not the floor.
    await setEscalationSweep({ enabled: true, staleAfterDays: 0, everyDays: -5 });
    const cfg = await getEscalationSweep();
    expect(cfg.staleAfterDays).toBe(30);
    expect(cfg.everyDays).toBe(30);
  });

  it("clamps an absurdly large interval (running too rarely is harmless)", async () => {
    await setEscalationSweep({ enabled: true, staleAfterDays: 9999, everyDays: 9999 });
    const cfg = await getEscalationSweep();
    expect(cfg.staleAfterDays).toBe(365);
    expect(cfg.everyDays).toBe(365);
  });

  it("falls back to defaults when a stored value is null or non-numeric", async () => {
    // Number(null) === 0, which IS finite — the trap this guards.
    h.settings.escalation_sweep = { enabled: true, staleAfterDays: "abc", everyDays: null };
    const cfg = await getEscalationSweep();
    expect(cfg.staleAfterDays).toBe(30);
    expect(cfg.everyDays).toBe(30);
  });
});

describe("escalation sweep — scheduling", () => {
  beforeEach(() => { h.settings = {}; h.resetCalls = []; h.resetReturns = []; h.resetThrows = null; h.staleCount = 0; h.activity = []; });

  it("does nothing at all while disabled — never touches the database", async () => {
    const r = await drainEscalationSweep({ now: NOW });
    expect(r).toEqual({ ran: false, reset: 0, reason: "disabled" });
    expect(h.resetCalls).toHaveLength(0);
  });

  it("runs when enabled, passing the configured staleness", async () => {
    enable({ staleAfterDays: 45 });
    h.resetReturns = [{ id: "c1", phone: "919876543210", name: "A" }];
    const r = await drainEscalationSweep({ now: NOW });
    expect(r).toEqual({ ran: true, reset: 1 });
    expect(h.resetCalls[0].days).toBe(45);
  });

  it("does not run again the next minute — this is periodic, not every tick", async () => {
    enable();
    await drainEscalationSweep({ now: NOW });
    h.resetCalls = [];
    expect(await drainEscalationSweep({ now: NOW + 60_000 })).toEqual({ ran: false, reset: 0, reason: "not_due" });
    expect(h.resetCalls).toHaveLength(0);
  });

  it("respects a custom interval", async () => {
    enable({ everyDays: 7 });
    await drainEscalationSweep({ now: NOW });
    expect((await drainEscalationSweep({ now: NOW + 6 * DAY })).ran).toBe(false);
    expect((await drainEscalationSweep({ now: NOW + 7 * DAY })).ran).toBe(true);
  });

  it("'Run now' overrides both the interval AND the off switch", async () => {
    // Disabled and just-run — a manual run is an explicit human action.
    h.settings.escalation_sweep_last_run = new Date(NOW).toISOString();
    h.resetReturns = [{ id: "c1", phone: "919876543210", name: "A" }];
    const r = await drainEscalationSweep({ now: NOW + 60_000, force: true });
    expect(r).toEqual({ ran: true, reset: 1 });
  });

  it("a failed sweep waits for the next window instead of retrying every minute", async () => {
    enable();
    h.resetThrows = new Error("db down");
    await expect(drainEscalationSweep({ now: NOW })).rejects.toThrow("db down");
    h.resetThrows = null; h.resetCalls = [];
    expect((await drainEscalationSweep({ now: NOW + 60_000 })).ran).toBe(false);
    expect(h.resetCalls).toHaveLength(0);
  });
});

describe("escalation sweep — audit + status", () => {
  beforeEach(() => { h.settings = {}; h.resetCalls = []; h.resetReturns = []; h.resetThrows = null; h.staleCount = 0; h.activity = []; });

  it("records what it changed, naming the numbers", async () => {
    enable();
    h.resetReturns = [{ id: "c1", phone: "919876543210", name: "A" }, { id: "c2", phone: "919812345678", name: "B" }];
    await drainEscalationSweep({ now: NOW });
    expect(h.activity[0].action).toBe("inbox.escalation_sweep");
    expect(h.activity[0].detail).toContain("reset 2 chat(s)");
    expect(h.activity[0].detail).toContain("bot re-enabled");
    expect(h.activity[0].detail).toContain("919876543210");
  });

  it("marks a manual run in the audit trail", async () => {
    h.resetReturns = [{ id: "c1", phone: "919876543210", name: "A" }];
    await drainEscalationSweep({ now: NOW, force: true });
    expect(h.activity[0].detail).toContain("[manual run]");
  });

  it("caps the audit detail so a big sweep can't write a wall of numbers", async () => {
    enable();
    h.resetReturns = Array.from({ length: 25 }, (_, i) => ({ id: `c${i}`, phone: `9198765432${String(i).padStart(2, "0")}`, name: "" }));
    await drainEscalationSweep({ now: NOW });
    expect(h.activity[0].detail).toContain("…");
    expect(h.activity[0].detail.match(/9198765432/g)).toHaveLength(10);
  });

  it("logs nothing when there was nothing stale to reset", async () => {
    enable();
    expect(await drainEscalationSweep({ now: NOW })).toEqual({ ran: true, reset: 0 });
    expect(h.activity).toHaveLength(0);
  });

  it("status reports the dry-run count so enabling it is an informed choice", async () => {
    enable();
    h.staleCount = 42;
    const st = await escalationSweepStatus();
    expect(st.dueNow).toBe(42);
    expect(st.enabled).toBe(true);
    expect(st.lastRunAt).toBeNull();
    expect(st.nextRunAt).toBeNull();
  });

  it("status projects the next run from the last one", async () => {
    enable({ everyDays: 10 });
    await drainEscalationSweep({ now: NOW });
    const st = await escalationSweepStatus();
    expect(st.lastResetCount).toBe(0);
    expect(new Date(st.nextRunAt!).getTime()).toBe(NOW + 10 * DAY);
  });
});
