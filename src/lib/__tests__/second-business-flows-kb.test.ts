// Business B's chatbot flows, comment-to-DM rules and knowledge base must never
// be run, matched, edited or overwritten by the company (A) — nor A's by B.
//
// The company runs on the UNCONFINED service client (tenantcontext.ts
// runAsCompany), and with enforcement off everybody does. The fake client
// below is unconfined in exactly that way: it applies only the filters the
// code asks for, so these pass only if the code names the business itself.
// Each isolation check is paired with a positive control so an empty answer
// cannot pass for a correct one.
//
// Three ways of running, as production does:
//   as(T, …)        a tenant context (enforcement on; the company's is unconfined)
//   asCaller(T, …)  enforcement off: no context, the caller recorded (callerStore)
//   plain call      enforcement off, no caller: the company's webhook / the cron
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";

const H = vi.hoisted(() => ({ tables: new Map<string, Record<string, unknown>[]>(), ctx: { tenant: null as string | null }, seq: 0 }));

vi.mock("../supabase", () => {
  type R = Record<string, unknown>;
  const COMPANY_ID = "00000000-0000-0000-0000-000000000001";
  const rows = (t: string) => { if (!H.tables.has(t)) H.tables.set(t, []); return H.tables.get(t)!; };
  const term = (r: R, part: string) => {
    const [c, o, ...rest] = part.split(".");
    const v = rest.join(".");
    if (o === "is") return v === "null" ? r[c] == null : String(r[c]) === v;
    if (o === "lt") return r[c] != null && String(r[c]) < v;
    return String(r[c]) === v;
  };
  function from(table: string) {
    let op: "select" | "update" | "insert" | "upsert" | "delete" = "select";
    let payload: R | R[] | null = null;
    let onConflict = "";
    const preds: ((r: R) => boolean)[] = [];
    let lim = Infinity;
    let lo = 0, hi = Infinity;
    const b: Record<string, unknown> = {};
    const chain = (f: (r: R) => boolean) => { preds.push(f); return b; };
    Object.assign(b, {
      select: () => b,
      update: (p: R) => { op = "update"; payload = p; return b; },
      insert: (p: R | R[]) => { op = "insert"; payload = p; return b; },
      upsert: (p: R | R[], o?: { onConflict?: string }) => { op = "upsert"; payload = p; onConflict = o?.onConflict ?? ""; return b; },
      delete: () => { op = "delete"; return b; },
      eq: (c: string, v: unknown) => chain(r => r[c] === v),
      neq: (c: string, v: unknown) => chain(r => r[c] !== v),
      in: (c: string, vs: unknown[]) => chain(r => vs.includes(r[c])),
      is: (c: string, v: unknown) => chain(r => (v === null ? r[c] == null : r[c] === v)),
      or: (expr: string) => chain(r => expr.split(",").some(part => term(r, part))),
      order: () => b,
      range: (a: number, z: number) => { lo = a; hi = z; return b; },
      limit: (n: number) => { lim = n; return b; },
      maybeSingle: () => run().then(({ data, error }) => {
        if (error) return { data: null, error };
        const d = data as R[];
        return d.length > 1 ? { data: null, error: { code: "PGRST116", message: "multiple rows" } } : { data: d[0] ?? null, error: null };
      }),
      single: () => run().then(({ data, error }) => {
        const d = data as R[];
        return error ? { data: null, error } : d.length === 1 ? { data: d[0], error: null } : { data: null, error: { code: "PGRST116", message: "not one row" } };
      }),
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => run().then(res, rej),
    });
    // Column default for tenant_id = the context's tenant, else the company —
    // the same coalesce(current_tenant(), company) the migrations use.
    const stamp = (r: R): R => ({ id: `${table}-${++H.seq}`, tenant_id: H.ctx.tenant ?? COMPANY_ID, created_at: new Date(Date.now() + H.seq).toISOString(), ...r });
    async function run(): Promise<{ data: unknown; error: unknown }> {
      const all = rows(table);
      const hit = () => all.filter(r => preds.every(p => p(r))).slice(0, lim);
      if (op === "select") return { data: hit().slice(lo, hi === Infinity ? undefined : hi + 1).map(r => ({ ...r })), error: null };
      if (op === "update") { const h = hit(); for (const r of h) Object.assign(r, payload); return { data: h, error: null }; }
      if (op === "delete") { const h = hit(); for (const r of h) all.splice(all.indexOf(r), 1); return { data: h, error: null }; }
      const list = (Array.isArray(payload) ? payload : [payload!]).map(stamp);
      if (op === "upsert" && onConflict) {
        const keys = onConflict.split(",");
        for (const r of list) {
          const ex = all.find(e => keys.every(k => e[k] === r[k]));
          if (ex) Object.assign(ex, r); else all.push(r);
        }
        return { data: list, error: null };
      }
      all.push(...list);
      return { data: list, error: null };
    }
    return b;
  }
  const client = { from, rpc: async () => ({ data: null, error: null }) };
  return { db: () => client, serviceDb: () => client, setTenantClientResolver: () => {} };
});
vi.mock("../messaging-settings", () => ({
  isAiEnabled: async () => false, getFlowNudge: async () => null, getFlowReminders: async () => ({ enabled: false, steps: [] }),
}));
vi.mock("../store", async (orig) => ({
  ...(await orig<typeof import("../store")>()),
  getContactByPhone: async () => null,
  claimReply: async () => undefined,
  setConversationKbTag: async () => undefined,
}));
// Embedding is stubbed at the Gemini client (kbpublish.test.ts does the same).
vi.mock("../genai", () => ({
  genai: async () => ({
    models: {
      embedContent: async ({ contents }: { contents: unknown[] }) => ({
        embeddings: (Array.isArray(contents) ? contents : [contents]).map(() => ({ values: new Array(768).fill(0.1) })),
      }),
    },
  }),
}));
vi.mock("../model-allowlist", () => ({ resolveModel: async () => "text-embedding-004" }));

