import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// flowengine pulls in supabase via store/whatsapp; the pure routing helpers we
// use here never touch it, so stub the heaviest leaf to keep the import cheap.
vi.mock("@/lib/supabase", () => ({ db: () => { throw new Error("db() should not be called in pure routing tests"); } }));

import { nextNode, matchOption, optionLabel, type FlowGraph, type FlowNode } from "@/lib/flowengine";

// ── Load the seeded graph straight from the migration that ships it ──────────
const sql = readFileSync(join(process.cwd(), "supabase/migrations/0044_seed_analytixlabs_flow.sql"), "utf8");
const open = sql.indexOf("$json$");
const close = sql.indexOf("$json$", open + 6);
const graph: FlowGraph = JSON.parse(sql.slice(open + 6, close));

const byId = (id: string): FlowNode => {
  const n = graph.nodes.find(x => x.id === id);
  if (!n) throw new Error(`no node ${id}`);
  return n;
};
const to = (from: string, handle?: string) => nextNode(graph, from, handle)?.id;
const tap = (nodeId: string, text: string) => matchOption(byId(nodeId), text);

const TERMINAL = new Set(["handoff", "end"]);
const BRANCHING = new Set(["buttons", "list", "condition", "hours"]);

describe("AnalytixLabs seed flow — structure", () => {
  it("ships exactly one start node and unique ids", () => {
    expect(graph.nodes.filter(n => n.type === "start")).toHaveLength(1);
    const ids = graph.nodes.map(n => n.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("every edge connects two real nodes", () => {
    const ids = new Set(graph.nodes.map(n => n.id));
    for (const e of graph.edges) {
      expect(ids.has(e.source), `edge source ${e.source}`).toBe(true);
      expect(ids.has(e.target), `edge target ${e.target}`).toBe(true);
    }
  });

  it("every non-terminal linear node has a default continuation", () => {
    for (const n of graph.nodes) {
      if (TERMINAL.has(n.type) || BRANCHING.has(n.type)) continue;
      expect(nextNode(graph, n.id), `node ${n.id} dead-ends`).toBeDefined();
    }
  });

  it("every menu/button option routes somewhere", () => {
    for (const n of graph.nodes) {
      if (n.type !== "buttons" && n.type !== "list") continue;
      const opts = (n.type === "buttons" ? n.data.buttons : n.data.rows) as { id: string; title: string }[];
      expect(opts.length, `${n.id} has options`).toBeGreaterThan(0);
      for (const o of opts) {
        expect(nextNode(graph, n.id, o.id), `${n.id} option "${o.title}" routes`).toBeDefined();
      }
    }
  });

  it("WhatsApp limits: ≤3 buttons (≤20 chars), ≤10 list rows (≤24 chars)", () => {
    for (const n of graph.nodes) {
      if (n.type === "buttons") {
        const b = n.data.buttons as { title: string }[];
        expect(b.length, `${n.id} button count`).toBeLessThanOrEqual(3);
        for (const x of b) expect(x.title.length, `${n.id} "${x.title}"`).toBeLessThanOrEqual(20);
      }
      if (n.type === "list") {
        const r = n.data.rows as { title: string }[];
        expect(r.length, `${n.id} row count`).toBeLessThanOrEqual(10);
        for (const x of r) expect(x.title.length, `${n.id} "${x.title}"`).toBeLessThanOrEqual(24);
      }
    }
  });
});

describe("AnalytixLabs seed flow — paths", () => {
  it("entry: start → hours → greeting → lead-capture chain", () => {
    expect(to("start")).toBe("hours");
    expect(to("hours", "open")).toBe("greet");
    expect(to("hours", "closed")).toBe("offline");
    expect(to("offline")).toBe("greet");
    expect(to("greet")).toBe("askName");
    expect(to("askName")).toBe("askEmail");
    expect(to("askEmail")).toBe("askCity");
    expect(to("askCity")).toBe("askMode");
  });

  it("learning-mode buttons all converge on the main menu", () => {
    for (const h of ["classroom", "online", "selfpaced"]) expect(to("askMode", h)).toBe("menu");
  });

  it("main menu routes its four options", () => {
    expect(tap("menu", "Know more about Courses")).toBe("courses");
    expect(tap("menu", "3")).toBe("queries");                 // numeric selection works
    expect(to("menu", "courses")).toBe("courseList");
    expect(to("menu", "counselor")).toBe("askQualification");
    expect(to("menu", "queries")).toBe("queryMsg");
    expect(to("menu", "removefaq")).toBe("removeFaq");
  });

  it("each course sends a brochure then offers the counselor", () => {
    const courses = [
      ["Data Science & GenAI", "ds_genai", "c_ds_genai"],
      ["Data Analytics with AI", "da_ai", "c_da_ai"],
      ["Full Stack AI Course", "fullstack_ai", "c_fullstack"],
      ["Analytics Edge", "analytics_edge", "c_edge"],
      ["Executive Certification", "exec_cert", "c_exec"],
    ] as const;
    for (const [title, optId, nodeId] of courses) {
      expect(tap("courseList", title)).toBe(optId);
      expect(to("courseList", optId)).toBe(nodeId);
      expect((byId(nodeId).data.text as string)).toContain("drive.google.com");
      expect(to(nodeId)).toBe("postBrochure");
    }
  });

  it("post-brochure: yes → counselor handoff, no → feedback", () => {
    expect(to("postBrochure", "yes")).toBe("handoffCounselor");
    expect(to("postBrochure", "no")).toBe("feedback");
    expect(byId("handoffCounselor").type).toBe("handoff");
  });

  it("feedback: positive → thanks → end, negative → senior escalation", () => {
    for (const h of ["excellent", "good", "average"]) expect(to("feedback", h)).toBe("thankYou");
    expect(to("feedback", "notsatisfied")).toBe("escalateSenior");
    expect(byId("escalateSenior").type).toBe("handoff");
    expect(to("thankYou")).toBe("end");
  });

  it("counselor path: qualification → experience → objective → handoff", () => {
    expect(to("askQualification")).toBe("askExperience");
    expect(to("askExperience")).toBe("askObjective");
    for (const h of ["upskill", "career_start", "transition"]) expect(to("askObjective", h)).toBe("handoffCounselor2");
  });

  it("other queries: msg → ask → handoff", () => {
    expect(to("queryMsg")).toBe("askQuery");
    expect(to("askQuery")).toBe("handoffQuery");
  });

  it("remove FAQ: tag → confirmation → end", () => {
    expect(byId("removeFaq").type).toBe("tag");
    expect(byId("removeFaq").data.tag).toBe("faq_opt_out");
    expect(to("removeFaq")).toBe("removeFaqMsg");
    expect(to("removeFaqMsg")).toBe("end");
  });
});

describe("AnalytixLabs seed flow — captured fields & reminders", () => {
  it("captures email + city with validation, and tags menu picks", () => {
    expect(byId("askEmail").data.validate).toBe("email");
    expect(byId("askCity").data.validate).toBe("city");
    expect(byId("askMode").data.saveAs).toBe("mode");
    expect(byId("askObjective").data.saveAs).toBe("objective");
    expect(byId("askName").data.attribute).toBe("name");
  });

  it("staged no-reply reminders: 5 min on the form, 10 min on queries", () => {
    expect((byId("askName").data.reminders as { minutes: number }[])[0].minutes).toBe(5);
    expect((byId("askQuery").data.reminders as { minutes: number }[])[0].minutes).toBe(10);
  });

  it("option labels resolve (used by the engine's escalation safety net)", () => {
    expect(optionLabel(byId("menu"), "counselor")).toBe("Talk to a Counselor");
    expect(optionLabel(byId("postBrochure"), "yes")).toBe("Yes, please");
  });
});

describe("AnalytixLabs seed flow — migration metadata", () => {
  it("seeds inactive, on WhatsApp, with greeting triggers", () => {
    expect(sql).toMatch(/'AnalytixLabs — Main Chatbot'/);
    expect(sql).toMatch(/values \(\s*'[a-f0-9-]+',\s*'AnalytixLabs — Main Chatbot',\s*false,/);
    expect(sql).toMatch(/array\['hi','hello','hey','start','menu','course','courses'\]/);
    expect(sql).toMatch(/'whatsapp'/);
  });
});
