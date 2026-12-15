import { describe, it, expect, vi, beforeEach } from "vitest";

// The daily digest: one email a morning to a workspace's admins, so the backlog
// is seen without anybody opening Analytics.
//
// It is OFF until switched on, goes to admins of THAT workspace only (another
// business's numbers must never reach the platform owner's inbox), and is
// stamped as sent before it is sent — a mail provider that keeps failing must
// cost one missed digest, not an email attempt every minute of the day.

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  users: [] as { email: string; role: string; active: boolean; tenantId: string }[],
  sent: [] as { to: string; subject: string }[],
  stampedBeforeSend: null as boolean | null,
}));

vi.mock("../store", () => ({
  getSetting: async (k: string, d: unknown) => (k in h.settings ? h.settings[k] : d),
  setSetting: async (k: string, v: unknown) => { h.settings[k] = v; },
}));
vi.mock("../team", () => ({ listUsers: async () => h.users }));
vi.mock("../mail", () => ({
  sendMail: async (m: { to: string; subject: string }) => {
    if (h.stampedBeforeSend === null) h.stampedBeforeSend = "daily_digest_last_day" in h.settings;
    h.sent.push(m); return { ok: true };
  },
  mailConfigured: () => true,
}));
vi.mock("../links", () => ({ siteUrl: () => "https://waba.example.in", usableOrigin: () => true }));
vi.mock("../llm", () => ({ generateExecutiveBrief: async () => { throw new Error("AI_BUSY"); } }));

const COMPANY = "00000000-0000-0000-0000-000000000001";
vi.mock("../tenantstore", () => ({ currentTenantId: () => null, callerTenantId: () => null }));

const NUMBERS = {
  day: "2026-10-21",
  waiting: { total: 970, oldestHours: 30, byOwner: [{ name: "PPC SM", count: 600 }, { name: "Organic", count: 370 }] },
  escalatedStale: 12,
  yesterday: { newLeads: 41, aiReplies: 230, escalations: 9, optOuts: 2, failedSends: 3 },
  inDrips: 88,
};
vi.mock("../digestdata", () => ({ gatherDigest: async () => NUMBERS }));

const { digestDue, renderDigest, drainDailyDigest } = await import("../digest");

// 10:00 IST on 22 Oct.
const MORNING = Date.parse("2026-10-22T04:30:00Z");
// 07:00 IST on 22 Oct — before the 09:00 send hour.
const EARLY = Date.parse("2026-10-22T01:30:00Z");

beforeEach(() => {
  h.settings = { daily_digest: { enabled: true, hour: 9 } };
  h.users = [
    { email: "admin@x.co", role: "admin", active: true, tenantId: COMPANY },
    { email: "member@x.co", role: "member", active: true, tenantId: COMPANY },
    { email: "gone@x.co", role: "admin", active: false, tenantId: COMPANY },
    // The company runs on the unconfined client, so listUsers() can return
    // another business's admin. They must never get the company's digest.
    { email: "other-business@y.co", role: "admin", active: true, tenantId: "t-other" },
  ];
  h.sent = []; h.stampedBeforeSend = null;
});

describe("digestDue", () => {
  it("is due once the business-day hour has passed and today has not been sent", () => {
    expect(digestDue({ enabled: true, hour: 9 }, "", MORNING)).toBe(true);
  });
  it("is not due before the hour, when off, or when today was already sent", () => {
    expect(digestDue({ enabled: true, hour: 9 }, "", EARLY)).toBe(false);
    expect(digestDue({ enabled: false, hour: 9 }, "", MORNING)).toBe(false);
    expect(digestDue({ enabled: true, hour: 9 }, "2026-10-22", MORNING)).toBe(false);
  });
  it("reads the day in India time, not the server's UTC", () => {
    // 23:30 UTC on 21 Oct is 05:00 IST on 22 Oct: a new business day, before 09:00.
    expect(digestDue({ enabled: true, hour: 9 }, "2026-10-21", Date.parse("2026-10-21T23:30:00Z"))).toBe(false);
  });
});

describe("renderDigest", () => {
  it("leads with the backlog and names the numbers it sits on", () => {
    const m = renderDigest(NUMBERS);
    expect(m.subject).toContain("970 waiting");
    expect(m.text).toContain("PPC SM: 600");
    expect(m.text).toContain("Organic: 370");
    expect(m.text).toContain("30h");
    expect(m.text).toContain("41 new leads");
    expect(m.text).toContain("12 escalated");
  });
  it("says a long wait in days", () => {
    const m = renderDigest({ ...NUMBERS, waiting: { ...NUMBERS.waiting, oldestHours: 2901 } });
    expect(m.text).toContain("121 days");
    expect(m.text).not.toContain("2901h");
  });
  it("adds the AI read only when there is one", () => {
    expect(renderDigest(NUMBERS).text).not.toContain("AI read");
    const t = renderDigest(NUMBERS, { headline: "Backlog is the story.", steps: [{ action: "Clear PPC SM", why: "600 waiting" }] }).text;
    expect(t).toContain("Backlog is the story.");
    expect(t).toContain("Clear PPC SM");
  });
});

describe("drainDailyDigest", () => {
  it("sends to this workspace's active admins only — never another business's — and survives the AI being down", async () => {
    const r = await drainDailyDigest({ now: MORNING });
    expect(r.sent).toBe(1);
    expect(h.sent.map(s => s.to)).toEqual(["admin@x.co"]);
  });

  it("is filed under the workspace it reports on, never under nobody", async () => {
    await drainDailyDigest({ now: MORNING });
    expect((h.sent[0] as { tenantId?: string }).tenantId).toBe(COMPANY);
  });

  it("stamps the day before sending, so a failing provider is not retried every minute", async () => {
    await drainDailyDigest({ now: MORNING });
    expect(h.stampedBeforeSend).toBe(true);
    expect(h.settings.daily_digest_last_day).toBe("2026-10-22");
    await drainDailyDigest({ now: MORNING + 60_000 });
    expect(h.sent).toHaveLength(1);
  });

  it("does nothing while switched off", async () => {
    h.settings = { daily_digest: { enabled: false, hour: 9 } };
    expect((await drainDailyDigest({ now: MORNING })).sent).toBe(0);
    expect(h.sent).toHaveLength(0);
  });

  it("sends now when forced, even off and outside the hour — the test button", async () => {
    h.settings = { daily_digest: { enabled: false, hour: 9 } };
    expect((await drainDailyDigest({ now: EARLY, force: true })).sent).toBe(1);
  });

  it("says so when there is nobody to send to", async () => {
    h.users = [{ email: "member@x.co", role: "member", active: true, tenantId: COMPANY }];
    const r = await drainDailyDigest({ now: MORNING });
    expect(r.sent).toBe(0);
    expect(r.reason).toMatch(/no admin/i);
  });
});