// Registers the context→tenant lookup the explicit filter uses (tenantfilter.ts).
await import("../tenantcontext");
const { tenantStore, callerStore } = await import("../tenantstore");
const flows = await import("../flowengine");
const ig = await import("../igcomments");
const fb = await import("../fbcomments");
const store = await import("../store");
const kb = await import("../kb");
const concepts = await import("../kbconcepts");
const { publishConcepts } = await import("../kbpublish");

const as = <T,>(tenant: string, fn: () => Promise<T>) => {
  H.ctx.tenant = tenant;
  return tenantStore.run({ tenantId: tenant, client: {} as never }, fn).finally(() => { H.ctx.tenant = null; });
};
// Enforcement off: no context (so the column default is the company), but the
// caller is recorded, as withTenantIfEnabled / scoped() do.
const asCaller = <T,>(tenant: string, fn: () => Promise<T>) => callerStore.run(tenant, fn);
const t = (name: string) => { if (!H.tables.has(name)) H.tables.set(name, []); return H.tables.get(name)!; };

const ENV = { ...process.env };
beforeEach(() => {
  H.tables.clear();
  H.seq = 0;
  H.ctx.tenant = null;
  process.env = { ...ENV, GEMINI_API_KEY: "k" };
  delete process.env.MINDBIRD_TENANT_DB;
});
afterEach(() => { process.env = { ...ENV }; });

// ── 1. Chatbot flows ──────────────────────────────────────────────────────────
type Out = { kind: string; body: string };
const flowRow = (id: string, tenant: string, keyword: string, text: string) => ({
  id, tenant_id: tenant, name: id, active: true, trigger_keywords: [keyword], platform: "whatsapp", channel_ids: null,
  created_at: "2026-11-01T00:00:00Z",
  graph: {
    nodes: [
      { id: "start", type: "start", position: { x: 0, y: 0 }, data: {} },
      { id: "m1", type: "message", position: { x: 0, y: 0 }, data: { text } },
    ],
    edges: [{ id: "e1", source: "start", target: "m1" }],
  },
});
function seedFlows() {
  t("wa_flows").push(
    flowRow("flow-a", COMPANY, "hello", "Hi from the company"),
    flowRow("flow-b", B, "price", "Hi from business B"),
  );
}
async function say(text: string) {
  const out: Out[] = [];
  const handled = await flows.handleFlowMessage(`conv-${text}`, "919876500001", text, { sender: flows.drySender(out as never) });
  return { handled, bodies: out.map(o => o.body) };
}

