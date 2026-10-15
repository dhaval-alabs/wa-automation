// Deciding a proposal.
//
// This is the only place the gated actions can actually happen, so its
// refusals are the gate. Three of them matter:
//
//   · an EXPIRED proposal describes an audience that has moved on
//   · a proposal DECIDED ONCE cannot be decided again — a double-click or a
//     re-opened tab must not send twice
//   · the audience is recounted at dispatch, never read from the preview,
//     because the preview is what the agent saw yesterday
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  patched: null as Record<string, unknown> | null,
}));

vi.mock("../supabase", () => {
  // Close enough to the real client to show a race. A conditional update
  // (.is("decided_at", null)) matches only while the row is undecided, so
  // the second concurrent caller gets zero rows back.
  const chain = () => {
    const st: { patch: Record<string, unknown> | null; conditional: boolean } = { patch: null, conditional: false };
    const run = () => {
      if (!st.patch) return { data: h.row, error: null };
      if (st.conditional && h.row?.decided_at) return { data: [], error: null };
      if (h.row) { Object.assign(h.row, st.patch); h.patched = st.patch; }
      return { data: h.row ? [{ id: h.row.id }] : [], error: null };
    };
    const o: Record<string, unknown> = {};
    o.from = () => o;
    o.select = () => o;
    o.eq = () => o;
    o.is = () => { st.conditional = true; return o; };
    o.update = (patch: Record<string, unknown>) => { st.patch = patch; return o; };
    o.maybeSingle = async () => ({ data: h.row, error: null });
    o.single = async () => ({ data: h.row, error: null });
    o.then = (res: (v: unknown) => unknown) => Promise.resolve(run()).then(res);
    return o;
  };
  return { db: () => chain() };
});

const { loadProposal, decideProposal } = await import("../mcp/proposals");

const FRESH = () => ({
  id: "p1", tool: "broadcasts_create", args: { template: "x" }, preview: { audience: 10 },
  proposed_by: "mb_live_abcd", created_at: new Date().toISOString(),
  expires_at: new Date(Date.now() + 3600_000).toISOString(),
  decided_at: null, outcome: null,
});

beforeEach(() => { h.row = FRESH(); h.patched = null; });

describe("loadProposal", () => {
  it("reports an expired proposal as expired", async () => {
    h.row = { ...FRESH(), expires_at: new Date(Date.now() - 1000).toISOString() };
    const p = await loadProposal("p1");
    expect(p?.expired).toBe(true);
  });

  it("reports a fresh one as actionable", async () => {
    const p = await loadProposal("p1");
    expect(p?.expired).toBe(false);
    expect(p?.decided).toBe(false);
  });

  it("reports an already-decided one", async () => {
    h.row = { ...FRESH(), decided_at: new Date().toISOString(), outcome: "dispatched" };
    const p = await loadProposal("p1");
    expect(p?.decided).toBe(true);
  });
});

describe("decideProposal", () => {
  it("refuses an expired proposal", async () => {
    h.row = { ...FRESH(), expires_at: new Date(Date.now() - 1000).toISOString() };
    const r = await decideProposal("p1", "dispatched", "me@x.test");
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/expired/i);
    expect(h.patched, "an expired proposal must not be marked decided").toBe(null);
  });

  it("refuses one that was already decided", async () => {
    h.row = { ...FRESH(), decided_at: new Date().toISOString(), outcome: "dispatched" };
    const r = await decideProposal("p1", "dispatched", "me@x.test");
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/already/i);
    expect(h.patched).toBe(null);
  });

  it("records who decided and when", async () => {
    const r = await decideProposal("p1", "declined", "me@x.test");
    expect(r.ok).toBe(true);
    expect(h.patched!.outcome).toBe("declined");
    expect(h.patched!.decided_by).toBe("me@x.test");
    expect(h.patched!.decided_at).toBeTruthy();
  });

  it("refuses a proposal that does not exist", async () => {
    h.row = null;
    const r = await decideProposal("nope", "dispatched", "me@x.test");
    expect(r.ok).toBe(false);
  });
});

// QA #2 — decideProposal was a read-then-write claim: SELECT, check
// `decided`, then UPDATE with no conditional WHERE. Three concurrent
// dispatches all read "not decided" and all won, so runBroadcast ran three
// times against the same audience. A double-click does it.
//
// This is the same non-atomic claim that re-sent 1,739 duplicate templates,
// and the repo already has the right shape in store.ts claimReply: put the
// condition in the UPDATE and let Postgres arbitrate.
describe("deciding is a claim, not a check-then-write", () => {
  it("only ONE of three concurrent dispatches wins", async () => {
    const rs = await Promise.all([
      decideProposal("p1", "dispatched", "a@t"),
      decideProposal("p1", "dispatched", "b@t"),
      decideProposal("p1", "dispatched", "c@t"),
    ]);
    expect(rs.filter(r => r.ok).length, "more than one caller was told to send").toBe(1);
  });

  it("the losers are told why", async () => {
    const rs = await Promise.all([
      decideProposal("p1", "dispatched", "a@t"),
      decideProposal("p1", "dispatched", "b@t"),
    ]);
    const lost = rs.find(r => !r.ok)!;
    expect(lost.reason).toMatch(/already/i);
  });
});
