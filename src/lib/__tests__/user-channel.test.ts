// Assigning a NUMBER to a team member (0075).
//
// 0073 said which team works a number. This says which PERSON works it — the
// thing the coexistence lines already implied (Pooja, Sabrish, Divesh and
// Abhishek are one counsellor's line each) but nothing recorded, so nothing
// could act on it.
//
// Numbers are added unassigned — connect, Add number and Embedded Signup never
// ask — and a member is attached afterwards. Both sides stay nullable: a shared
// line has no owner, and staff without a line of their own have no number.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  saved: [] as Record<string, unknown>[],
  rejectCols: [] as string[],   // columns this "database" does not have yet
}));

vi.mock("../supabase", () => ({
  db: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: h.row, error: null }) }) }),
      insert: (r: Record<string, unknown>) => ({ select: () => ({ single: () => run(r) }) }),
      update: (r: Record<string, unknown>) => ({ eq: () => ({ select: () => ({ single: () => run(r) }) }) }),
    }),
  }),
}));

function run(r: Record<string, unknown>) {
  const bad = h.rejectCols.find(c => c in r);
  if (bad) return Promise.resolve({ data: null, error: { code: "PGRST204", message: `column ${bad} does not exist` } });
  h.saved.push(r);
  return Promise.resolve({ data: { id: "u1", email: r.email, name: r.name, title: r.title ?? "", role: r.role, active: true, token_version: 0, team: r.team ?? null, channel_id: r.channel_id ?? null, created_at: "2026-09-03T00:00:00Z" }, error: null });
}

beforeEach(() => { vi.resetModules(); h.row = null; h.saved = []; h.rejectCols = []; });

const base = { email: "divesh@x.com", name: "Divesh", role: "member" as const, password: "pw" };

describe("attaching a number to a member", () => {
  it("stores the channel and reads it back", async () => {
    const { saveUser } = await import("../team");
    const u = await saveUser({ ...base, team: "sales", channelId: "ch-divesh" });
    expect(u.channelId).toBe("ch-divesh");
    expect(h.saved[0].channel_id).toBe("ch-divesh");
  });

  it("treats an empty selection as no number, not as the string ''", async () => {
    // The picker's "No number of their own" option submits "". Persisting that
    // would create a channel id that matches nothing and never resolves.
    const { saveUser } = await import("../team");
    const u = await saveUser({ ...base, channelId: "" });
    expect(u.channelId).toBeNull();
    expect(h.saved[0].channel_id).toBeNull();
  });

  it("leaves the number untouched when the caller doesn't mention it", async () => {
    // An older client, or a form that only edits the password, must not blank
    // somebody's line as a side effect.
    const { saveUser } = await import("../team");
    await saveUser({ ...base });
    expect("channel_id" in h.saved[0]).toBe(false);
  });
});

describe("deploying ahead of the migration", () => {
  it("still saves the member when channel_id doesn't exist yet", async () => {
    // The code ships before 0075 is applied. Failing the whole save would make
    // the team unmanageable; the number simply isn't recorded until then.
    const { saveUser } = await import("../team");
    h.rejectCols = ["channel_id"];
    const u = await saveUser({ ...base, team: "sales", channelId: "ch-divesh" });
    expect(u.email).toBe("divesh@x.com");
    expect(u.channelId).toBeNull();
    expect(h.saved[0].team).toBe("sales");     // the older column still persisted
  });

  it("drops team as well when neither column exists", async () => {
    const { saveUser } = await import("../team");
    h.rejectCols = ["channel_id", "team"];
    const u = await saveUser({ ...base, team: "sales", channelId: "ch-divesh" });
    expect(u.email).toBe("divesh@x.com");
    expect(h.saved[0].role).toBe("member");    // the member itself still saved
  });
});