describe("chatbot flows are per business", () => {
  it("a company webhook never fires another business's flow by keyword", async () => {
    seedFlows();
    // Control: the company's own keyword still starts the company's flow.
    expect((await as(COMPANY, () => say("hello"))).bodies).toEqual(["Hi from the company"]);
    // B's keyword on a company chat runs nothing of B's.
    const r = await as(COMPANY, () => say("price"));
    expect(r.bodies).toEqual([]);
    expect(r.handled).toBe(false);
    // ...and B's own chat still runs B's flow (and not the company's).
    expect((await as(B, () => say("price"))).bodies).toEqual(["Hi from business B"]);
    expect((await as(B, () => say("hello"))).bodies).toEqual([]);
  });

  it("with enforcement off: no caller is the company, a recorded caller is that business", async () => {
    seedFlows();
    expect((await flows.listFlows()).map(f => f.id)).toEqual(["flow-a"]);               // company webhook / cron
    expect((await say("hello")).bodies).toEqual(["Hi from the company"]);                // control
    expect((await say("price")).bodies).toEqual([]);
    expect((await asCaller(B, () => flows.listFlows())).map(f => f.id)).toEqual(["flow-b"]);
    expect((await asCaller(B, () => say("price"))).bodies).toEqual(["Hi from business B"]);
  });

  it("an id alone reaches only this business's flow (read, edit, delete)", async () => {
    seedFlows();
    expect(await as(COMPANY, () => flows.getFlow("flow-b"))).toBeNull();
    expect((await as(COMPANY, () => flows.getFlow("flow-a")))?.id).toBe("flow-a");     // control
    await as(COMPANY, () => flows.updateFlow("flow-b", { name: "hijacked", active: false }));
    await as(COMPANY, () => flows.deleteFlow("flow-b"));
    const b = t("wa_flows").find(r => r.id === "flow-b")!;
    expect(b).toMatchObject({ name: "flow-b", active: true });
    await as(COMPANY, () => flows.updateFlow("flow-a", { name: "renamed" }));          // control
    expect(t("wa_flows").find(r => r.id === "flow-a")!.name).toBe("renamed");
  });

  it("a new flow is filed under the business that made it, even with enforcement off", async () => {
    const f = await asCaller(B, () => flows.createFlow("B's welcome"));
    expect(t("wa_flows").find(r => r.id === f.id)!.tenant_id).toBe(B);
    const c = await flows.createFlow("company welcome");
    expect(t("wa_flows").find(r => r.id === c.id)!.tenant_id).toBe(COMPANY);
  });
});

// ── 2. Comment-to-DM rules ────────────────────────────────────────────────────
const CO_IG = "ch-company-ig";
const B_IG = "ch-b-ig";
const CO_FB = "ch-company-fb";
const B_FB = "ch-b-fb";
function seedChannels() {
  t("wa_channels").push(
    { id: CO_IG, tenant_id: COMPANY, kind: "instagram", label: "Company IG", active: true, created_at: "2026-01-01" },
    { id: B_IG, tenant_id: B, kind: "instagram", label: "B IG", active: true, created_at: "2026-01-02" },
    { id: CO_FB, tenant_id: COMPANY, kind: "messenger", label: "Company Page", active: true, created_at: "2026-01-03" },
    { id: B_FB, tenant_id: B, kind: "messenger", label: "B Page", active: true, created_at: "2026-01-04" },
  );
}
const rule = (id: string, tenant: string, over: Record<string, unknown> = {}) => ({
  id, tenant_id: tenant, channel_id: null, name: id, enabled: true, post_id: null, keyword: null,
  dm_message: `DM from ${id}`, match_count: 0, created_at: "2026-11-01T00:00:00Z", ...over,
});

