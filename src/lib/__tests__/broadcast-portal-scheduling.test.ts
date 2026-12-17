// Everything the 28 Nov past-registrants broadcast needed, from the portal:
// a start time (IST), a daily pace, a skip rule, a way to stop it, and an
// opt-in recorded for a batch on a stated basis.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({
  created: [] as Record<string, unknown>[],
  started: 0,
  audience: [{ phone: "919000000001", fullName: "A" }, { phone: "919000000002", fullName: "B" }],
}));
vi.mock("../store", () => ({
  createCampaign: async (c: Record<string, unknown>) => { h.created.push(c); return { id: "c1", ...c }; },
  getCampaign: async () => null,
  recipientsForAudience: async () => h.audience,
}));
vi.mock("../whatsapp", () => ({ checkTemplateSendable: async () => ({ ok: true }) }));
vi.mock("../channels", () => ({ credsFor: async () => null, explicitDefaultChannel: async () => null }));
vi.mock("../campaign", () => ({
  startSend: async () => { h.started++; return { enqueued: 2, sentNow: 0, queuedRemaining: 2, status: "sending", failed: 0, skipped: 0, message: "queued", reason: null }; },
}));

const { runBroadcast } = await import("../broadcast");
const { istToIso, fmtIst, hh } = await import("../istime");
const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

beforeEach(() => { h.created = []; h.started = 0; });
const base = { mode: "audience" as const, audience: { mode: "tag" as const, tag: "masterclass" }, templateName: "invite", languageCode: "en" };

describe("start time, read as India time", () => {
  it("10:00 typed is 04:30 UTC, whatever the browser's zone", () => {
    expect(istToIso("2026-11-28T10:00")).toBe("2026-11-28T04:30:00.000Z");
    expect(istToIso("2026-11-28T00:15")).toBe("2026-11-27T18:45:00.000Z");
    expect(istToIso("")).toBeNull();
    expect(istToIso("28/11/2026 10:00")).toBeNull();
  });
  it("shown back in IST", () => {
    expect(fmtIst("2026-11-28T04:30:00.000Z")).toMatch(/28 Nov.*10:00\s*am/i);
    expect([hh(0), hh(10), hh(12), hh(20), hh(24)]).toEqual(["12 AM", "10 AM", "12 PM", "8 PM", "midnight"]);
  });
});

describe("the broadcast keeps its pace and skip rule", () => {
  it("a scheduled, paced broadcast is stored with both, and nothing is sent yet", async () => {
    const r = await runBroadcast({ ...base, scheduledFor: "2099-01-01T04:30:00.000Z",
      pacing: { perDay: 2000, windowStartHour: 10, windowEndHour: 20 },
      skipWhen: { key: "mc_session", value: "W014", label: "already registered" } });
    expect(r.status).toBe("scheduled");
    expect(r.message).toMatch(/IST\.$/);
    expect(h.started).toBe(0);
    expect(h.created[0].status).toBe("scheduled");
    expect(h.created[0].audience).toEqual({ mode: "tag", tag: "masterclass",
      pacing: { perDay: 2000, windowStartHour: 10, windowEndHour: 20 },
      skipWhen: { key: "mc_session", value: "W014", label: "already registered" } });
  });
  it("a paced broadcast started now is paced too", async () => {
    await runBroadcast({ ...base, pacing: { perDay: 500 } });
    expect(h.created[0].audience).toMatchObject({ pacing: { perDay: 500, windowStartHour: 0, windowEndHour: 24 } });
    expect(h.started).toBe(1);
  });
  it("a pace or skip rule that does not read is refused, never dropped (it would go out all at once)", async () => {
    await expect(runBroadcast({ ...base, pacing: { perDay: 0 } })).rejects.toThrow(/perDay/);
    await expect(runBroadcast({ ...base, pacing: { perDay: 100, windowStartHour: 20, windowEndHour: 10 } })).rejects.toThrow(/window/);
    await expect(runBroadcast({ ...base, skipWhen: { key: "a->>b", value: "x" } })).rejects.toThrow(/skipWhen/);
    expect(h.created).toEqual([]);
  });
});

describe("the portal", () => {
  const page = read("src/app/admin/page.tsx");
  it("the composer sends the start time, pace and skip rule, and says Schedule when it is one", () => {
    expect(page).toContain("...(startIso ? { scheduledFor: startIso } : {}),");
    expect(page).toContain("pacing: { perDay: Number(perDay), windowStartHour: Number(winStart), windowEndHour: Number(winEnd) }");
    expect(page).toContain('skipWhen: { key: skipKey.trim(), value: skipValue.trim()');
    expect(page).toContain('confirmLabel: startIso ? "Schedule broadcast" : paceOn ? "Start broadcast" : "Send broadcast"');
    // Typed times are read in the business's own time zone (India unless it chose another).
    expect(page).toContain('import { localToIso, fmtIn, tzLabel, uaeMarketingHoursNote } from "@/lib/businesslocale";');
    expect(page).toContain("const startIso = startLater ? localToIso(startAt, bizTz) : null;");
  });
  it("History offers Stop on a scheduled or sending broadcast, behind a confirmation", () => {
    expect(page).toContain('(c.status === "scheduled" || c.status === "sending") && (');
    expect(page).toContain("/stop`, { method: \"POST\" }");
  });
  it("a batch's Record opt-in opens a pop-up, needs a reason, and is an admin action", () => {
    expect(page).toContain("<Modal open={!!consentBatch}");
    expect(page).toContain('action: "recordConsent", reason: consentReason.trim()');
    const route = read("src/app/api/admin/batches/[id]/route.ts");
    expect(route).toContain('if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can record opt-ins." }, { status: 403 });');
    expect(route).toContain("onlyMissing: true");
    expect(route).toContain("reason.length < 10");
  });
});
