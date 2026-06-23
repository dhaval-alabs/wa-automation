import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("@/lib/supabase", () => ({ db: () => { throw new Error("db() should not be called in pure routing tests"); } }));

import { nextNode, matchOption, type FlowGraph, type FlowNode } from "@/lib/flowengine";

// Migration 0045 ships two flows; pull both $json$ graph blocks out of it.
const sql = readFileSync(join(process.cwd(), "supabase/migrations/0045_seed_analytixlabs_flows.sql"), "utf8");
const graphs: FlowGraph[] = [];
for (let i = sql.indexOf("$json$"); i !== -1; i = sql.indexOf("$json$", i + 6)) {
  const close = sql.indexOf("$json$", i + 6);
  graphs.push(JSON.parse(sql.slice(i + 6, close)));
  i = close;
}
const [ppc, genai] = graphs;

const TERMINAL = new Set(["handoff", "end"]);
const BRANCHING = new Set(["buttons", "list", "condition", "hours"]);

const mk = (g: FlowGraph) => {
  const byId = (id: string): FlowNode => {
    const n = g.nodes.find(x => x.id === id);
    if (!n) throw new Error(`no node ${id}`);
    return n;
  };
  return {
    g, byId,
    to: (from: string, handle?: string) => nextNode(g, from, handle)?.id,
    tap: (nodeId: string, text: string) => matchOption(byId(nodeId), text),
  };
};

// ── Generic structural integrity, applied to every seeded flow ───────────────
describe.each([["PPC", () => ppc], ["GenAI", () => genai]])("%s flow — structure", (_label, get) => {
  it("loads, has one start, unique ids", () => {
    const g = get();
    expect(g.nodes.length).toBeGreaterThan(0);
    expect(g.nodes.filter(n => n.type === "start")).toHaveLength(1);
    const ids = g.nodes.map(n => n.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("edges connect real nodes; linear nodes never dead-end", () => {
    const g = get();
    const ids = new Set(g.nodes.map(n => n.id));
    for (const e of g.edges) {
      expect(ids.has(e.source), `source ${e.source}`).toBe(true);
      expect(ids.has(e.target), `target ${e.target}`).toBe(true);
    }
    for (const n of g.nodes) {
      if (TERMINAL.has(n.type) || BRANCHING.has(n.type)) continue;
      expect(nextNode(g, n.id), `node ${n.id} dead-ends`).toBeDefined();
    }
  });

  it("every option routes; respects WhatsApp button/list limits", () => {
    const g = get();
    for (const n of g.nodes) {
      if (n.type === "buttons") {
        const b = (n.data.buttons as { id: string; title: string }[]);
        expect(b.length).toBeLessThanOrEqual(3);
        for (const o of b) {
          expect(o.title.length, `"${o.title}"`).toBeLessThanOrEqual(20);
          expect(nextNode(g, n.id, o.id), `${n.id} "${o.title}" routes`).toBeDefined();
        }
      }
      if (n.type === "list") {
        const r = (n.data.rows as { id: string; title: string }[]);
        expect(r.length).toBeLessThanOrEqual(10);
        for (const o of r) {
          expect(o.title.length, `"${o.title}"`).toBeLessThanOrEqual(24);
          expect(nextNode(g, n.id, o.id), `${n.id} "${o.title}" routes`).toBeDefined();
        }
      }
    }
  });
});

describe("PPC flow — qualification path", () => {
  const f = () => mk(ppc);
  it("runs welcome → 4 questions, converging each step", () => {
    const { to } = f();
    expect(to("start")).toBe("welcome");
    expect(to("welcome")).toBe("q1");
    for (const h of ["career_change", "start_career", "skill_upgrade"]) expect(to("q1", h)).toBe("q2");
    for (const h of ["certification", "short_term"]) expect(to("q2", h)).toBe("tagSemi");
    expect(to("tagSemi")).toBe("q3");
    for (const h of ["classroom", "online", "blended"]) expect(to("q3", h)).toBe("q4");
    for (const h of ["whatsapp", "email", "call"]) expect(to("q4", h)).toBe("tagQual");
  });

  it("tags Semi-Qualified after Q2 and New-Qualified after Q4", () => {
    const { byId } = f();
    expect(byId("tagSemi").type).toBe("tag");
    expect(byId("tagSemi").data.tag).toBe("semi_qualified");
    expect(byId("tagQual").data.tag).toBe("new_qualified");
  });

  it("routes a WhatsApp notify-preference to an agent, others to a thank-you", () => {
    const { to, byId } = f();
    expect(to("tagQual")).toBe("notifyCond");
    const cond = byId("notifyCond");
    expect(cond.type).toBe("condition");
    expect(cond.data.attribute).toBe("notify_pref");
    expect(cond.data.value).toBe("WhatsApp");
    expect(to("notifyCond", "yes")).toBe("handoff");
    expect(to("notifyCond", "no")).toBe("thankYou");
    expect(byId("handoff").type).toBe("handoff");
    expect(to("thankYou")).toBe("end");
  });

  it("captures every answer for the CRM", () => {
    const { byId } = f();
    expect(byId("q1").data.saveAs).toBe("career_goal");
    expect(byId("q2").data.saveAs).toBe("program_type");
    expect(byId("q3").data.saveAs).toBe("learning_mode");
    expect(byId("q4").data.saveAs).toBe("notify_pref");
  });
});

describe("GenAI flow — 4-question qualifier", () => {
  const f = () => mk(genai);
  it("runs welcome → Q1 → Q2 → Q3 → Q4 → handoff, every option converging", () => {
    const { to } = f();
    expect(to("start")).toBe("welcome");
    expect(to("welcome")).toBe("q1");
    for (const h of ["transition", "upskill", "fresher", "business", "curiosity"]) expect(to("q1", h)).toBe("q2");
    for (const h of ["beginner", "early", "mid", "senior", "founder"]) expect(to("q2", h)).toBe("q3");
    for (const h of ["enroll", "considering", "guidance", "researching"]) expect(to("q3", h)).toBe("q4");
    for (const h of ["automation", "analytics", "chatbots", "creative", "other"]) expect(to("q4", h)).toBe("handoff");
  });

  it("ends in a human handoff and captures all four answers", () => {
    const { byId } = f();
    expect(byId("handoff").type).toBe("handoff");
    expect(byId("q1").data.saveAs).toBe("goal");
    expect(byId("q2").data.saveAs).toBe("experience");
    expect(byId("q3").data.saveAs).toBe("intent");
    expect(byId("q4").data.saveAs).toBe("focus");
  });

  it("resolves a typed answer by its label", () => {
    const { tap } = f();
    expect(tap("q1", "Career Transition")).toBe("transition");
    expect(tap("q3", "Ready to Enroll Now")).toBe("enroll");
  });
});

describe("migration 0045 metadata", () => {
  it("seeds two inactive WhatsApp flows", () => {
    expect(graphs).toHaveLength(2);
    expect(sql).toMatch(/'AnalytixLabs — PPC Post-Form Qualifier'/);
    expect(sql).toMatch(/'AnalytixLabs — GenAI Masterclass Form'/);
    expect((sql.match(/false,/g) ?? []).length).toBe(2);   // both inactive
  });
});