describe("Instagram comment-to-DM rules are per business", () => {
  it("another business's 'any account' rule never fires on the company's posts, nor counts them", async () => {
    seedChannels();
    t("wa_ig_comment_rules").push(rule("rule-b", B, { match_count: 7 }));
    expect(await as(COMPANY, () => ig.matchCommentRule("hi there", "media-1", CO_IG))).toBeNull();
    expect(await ig.matchCommentRule("hi there", "media-1", CO_IG)).toBeNull();          // enforcement off, company webhook
    await as(COMPANY, () => ig.bumpRuleMatch("rule-b", 7));
    expect(t("wa_ig_comment_rules")[0].match_count).toBe(7);
    // Control: B's own webhook still matches B's rule, in both modes.
    expect((await as(B, () => ig.matchCommentRule("hi there", "media-1", B_IG)))?.id).toBe("rule-b");
    expect((await asCaller(B, () => ig.matchCommentRule("hi there", "media-1", B_IG)))?.id).toBe("rule-b");
  });

  it("the company's own rules still fire (control)", async () => {
    seedChannels();
    t("wa_ig_comment_rules").push(rule("rule-a", COMPANY), rule("rule-b", B));
    expect((await as(COMPANY, () => ig.matchCommentRule("hi", "media-1", CO_IG)))?.id).toBe("rule-a");
    expect((await as(COMPANY, () => ig.listCommentRules())).map(r => r.id)).toEqual(["rule-a"]);
  });

  it("a rule may only be bound to one of the business's own accounts", async () => {
    seedChannels();
    await expect(asCaller(B, () => ig.saveCommentRule({ channelId: CO_IG, dmMessage: "free gift" }))).rejects.toBeInstanceOf(ig.RuleChannelError);
    await expect(as(B, () => ig.saveCommentRule({ channelId: CO_FB, dmMessage: "free gift" }))).rejects.toBeInstanceOf(ig.RuleChannelError);
    expect(t("wa_ig_comment_rules")).toHaveLength(0);
    // Its own account, and "any of mine", are fine — and filed under B.
    const own = await asCaller(B, () => ig.saveCommentRule({ channelId: B_IG, dmMessage: "free gift" }));
    const any = await asCaller(B, () => ig.saveCommentRule({ channelId: null, dmMessage: "free gift" }));
    expect(own.channelId).toBe(B_IG);
    expect(any.channelId).toBeNull();
    expect(t("wa_ig_comment_rules").map(r => r.tenant_id)).toEqual([B, B]);
  });

  it("the company cannot edit or delete another business's rule by id", async () => {
    seedChannels();
    t("wa_ig_comment_rules").push(rule("rule-b", B));
    await expect(as(COMPANY, () => ig.saveCommentRule({ id: "rule-b", dmMessage: "changed" }))).rejects.toBeTruthy();
    await as(COMPANY, () => ig.deleteCommentRule("rule-b"));
    expect(t("wa_ig_comment_rules")[0]).toMatchObject({ id: "rule-b", dm_message: "DM from rule-b" });
  });

  it("a follow gate is the business's own", async () => {
    await as(B, () => ig.setFollowGate("igsid-1", "rule-b", B_IG));
    expect(await as(COMPANY, () => ig.getFollowGate("igsid-1"))).toBeNull();
    expect(await as(B, () => ig.getFollowGate("igsid-1"))).toEqual({ ruleId: "rule-b", channelId: B_IG });
  });
});

describe("Facebook comment-to-DM rules are per business", () => {
  it("another business's 'any Page' rule never fires on the company's posts", async () => {
    seedChannels();
    t("wa_fb_comment_rules").push(rule("fb-b", B));
    expect(await as(COMPANY, () => fb.matchCommentRule("hi", "post-1", CO_FB))).toBeNull();
    expect(await fb.matchCommentRule("hi", "post-1", CO_FB)).toBeNull();
    expect((await as(B, () => fb.matchCommentRule("hi", "post-1", B_FB)))?.id).toBe("fb-b");   // control
  });

  it("a rule may only be bound to one of the business's own Pages", async () => {
    seedChannels();
    await expect(asCaller(B, () => fb.saveCommentRule({ channelId: CO_FB, dmMessage: "x" }))).rejects.toBeInstanceOf(fb.RuleChannelError);
    const own = await asCaller(B, () => fb.saveCommentRule({ channelId: B_FB, dmMessage: "x" }));
    expect(own.channelId).toBe(B_FB);
    expect(t("wa_fb_comment_rules").map(r => r.tenant_id)).toEqual([B]);
  });
});

