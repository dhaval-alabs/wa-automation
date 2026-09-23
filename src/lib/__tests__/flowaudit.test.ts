// The failure this exists to catch, taken from the one that actually happened.
//
// The live AnalytixLabs chatbot routed closed-hours traffic to a message that
// ends "Let's continue! 👇" and then nowhere. The engine ends the session and
// reports the message as handled, so the AI stays quiet as well: from 7pm to
// 10am every visitor was greeted, told the team was offline, and then ignored.
// No error, no log, a conversation row identical to a healthy one.
//
// The seeded graph in 0044 does NOT have that shape — closed hours flow into
// the same capture chain as open hours, and analytixlabsflow.test.ts asserts
// it. The drift happened in the portal, in the database, where no test looks.
// So what is tested here is the check that reads the LIVE graphs.
import { describe, it, expect, vi, beforeEach } from "vitest";

const listFlows = vi.fn();
vi.mock("../flowengine", () => ({ listFlows: () => listFlows() }));

import { silentDrops, auditActiveFlows, describeDrops } from "../flowaudit";

type N = { id: string; type: string; position: { x: number; y: number }; data: Record<string, unknown> };
const n = (id: string, type: string, data: Record<string, unknown> = {}): N => ({ id, type, position: { x: 0, y: 0 }, data });
const e = (source: string, target: string, sourceHandle: string | null = null) => ({ id: `${source}-${target}-${sourceHandle ?? ""}`, source, target, sourceHandle });

// The live graph's shape, trimmed to the part that matters.
const LIVE = {
  nodes: [
    n("start", "start"),
    n("hours", "hours", { start: 10, end: 19 }),
    n("offline", "message", { text: "⏰ Our team is currently offline.\n\nOur working hours are 10:00 AM – 6:30 PM (Mon–Sat).\n\nLet's continue! 👇" }),
    n("capture", "waform", { text: "Welcome to AnalytixLabs!" }),
    n("thanks", "message", { text: "Thank you for completing the form!" }),
    n("menu", "list", { text: "How can we assist you today?" }),
    n("handoff", "handoff", { text: "Connecting you with a counselor" }),
  ],
  edges: [
    e("start", "hours"),
    e("hours", "capture", "open"),
    e("hours", "offline", "closed"),
    // no edge out of "offline" — this is the bug
    e("capture", "thanks"),
    e("thanks", "menu"),
    e("menu", "handoff", "counselor"),
  ],
};

beforeEach(() => { listFlows.mockReset(); });

