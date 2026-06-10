"use client";

// Drag-and-drop chatbot flow builder (React Flow canvas).
// Palette → drag onto canvas → connect handles → Save. Test in the simulator
// without WhatsApp. Off-script messages fall through to the RAG assistant.

import { use, useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ReactFlow, ReactFlowProvider, Background, Controls, addEdge, useNodesState, useEdgesState,
  Handle, Position, useReactFlow, type Node, type Edge, type Connection, type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { ArrowLeft, Loader2, Play, Save, Trash2, FlaskConical } from "lucide-react";

type NodeData = Record<string, unknown>;
const inp = "nodrag border border-slate-300 rounded px-2 py-1 text-xs w-full";

// ── Node chrome ───────────────────────────────────────────────────────────────
function Shell({ title, color, children, target = true }: { title: string; color: string; children?: React.ReactNode; target?: boolean }) {
  return (
    <div className="bg-white rounded-xl border-2 shadow-sm w-60" style={{ borderColor: color }}>
      {target && <Handle type="target" position={Position.Left} className="!bg-slate-400" />}
      <p className="text-[10px] font-bold uppercase tracking-wide px-3 py-1.5 rounded-t-[10px] text-white" style={{ background: color }}>{title}</p>
      <div className="p-2.5 space-y-1.5">{children}</div>
    </div>
  );
}
function OptionRow({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <div className="relative flex items-center">
      <div className="flex-1">{children}</div>
      <Handle type="source" position={Position.Right} id={id} className="!bg-emerald-500" style={{ right: -16 }} />
    </div>
  );
}
function useSet(id: string) {
  const { updateNodeData } = useReactFlow();
  return (patch: NodeData) => updateNodeData(id, patch);
}

// ── Node types ────────────────────────────────────────────────────────────────
function StartNode() {
  return (
    <div className="bg-emerald-600 text-white rounded-xl px-4 py-3 shadow w-44">
      <p className="text-xs font-bold">▶ Flow start</p>
      <p className="text-[10px] text-white/70 mt-0.5">Triggered by the keywords set in the top bar.</p>
      <Handle type="source" position={Position.Right} className="!bg-white" />
    </div>
  );
}
function MessageNode({ id, data }: NodeProps) {
  const set = useSet(id);
  return (
    <Shell title="Message" color="#0ea5e9">
      <textarea className={inp} rows={3} placeholder="Text to send…" value={(data.text as string) ?? ""} onChange={e => set({ text: e.target.value })} />
      <Handle type="source" position={Position.Right} className="!bg-emerald-500" />
    </Shell>
  );
}
function ButtonsNode({ id, data }: NodeProps) {
  const set = useSet(id);
  const buttons = (data.buttons as { id: string; title: string }[]) ?? [{ id: "btn1", title: "" }, { id: "btn2", title: "" }, { id: "btn3", title: "" }];
  return (
    <Shell title="Buttons (≤3)" color="#059669">
      <textarea className={inp} rows={2} placeholder="Question text…" value={(data.text as string) ?? ""} onChange={e => set({ text: e.target.value })} />
      {buttons.map((b, i) => (
        <OptionRow key={b.id} id={b.id}>
          <input className={inp} maxLength={20} placeholder={`Button ${i + 1}`} value={b.title}
            onChange={e => set({ buttons: buttons.map((x, j) => j === i ? { ...x, title: e.target.value } : x) })} />
        </OptionRow>
      ))}
    </Shell>
  );
}
function ListNode({ id, data }: NodeProps) {
  const set = useSet(id);
  const rows = (data.rows as { id: string; title: string }[]) ?? Array.from({ length: 4 }, (_, i) => ({ id: `row${i + 1}`, title: "" }));
  return (
    <Shell title="List (≤10)" color="#7c3aed">
      <textarea className={inp} rows={2} placeholder="Question text…" value={(data.text as string) ?? ""} onChange={e => set({ text: e.target.value })} />
      <input className={inp} maxLength={20} placeholder="List button label" value={(data.buttonText as string) ?? ""} onChange={e => set({ buttonText: e.target.value })} />
      {rows.map((r, i) => (
        <OptionRow key={r.id} id={r.id}>
          <input className={inp} maxLength={24} placeholder={`Option ${i + 1}`} value={r.title}
            onChange={e => set({ rows: rows.map((x, j) => j === i ? { ...x, title: e.target.value } : x) })} />
        </OptionRow>
      ))}
      <button className="nodrag text-[10px] font-bold text-violet-600" onClick={() => rows.length < 10 && set({ rows: [...rows, { id: `row${rows.length + 1}`, title: "" }] })}>+ add option</button>
    </Shell>
  );
}
function MediaNode({ id, data }: NodeProps) {
  const set = useSet(id);
  return (
    <Shell title="Media" color="#f59e0b">
      <select className={inp} value={(data.kind as string) ?? "image"} onChange={e => set({ kind: e.target.value })}>
        <option value="image">Image</option><option value="video">Video</option><option value="document">Document</option>
      </select>
      <input className={inp} placeholder="Public https:// URL" value={(data.url as string) ?? ""} onChange={e => set({ url: e.target.value })} />
      <input className={inp} placeholder="Caption (optional)" value={(data.caption as string) ?? ""} onChange={e => set({ caption: e.target.value })} />
      <Handle type="source" position={Position.Right} className="!bg-emerald-500" />
    </Shell>
  );
}
function AskNode({ id, data }: NodeProps) {
  const set = useSet(id);
  return (
    <Shell title="Ask question" color="#0891b2">
      <textarea className={inp} rows={2} placeholder="What do you want to ask?" value={(data.question as string) ?? ""} onChange={e => set({ question: e.target.value })} />
      <input className={inp} placeholder="Save answer to attribute (e.g. city)" value={(data.attribute as string) ?? ""} onChange={e => set({ attribute: e.target.value })} />
      <Handle type="source" position={Position.Right} className="!bg-emerald-500" />
    </Shell>
  );
}
function ConditionNode({ id, data }: NodeProps) {
  const set = useSet(id);
  return (
    <Shell title="Condition" color="#64748b">
      <input className={inp} placeholder="Contact attribute (e.g. city)" value={(data.attribute as string) ?? ""} onChange={e => set({ attribute: e.target.value })} />
      <select className={inp} value={(data.op as string) ?? "equals"} onChange={e => set({ op: e.target.value })}>
        <option value="equals">equals</option><option value="contains">contains</option>
      </select>
      <input className={inp} placeholder="Value" value={(data.value as string) ?? ""} onChange={e => set({ value: e.target.value })} />
      <OptionRow id="yes"><p className="text-[10px] font-bold text-emerald-600 text-right pr-1">✓ yes</p></OptionRow>
      <OptionRow id="no"><p className="text-[10px] font-bold text-red-500 text-right pr-1">✗ no</p></OptionRow>
    </Shell>
  );
}
function ProductNode({ id, data }: NodeProps) {
  const set = useSet(id);
  return (
    <Shell title="Catalog product" color="#db2777">
      <textarea className={inp} rows={2} placeholder="Message text…" value={(data.text as string) ?? ""} onChange={e => set({ text: e.target.value })} />
      <input className={inp} placeholder="Catalog ID (Commerce Manager)" value={(data.catalogId as string) ?? ""} onChange={e => set({ catalogId: e.target.value })} />
      <input className={inp} placeholder="Product retailer ID" value={(data.productId as string) ?? ""} onChange={e => set({ productId: e.target.value })} />
      <Handle type="source" position={Position.Right} className="!bg-emerald-500" />
    </Shell>
  );
}
// Module-level agent list, fetched once and shared by all AgentNode instances.
let AGENT_CACHE: { id: string; name: string }[] | null = null;
async function loadAgents(): Promise<{ id: string; name: string }[]> {
  if (!AGENT_CACHE) {
    AGENT_CACHE = await fetch("/api/admin/ai/agents").then(r => r.json()).then(d => (d.agents ?? []).map((a: { id: string; name: string }) => ({ id: a.id, name: a.name }))).catch(() => []);
  }
  return AGENT_CACHE ?? [];
}

function AgentNode({ id, data }: NodeProps) {
  const set = useSet(id);
  const [agents, setAgents] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => { loadAgents().then(setAgents); }, []);
  return (
    <Shell title="Set AI agent" color="#4f46e5">
      <select className={inp} value={(data.agentId as string) ?? ""} onChange={e => set({ agentId: e.target.value })}>
        <option value="">— pick an agent —</option>
        {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select>
      <p className="text-[10px] text-slate-400">All future AI replies in this chat use this persona (manage in AI Hub).</p>
      <Handle type="source" position={Position.Right} className="!bg-emerald-500" />
    </Shell>
  );
}

function HandoffNode({ id, data }: NodeProps) {
  const set = useSet(id);
  return (
    <Shell title="Human handoff" color="#dc2626">
      <textarea className={inp} rows={2} placeholder="Message before handoff (optional)" value={(data.text as string) ?? ""} onChange={e => set({ text: e.target.value })} />
      <p className="text-[10px] text-slate-400">Escalates + turns the AI off for this chat.</p>
    </Shell>
  );
}
function EndNode() {
  return <Shell title="End flow" color="#334155"><p className="text-[10px] text-slate-400">Session ends. Next message goes to the AI / triggers again.</p></Shell>;
}

const nodeTypes = {
  start: StartNode, message: MessageNode, buttons: ButtonsNode, list: ListNode,
  media: MediaNode, ask: AskNode, condition: ConditionNode, product: ProductNode,
  agent: AgentNode, handoff: HandoffNode, end: EndNode,
};

const PALETTE: { type: string; label: string; color: string }[] = [
  { type: "message", label: "Message", color: "#0ea5e9" },
  { type: "buttons", label: "Buttons", color: "#059669" },
  { type: "list", label: "List", color: "#7c3aed" },
  { type: "media", label: "Media", color: "#f59e0b" },
  { type: "ask", label: "Ask question", color: "#0891b2" },
  { type: "condition", label: "Condition", color: "#64748b" },
  { type: "product", label: "Catalog product", color: "#db2777" },
  { type: "agent", label: "Set AI agent", color: "#4f46e5" },
  { type: "handoff", label: "Human handoff", color: "#dc2626" },
  { type: "end", label: "End flow", color: "#334155" },
];

// ── Editor ────────────────────────────────────────────────────────────────────
function Editor({ flowId }: { flowId: string }) {
  const router = useRouter();
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [name, setName] = useState("");
  const [keywords, setKeywords] = useState("");
  const [active, setActive] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState(0);
  const [simOpen, setSimOpen] = useState(false);
  const [simLog, setSimLog] = useState<{ who: "you" | "flow"; text: string; options?: string[] }[]>([]);
  const [simInput, setSimInput] = useState("");
  const { screenToFlowPosition } = useReactFlow();
  const counter = useRef(1);

  useEffect(() => {
    fetch(`/api/admin/flows/${flowId}`).then(r => r.json()).then(d => {
      if (!d.flow) return;
      setName(d.flow.name); setActive(d.flow.active); setKeywords((d.flow.triggerKeywords ?? []).join(", "));
      setNodes((d.flow.graph.nodes ?? []).map((n: { id: string; type: string; position: { x: number; y: number }; data: NodeData }) => ({ ...n, data: n.data ?? {} })));
      setEdges((d.flow.graph.edges ?? []).map((e: Edge) => ({ ...e, animated: true })));
      counter.current = (d.flow.graph.nodes?.length ?? 0) + 1;
      setLoaded(true);
    }).catch(() => setLoaded(true));
  }, [flowId, setNodes, setEdges]);

  const onConnect = useCallback((c: Connection) => setEdges(eds => addEdge({ ...c, animated: true }, eds)), [setEdges]);

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const type = e.dataTransfer.getData("application/wa-node");
    if (!type) return;
    const position = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    setNodes(ns => [...ns, { id: `n${Date.now()}_${counter.current++}`, type, position, data: {} }]);
  }, [screenToFlowPosition, setNodes]);

  async function save() {
    setSaving(true);
    try {
      await fetch(`/api/admin/flows/${flowId}`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim() || "Untitled flow",
          active,
          triggerKeywords: keywords.split(",").map(k => k.trim()).filter(Boolean),
          graph: {
            nodes: nodes.map(n => ({ id: n.id, type: n.type, position: n.position, data: n.data })),
            edges: edges.map(e => ({ id: e.id, source: e.source, sourceHandle: e.sourceHandle ?? null, target: e.target })),
          },
        }),
      });
      setSavedAt(Date.now());
    } finally { setSaving(false); }
  }

  async function simulate(msg: string) {
    setSimLog(l => [...l, { who: "you", text: msg }]);
    setSimInput("");
    await save();                                     // simulate against the latest graph
    const d = await fetch(`/api/admin/flows/${flowId}/simulate`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: msg }),
    }).then(r => r.json()).catch(() => ({ outputs: [], note: "simulator error" }));
    const entries = (d.outputs ?? []).map((o: { kind: string; body: string; options?: string[] }) => ({
      who: "flow" as const,
      text: o.kind === "ai" ? `🤖 ${o.body}` : o.body,
      options: o.options,
    }));
    if (d.note) entries.push({ who: "flow" as const, text: `· ${d.note}`, options: undefined });
    if (entries.length === 0) entries.push({ who: "flow" as const, text: "(no output)" });
    setSimLog(l => [...l, ...entries]);
  }

  if (!loaded) return <div className="h-screen flex items-center justify-center"><Loader2 className="w-6 h-6 animate-spin text-slate-300" /></div>;

  return (
    <div className="h-screen flex flex-col">
      {/* Top bar */}
      <header className="px-4 py-2.5 bg-white border-b border-slate-200 flex items-center gap-3 z-10">
        <button onClick={() => router.push("/admin")} className="text-slate-400 hover:text-slate-700"><ArrowLeft className="w-5 h-5" /></button>
        <input className="font-bold text-sm border-b border-transparent focus:border-slate-300 focus:outline-none w-44" value={name} onChange={e => setName(e.target.value)} />
        <input className="border border-slate-200 rounded-lg px-3 py-1.5 text-xs flex-1 max-w-md" placeholder="Trigger keywords, comma-separated (e.g. hi, hello, menu)" value={keywords} onChange={e => setKeywords(e.target.value)} />
        <button onClick={() => setActive(a => !a)} className={`px-3 py-1.5 rounded-full text-xs font-bold ${active ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>{active ? "● Active" : "○ Inactive"}</button>
        <button onClick={() => setSimOpen(s => !s)} className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border ${simOpen ? "border-brand-dark bg-brand-dark text-white" : "border-slate-200 text-slate-600"}`}><FlaskConical className="w-3.5 h-3.5" /> Test</button>
        <button onClick={save} disabled={saving} className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-brand-dark text-white text-xs font-bold disabled:opacity-60">
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
          {Date.now() - savedAt < 2500 ? "Saved ✓" : "Save"}
        </button>
      </header>

      <div className="flex-1 flex min-h-0">
        {/* Palette */}
        <aside className="w-44 bg-white border-r border-slate-200 p-3 space-y-1.5 overflow-y-auto">
          <p className="text-[10px] font-bold text-slate-400 uppercase mb-1">Drag onto canvas</p>
          {PALETTE.map(p => (
            <div key={p.type} draggable onDragStart={e => e.dataTransfer.setData("application/wa-node", p.type)}
              className="px-3 py-2 rounded-lg border-2 text-xs font-bold cursor-grab active:cursor-grabbing bg-white"
              style={{ borderColor: p.color, color: p.color }}>
              {p.label}
            </div>
          ))}
          <p className="text-[10px] text-slate-400 pt-2 leading-relaxed">Connect the green dots. Delete a node/edge with ⌫. Unmatched replies go to the AI assistant.</p>
        </aside>

        {/* Canvas */}
        <div className="flex-1" onDrop={onDrop} onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }}>
          <ReactFlow
            nodes={nodes} edges={edges} nodeTypes={nodeTypes}
            onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect}
            fitView deleteKeyCode={["Backspace", "Delete"]} proOptions={{ hideAttribution: true }}>
            <Background gap={18} />
            <Controls />
          </ReactFlow>
        </div>

        {/* Simulator */}
        {simOpen && (
          <aside className="w-80 bg-white border-l border-slate-200 flex flex-col">
            <div className="px-4 py-2.5 border-b border-slate-100 flex items-center justify-between">
              <p className="text-xs font-bold text-slate-500 uppercase flex items-center gap-1.5"><Play className="w-3.5 h-3.5" /> Simulator</p>
              <button onClick={async () => { setSimLog([]); await fetch(`/api/admin/flows/${flowId}/simulate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reset: true }) }); }} className="text-[10px] font-bold text-slate-400 hover:text-red-500 flex items-center gap-1"><Trash2 className="w-3 h-3" /> reset</button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-2 bg-slate-50">
              {simLog.length === 0 && <p className="text-xs text-slate-400 text-center pt-8">Type a trigger keyword to start the flow — saves automatically before each test.</p>}
              {simLog.map((m, i) => (
                <div key={i} className={`max-w-[85%] rounded-xl px-3 py-2 text-xs whitespace-pre-wrap ${m.who === "you" ? "bg-emerald-600 text-white ml-auto" : "bg-white border border-slate-200"}`}>
                  {m.text}
                  {m.options && (
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {m.options.map(o => <button key={o} onClick={() => simulate(o)} className="px-2 py-0.5 rounded-full border border-emerald-400 text-emerald-700 bg-white text-[10px] font-bold">{o}</button>)}
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div className="p-3 border-t border-slate-100 flex gap-2">
              <input className="flex-1 border border-slate-200 rounded-lg px-3 py-2 text-xs" placeholder="Type as the customer…" value={simInput}
                onChange={e => setSimInput(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && simInput.trim()) simulate(simInput.trim()); }} />
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

export default function FlowEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <ReactFlowProvider>
      <Editor flowId={id} />
    </ReactFlowProvider>
  );
}
