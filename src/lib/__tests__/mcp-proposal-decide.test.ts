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
  const o: Record<string, unknown> = {};
  o.from = () => o;
  o.select = () => o;
  o.eq = () => o;
  o.update = (p: Record<string, unknown>) => { h.patched = p; return o; };
  o.maybeSingle = async () => ({ data: h.row, error: null });
  o.single = async () => ({ data: h.row, error: null });
  o.then = (res: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(res);
  return { db: () => o };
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
