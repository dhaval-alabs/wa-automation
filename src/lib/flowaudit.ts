// Where does a live flow drop somebody on the floor?
//
// The Flows tab promises that "anything a flow can't handle falls through to
// the AI assistant — never a dead-end". That is true of the cases the builder
// can see coming: an unconnected button returns to its menu, and a branch that
// sends NOTHING reports "not handled" so the channel's AI answers.
//
// It is not true of one shape, and that shape is easy to build by accident:
//
//   a branch that SENDS a message and then has nowhere to go.
//
// runFrom() ends the session and returns `sent`, which is true — something was
// said — so the conversation counts as handled, the AI stays quiet, and the
// visitor gets exactly one message followed by silence. For a "thanks, bye"
// node that is correct. For an after-hours notice ending "Let's continue 👇"
// it means the lead is lost, and nothing anywhere says so: no error, no log,
// a conversation row that looks like every other one.
//
// That is what happened to the AnalytixLabs main chatbot. Its seeded graph
// (0044) routed closed-hours → offline notice → the same capture chain as open
// hours, and a test still asserts that. The live graph, rebuilt in the portal,
// kept the notice and lost the edge out of it — so from 7pm to 10am every
// visitor was greeted, told the team was offline, and then ignored.
//
// A structural test over a migration file cannot catch that, because the flow
// people actually talk to lives in the database and is edited by hand. So this
// checks the live graphs instead.

import { listFlows, type FlowGraph } from "./flowengine";

// Nodes that are SUPPOSED to be the last thing in a branch. A handoff has
// parked the conversation with a human and an end node is an explicit finish;
// neither is a mistake.
// A "Book a slot" step finishes on its own too: it always says something last
// (the confirmation, or the no-times message and a hand-off to the team).
const TERMINAL = new Set(["handoff", "end", "book"]);

// Nodes the engine can fall back TO. When a branch dead-ends underneath one of
// these, runFrom() re-arms the menu instead of ending the session, so the
// visitor keeps every other option and is never stranded. Survivable, and not
// worth alarming anybody about.
const MENU = new Set(["buttons", "list"]);

export interface SilentDrop {
  nodeId: string;
  nodeType: string;
  // The first ~60 characters of what the visitor is told immediately before
  // the silence. Without it the finding is a node id nobody recognises.
  preview: string;
}

const preview = (data: Record<string, unknown> | undefined): string => {
  const raw = String(data?.text ?? data?.question ?? "").replace(/\s+/g, " ").trim();
  return raw.length > 60 ? `${raw.slice(0, 60)}…` : raw;
};

/**
 * Branches that leave a visitor in silence, reachable from the start node.
 *
 * Pure. Walks forward from `start` and reports every non-terminal node with no
 * outgoing edge that was NOT reached through a menu — because a dead-end under
 * a menu returns to the menu, and one outside a menu ends the conversation.
 *
 * Reachability matters: an orphaned node left lying on the canvas is clutter,
 * not a defect, and reporting it would bury the real finding.
 */
export function silentDrops(graph: FlowGraph | null | undefined): SilentDrop[] {
  const nodes = graph?.nodes ?? [];
  const edges = graph?.edges ?? [];
  const start = nodes.find(n => n.type === "start");
  if (!start) return [];

  const byId = new Map(nodes.map(n => [n.id, n]));
  const out = new Map<string, string[]>();
  for (const e of edges) {
    if (!out.has(e.source)) out.set(e.source, []);
    out.get(e.source)!.push(e.target);
  }

  const found = new Map<string, SilentDrop>();
  // Keyed on node AND on whether a menu is behind us: the same node can be
  // reached both ways, and only the menu-less arrival is a problem. Visiting
  // it once per state also terminates on the loops these graphs are full of.
  const seen = new Set<string>();

  const walk = (id: string, underMenu: boolean) => {
    const key = `${id}|${underMenu}`;
    if (seen.has(key)) return;
    seen.add(key);
    const node = byId.get(id);
    if (!node) return;                       // edge to a deleted node; not this check's business
    const next = out.get(id) ?? [];
    if (next.length === 0) {
      if (!TERMINAL.has(node.type) && !underMenu) {
        found.set(id, { nodeId: id, nodeType: node.type, preview: preview(node.data) });
      }
      return;
    }
    const deeper = underMenu || MENU.has(node.type);
    for (const t of next) walk(t, deeper);
  };

  walk(start.id, false);
  return [...found.values()];
}

export interface FlowAudit {
  flowId: string;
  flowName: string;
  drops: SilentDrop[];
}

/**
 * Every ACTIVE flow with a silent drop in it.
 *
 * Inactive flows are skipped on purpose — a half-built draft is meant to have
 * loose ends, and flagging those would train people to ignore this.
 */
export async function auditActiveFlows(): Promise<FlowAudit[]> {
  const flows = await listFlows();
  return flows
    .filter(f => f.active)
    .map(f => ({ flowId: f.id, flowName: f.name, drops: silentDrops(f.graph) }))
    .filter(f => f.drops.length > 0);
}

/**
 * How the finding reads on the health board.
 *
 * Says what the visitor experiences, not what the graph looks like: "told
 * something, then ignored" is the fact an operator can act on, where "node
 * offline has out-degree 0" is not.
 */
export function describeDrops(audits: FlowAudit[]): string {
  const where = audits
    .map(a => `${a.flowName} — ${a.drops.map(d => (d.preview ? `“${d.preview}”` : `${d.nodeId} [${d.nodeType}]`)).join("; ")}`)
    .join(" · ");
  const n = audits.reduce((sum, a) => sum + a.drops.length, 0);
  return `${n} branch(es) in ${audits.length} active flow(s) send a message and then stop, with no menu to fall back to. The visitor is told something and then ignored — the flow counts as handled, so the AI stays quiet too, and any lead there is lost. Connect the branch onward (or end it with a Handoff) in Flows: ${where}`;
}