describe("silent drops", () => {
  it("catches the after-hours branch that says something and then stops", () => {
    const drops = silentDrops(LIVE);
    expect(drops).toHaveLength(1);
    expect(drops[0].nodeId).toBe("offline");
    expect(drops[0].nodeType).toBe("message");
    // The preview is what makes the finding recognisable to whoever wrote it.
    expect(drops[0].preview).toMatch(/currently offline/);
  });

  it("goes quiet once the branch is connected onward", () => {
    // The one-edge fix: closed hours continue into the same capture the open
    // branch uses. This is what 0044 shipped and what the portal lost.
    const fixed = { ...LIVE, edges: [...LIVE.edges, e("offline", "capture")] };
    expect(silentDrops(fixed)).toEqual([]);
  });

  it("does not flag a handoff or an end — those are supposed to be last", () => {
    const g = {
      nodes: [n("start", "start"), n("msg", "message", { text: "bye" }), n("end", "end")],
      edges: [e("start", "msg"), e("msg", "end")],
    };
    expect(silentDrops(g)).toEqual([]);
    expect(silentDrops(LIVE).map(d => d.nodeId)).not.toContain("handoff");
  });

  it("does not flag a dead-end under a menu — the engine returns to the menu", () => {
    // This is the distinction that keeps the check worth reading. A branch off
    // a list/buttons node that stops leaves the visitor with every other
    // option still working; one outside a menu ends the conversation.
    const g = {
      nodes: [n("start", "start"), n("menu", "list", {}), n("leaf", "message", { text: "here you go" })],
      edges: [e("start", "menu"), e("menu", "leaf", "opt")],
    };
    expect(silentDrops(g)).toEqual([]);
  });

  it("flags the same node when it is ALSO reachable without passing a menu", () => {
    // Being safe on one path does not make it safe on the other, and the
    // unsafe path is the one a visitor hits first.
    const g = {
      nodes: [n("start", "start"), n("gate", "condition", {}), n("menu", "list", {}), n("leaf", "message", { text: "stop" })],
      edges: [e("start", "gate"), e("gate", "leaf", "yes"), e("gate", "menu", "no"), e("menu", "leaf", "opt")],
    };
    expect(silentDrops(g).map(d => d.nodeId)).toEqual(["leaf"]);
  });

  it("finds it whichever path the walk happens to take first", () => {
    // Same graph, menu branch listed first. A visited-set keyed on the node
    // alone marks `leaf` safe on the menu path and never reconsiders it on the
    // path that actually strands people — and the edge order that decides
    // which happens is whatever the builder last dragged.
    const g = {
      nodes: [n("start", "start"), n("gate", "condition", {}), n("menu", "list", {}), n("leaf", "message", { text: "stop" })],
      edges: [e("start", "gate"), e("gate", "menu", "no"), e("menu", "leaf", "opt"), e("gate", "leaf", "yes")],
    };
    expect(silentDrops(g).map(d => d.nodeId)).toEqual(["leaf"]);
  });

  it("ignores nodes left lying on the canvas, unreachable from start", () => {
    // Clutter, not a defect. Reporting it would bury the real finding.
    const g = {
      nodes: [n("start", "start"), n("end", "end"), n("orphan", "message", { text: "forgotten draft" })],
      edges: [e("start", "end")],
    };
    expect(silentDrops(g)).toEqual([]);
  });

  it("terminates on a loop back to the menu", () => {
    const g = {
      nodes: [n("start", "start"), n("menu", "list", {}), n("a", "message", {})],
      edges: [e("start", "menu"), e("menu", "a", "x"), e("a", "menu")],
    };
    expect(silentDrops(g)).toEqual([]);
  });

  it("says nothing about a graph with no start node, or no graph at all", () => {
    expect(silentDrops({ nodes: [n("a", "message", {})], edges: [] })).toEqual([]);
    expect(silentDrops(null)).toEqual([]);
    expect(silentDrops(undefined)).toEqual([]);
  });
});

describe("auditing what is live", () => {
  it("reports active flows and skips drafts", async () => {
    // A half-built draft is MEANT to have loose ends. Flagging those is how a
    // check gets ignored.
    listFlows.mockResolvedValue([
      { id: "f1", name: "Main Chatbot", active: true, graph: LIVE },
      { id: "f2", name: "Half-built idea", active: false, graph: LIVE },
    ]);
    const audits = await auditActiveFlows();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ flowId: "f1", flowName: "Main Chatbot" });
    expect(audits[0].drops[0].nodeId).toBe("offline");
  });

  it("returns nothing when every active flow is clean", async () => {
    const fixed = { ...LIVE, edges: [...LIVE.edges, e("offline", "capture")] };
    listFlows.mockResolvedValue([{ id: "f1", name: "Main Chatbot", active: true, graph: fixed }]);
    expect(await auditActiveFlows()).toEqual([]);
  });

  it("describes the consequence, not the graph", async () => {
    // An operator can act on "the visitor is ignored". Nobody acts on
    // "out-degree 0".
    const text = describeDrops([{ flowId: "f1", flowName: "Main Chatbot", drops: silentDrops(LIVE) }]);
    expect(text).toMatch(/Main Chatbot/);
    expect(text).toMatch(/currently offline/);   // names the branch by its own words
    expect(text).toMatch(/ignored/);
    expect(text).toMatch(/lead/);
    expect(text).toMatch(/Handoff/);             // says how to fix it
  });
});