// ── 3. Knowledge base ─────────────────────────────────────────────────────────
const doc = (id: string, tenant: string, over: Record<string, unknown> = {}) => ({
  id, tenant_id: tenant, title: id, source_type: "text", source_ref: null, status: "ready", error: null,
  chunk_count: 1, tag: null, content_hash: null, last_synced_at: null, created_at: "2026-11-01T00:00:00Z", ...over,
});

describe("knowledge-base documents are per business", () => {
  it("the company's KB screen lists, reads and changes only its own documents", async () => {
    t("kb_documents").push(doc("doc-a", COMPANY), doc("doc-b", B));
    expect((await as(COMPANY, () => store.listDocuments())).map(d => d.id)).toEqual(["doc-a"]);
    expect(await as(COMPANY, () => store.getDocument("doc-b"))).toBeNull();
    expect((await as(COMPANY, () => store.getDocument("doc-a")))?.id).toBe("doc-a");    // control

    await as(COMPANY, () => store.setDocTag("doc-b", "hijacked"));
    await as(COMPANY, () => store.setDocStatus("doc-b", "failed", { error: "x" }));
    await as(COMPANY, () => store.deleteDocument("doc-b"));
    expect(t("kb_documents").find(r => r.id === "doc-b")).toMatchObject({ tag: null, status: "ready" });

    await as(COMPANY, () => store.setDocTag("doc-a", "fees"));                          // control
    await as(COMPANY, () => store.deleteDocument("doc-a"));
    expect(t("kb_documents").map(r => r.id)).toEqual(["doc-b"]);
  });

  it("with enforcement off, a recorded caller sees and files its own, the company its own", async () => {
    t("kb_documents").push(doc("doc-a", COMPANY), doc("doc-b", B));
    expect((await store.listDocuments()).map(d => d.id)).toEqual(["doc-a"]);
    expect((await asCaller(B, () => store.listDocuments())).map(d => d.id)).toEqual(["doc-b"]);
    const made = await asCaller(B, () => store.createDocument({ title: "B prices", sourceType: "text" }));
    expect(t("kb_documents").find(r => r.id === made.id)!.tenant_id).toBe(B);
    const mine = await store.createDocument({ title: "Company prices", sourceType: "text" });
    expect(t("kb_documents").find(r => r.id === mine.id)!.tenant_id).toBe(COMPANY);
  });

  it("the cron's company pass re-syncs only the company's URL documents", async () => {
    t("kb_documents").push(doc("url-a", COMPANY, { source_type: "url" }), doc("url-b", B, { source_type: "url" }));
    expect((await as(COMPANY, () => store.listSyncableUrlDocs(0, 10))).map(d => d.id)).toEqual(["url-a"]);
  });

  it("a change to a document clears the cache of the DOCUMENT's business", async () => {
    // The cron with enforcement off: one unscoped pass, no caller.
    t("kb_documents").push(doc("doc-b", B));
    t("kb_chunks").push({ id: "k1", document_id: "doc-b", chunk_index: 0, content: "## Fees\n\nB's fee is 10,000 a month.", tenant_id: B });
    t("wa_semantic_cache").push({ id: "s-a", tenant_id: COMPANY, question: "q" }, { id: "s-b", tenant_id: B, question: "q" });
    const d = (await asCaller(B, () => store.getDocument("doc-b")))!;
    expect(await kb.reingestDocument(d)).toBe("updated");
    expect(t("wa_semantic_cache").map(r => r.id)).toEqual(["s-a"]);   // B's cleared, the company's kept
    expect(t("kb_chunks").every(r => r.tenant_id === B)).toBe(true);
  });
});

