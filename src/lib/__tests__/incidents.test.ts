import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const h = vi.hoisted(() => ({ store: [] as unknown }));
vi.mock("../platformsettings", () => ({
  getPlatformSetting: async () => h.store,
  setPlatformSetting: async (_k: string, v: unknown) => { h.store = v; },
}));

const { dutiesFor, dutyClock, newIncident, businessNotice } = await import("../incidentrules");
const { startIncident, changeIncident, listIncidents } = await import("../incidents");

const HOUR = 3_600_000;
const NOW = new Date("2026-12-17T10:00:00.000Z");

describe("which authorities must be told", () => {
  it("CERT-In always; nothing else without personal data", () => {
    expect(dutiesFor(false, ["saudi"]).map(d => d.key)).toEqual(["certin"]);
  });
  it("with personal data: the businesses, then each region's regulator", () => {
    expect(dutiesFor(true, ["india", "saudi"]).map(d => d.key)).toEqual(["certin", "businesses", "dpb", "sdaia"]);
    expect(dutiesFor(true, ["uae", "oman", "bahrain", "qatar"]).map(d => d.key)).toEqual(["certin", "businesses", "uae", "oman", "bahrain", "qatar"]);
  });
});

describe("the clocks start when it was noticed", () => {
  const inc = { noticedAt: NOW.toISOString() };
  it("CERT-In is due 6 hours after, and shows overdue after that", () => {
    const d = { key: "certin", state: "pending" as const, at: null };
    expect(dutyClock(inc, d, NOW.getTime() + HOUR)).toMatchObject({ dueAt: "2026-12-17T16:00:00.000Z", status: "due", msLeft: 5 * HOUR });
    expect(dutyClock(inc, d, NOW.getTime() + 7 * HOUR).status).toBe("overdue");
  });
  it("72-hour regulators, the UAE by its Data Office's interim guidance", () => {
    expect(dutyClock(inc, { key: "sdaia", state: "pending", at: null }).dueAt).toBe("2026-12-20T10:00:00.000Z");
    expect(dutyClock(inc, { key: "uae", state: "pending", at: null }, NOW.getTime())).toMatchObject({ dueAt: "2026-12-20T10:00:00.000Z", status: "due" });
  });
  it("reported or not needed stops the clock", () => {
    expect(dutyClock(inc, { key: "certin", state: "reported", at: "x" }, NOW.getTime() + 99 * HOUR).status).toBe("done");
    expect(dutyClock(inc, { key: "dpb", state: "not_needed", at: "x" }, NOW.getTime() + 99 * HOUR).status).toBe("not_needed");
  });
});

describe("starting and updating", () => {
  it("needs a title; noticed time can be earlier but never in the future", () => {
    expect(newIncident({}, "o", NOW).ok).toBe(false);
    expect(newIncident({ title: "x", noticedAt: "2026-12-18T00:00:00.000Z" }, "o", NOW).ok).toBe(false);
    const r = newIncident({ title: "Leaked key", noticedAt: "2026-12-17T08:00:00.000Z", personalData: true, regions: ["saudi", "mars"] }, "o", NOW);
    expect(r.ok && r.value).toMatchObject({ noticedAt: "2026-12-17T08:00:00.000Z", regions: ["saudi"], closedAt: null });
  });

  it("marks, notes and closes, keeping a dated log; nothing is ever deleted", async () => {
    h.store = [];
    const r = newIncident({ title: "Test", personalData: true, regions: ["india"] }, "owner@x", NOW);
    if (!r.ok) throw new Error(r.error);
    await startIncident(r.value);
    await changeIncident(r.value.id, "owner@x", { kind: "duty", key: "certin", state: "reported" });
    await changeIncident(r.value.id, "owner@x", { kind: "note", text: "Rotated the key" });
    expect(await changeIncident(r.value.id, "owner@x", { kind: "duty", key: "nope", state: "reported" })).toMatch(/isn't part/);
    await changeIncident(r.value.id, "owner@x", { kind: "close" });
    const [saved] = await listIncidents();
    expect(saved.duties.find(d => d.key === "certin")?.state).toBe("reported");
    expect(saved.closedAt).not.toBeNull();
    expect(saved.log.map(l => l.text)).toEqual(["Incident started.", "CERT-In (India): reported.", "Rotated the key", "Incident closed."]);
  });

  it("the notice for businesses is a template with blanks, never invented facts", () => {
    const r = newIncident({ title: "Test" }, "o", NOW);
    if (!r.ok) throw new Error(r.error);
    const text = businessNotice(r.value);
    expect(text).toContain("Subject: Security incident notice: Test");
    expect(text).toContain("[describe it]");
  });
});

describe("wiring", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
  it("the route is owner-only and audits every change", () => {
    const src = read("src/app/api/owner/incidents/route.ts");
    expect(src.match(/if \(!\(await isPlatformOwner\(\)\)\)/g)?.length).toBe(2);
    expect(src).toContain('"incident.start"');
    expect(src).toContain('"incident.update"');
  });
  it("the screen imports only the pure rules, never the server store", () => {
    const page = read("src/app/admin/owner/incidents/page.tsx");
    expect(page).toContain('from "@/lib/incidentrules"');
    expect(page).not.toContain('from "@/lib/incidents"');
    expect(read("src/lib/incidentrules.ts")).not.toMatch(/^import /m);
  });
});