const FEE_TEXT = "## Tuition and EMI\n\nThe programme fee is ₹90,000 and runs for 6 months with EMI available on request.";
const concept = (id: string, tenant: string, over: Record<string, unknown> = {}) => ({
  id, tenant_id: tenant, path: "fees/tuition-and-emi.md", area: "fees", type: "policy",
  title: "Tuition & EMI", body: "The fee is ₹85,000 for 6 months.", tags: ["website"],
  sources: ["Website export"], status: "active", extra: {}, document_id: null, created_at: "2026-11-01T00:00:00Z", ...over,
});

describe("the knowledge library is per business", () => {
  it("an upload by the company never merges into or retires another business's concept at the same path", async () => {
    t("kb_concepts").push(concept("live-b", B));
    const r = await as(COMPANY, () => concepts.ingestToLibrary({ id: "doc-a", title: "Company brochure" }, FEE_TEXT));
    expect(r.failed).toBe(0);
    const b = t("kb_concepts").find(c => c.id === "live-b")!;
    expect(b).toMatchObject({ status: "active", body: "The fee is ₹85,000 for 6 months." });
    // The company's concept is new for the company (nothing of its own there) and filed under it.
    const mine = t("kb_concepts").filter(c => c.id !== "live-b");
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every(c => c.tenant_id === COMPANY)).toBe(true);
    expect(r.published).toBe(1);
  });

  it("control: the company's own live concept at that path is still found and protected", async () => {
    t("kb_concepts").push(concept("live-a", COMPANY));
    const r = await as(COMPANY, () => concepts.ingestToLibrary({ id: "doc-a", title: "Old brochure" }, FEE_TEXT));
    expect(r.published).toBe(0);
    expect(t("kb_concepts").find(c => c.id === "live-a")!.status).toBe("active");
  });

  it("with enforcement off, a business's upload is filed under it, not the column default", async () => {
    const r = await asCaller(B, () => concepts.ingestToLibrary({ id: "doc-b", title: "B brochure" }, FEE_TEXT));
    expect(r.published).toBe(1);
    expect(t("kb_concepts").map(c => c.tenant_id)).toEqual([B]);
  });

  it("approving retires only THIS business's live concept at the path", async () => {
    t("kb_concepts").push(
      concept("live-b", B),
      concept("live-a", COMPANY),
      concept("pend-a", COMPANY, { status: "pending", body: "The fee is ₹90,000." }),
    );
    expect(await as(COMPANY, () => concepts.approveConcept("pend-a"))).toBe(true);
    const by = (id: string) => t("kb_concepts").find(c => c.id === id)!.status;
    expect(by("pend-a")).toBe("active");
    expect(by("live-a")).toBe("superseded");          // control
    expect(by("live-b")).toBe("active");
    // ...and another business's pending concept cannot be approved from here.
    t("kb_concepts").push(concept("pend-b", B, { status: "pending" }));
    expect(await as(COMPANY, () => concepts.approveConcept("pend-b"))).toBe(false);
    expect(by("live-b")).toBe("active");
  });

  it("the review screen and the area counts show only this business's concepts", async () => {
    t("kb_concepts").push(concept("live-b", B), concept("pend-b", B, { status: "pending" }), concept("live-a", COMPANY, { path: "fees/a.md" }));
    expect(await as(COMPANY, () => concepts.listReviewItems())).toEqual([]);
    expect(await as(COMPANY, () => concepts.conceptAreaSummary())).toEqual([{ area: "fees", active: 1, pending: 0 }]);
  });

  it("publishing files the vectors under the CONCEPT's business, and only embeds this business's", async () => {
    t("kb_concepts").push(concept("live-b", B), concept("live-a", COMPANY, { path: "fees/a.md" }));
    // Enforcement off with B as the caller: the column default would be the company.
    const r = await asCaller(B, () => publishConcepts());
    expect(r.concepts).toBe(1);
    const chunks = t("kb_chunks");
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every(c => c.concept_id === "live-b" && c.tenant_id === B)).toBe(true);
  });
});
