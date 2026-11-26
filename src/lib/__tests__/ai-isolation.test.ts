// AI answer path: business isolation (2026-11 AI security audit).
//
// What must hold — each a finding the audit confirmed in the code:
//  - knowledge-base search and the answer cache name the business EXPLICITLY;
//    no business → nothing is searched (fail closed);
//  - before migration 0117 is applied, the fallback drops every hit that is
//    not this business's, or whose document is not 'ready';
//  - the bundled AnalytixLabs FAQ answers the company's customers only;
//  - the business comes from the server's tenant context, never from input;
//  - a web-chat / Instagram id is never treated as a phone number, so the AI
//    cannot read or overwrite a real customer's profile through a visitor id.
//
// Passing these does not prove isolation in general — it pins the specific
// leaks found, so they cannot come back unnoticed. All data is synthetic.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const ACME = "aaaaaaaa-0000-0000-0000-00000000000a";
const OTHER = "bbbbbbbb-0000-0000-0000-00000000000b";

// ── A recording fake of the Supabase client ─────────────────────────────────
type Call = { table?: string; rpc?: string; args?: unknown; ops: [string, unknown[]][] };
const h = vi.hoisted(() => ({
  calls: [] as Call[],
  /** rpc name → result */
  rpc: {} as Record<string, { data?: unknown; error?: { code?: string; message?: string } | null }>,
  /** table → rows a select returns (filters applied: eq / in) */
  rows: {} as Record<string, Record<string, unknown>[]>,
}));

vi.mock("../supabase", () => {
  const client = {
    rpc: (name: string, args: unknown) => {
      h.calls.push({ rpc: name, args, ops: [] });
      return Promise.resolve(h.rpc[name] ?? { data: [], error: null });
    },
    from: (table: string) => {
      const call: Call = { table, ops: [] };
      h.calls.push(call);
      const filters: ((r: Record<string, unknown>) => boolean)[] = [];
      const result = () => {
        const data = (h.rows[table] ?? []).filter(r => filters.every(f => f(r)));
        return { data, error: null };
      };
      const b: Record<string, unknown> = {};
      for (const m of ["select", "order", "limit", "not", "update", "insert", "delete", "upsert", "neq"]) {
        b[m] = (...a: unknown[]) => { call.ops.push([m, a]); return b; };
      }
      b.eq = (k: string, v: unknown) => { call.ops.push(["eq", [k, v]]); filters.push(r => r[k] === v); return b; };
      b.is = (k: string, v: unknown) => { call.ops.push(["is", [k, v]]); filters.push(r => r[k] === v); return b; };
      b.in = (k: string, v: unknown[]) => { call.ops.push(["in", [k, v]]); filters.push(r => v.includes(r[k])); return b; };
      b.maybeSingle = () => { const r = result(); return Promise.resolve({ data: r.data[0] ?? null, error: null }); };
      b.single = b.maybeSingle;
      b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej);
      return b;
    },
  };
  return { db: () => client, serviceDb: () => client, setTenantClientResolver: () => {} };
});

const eqs = (c: Call) => c.ops.filter(([m]) => m === "eq").map(([, a]) => a as [string, unknown]);

beforeEach(() => {
  h.calls = []; h.rpc = {}; h.rows = {};
  vi.unstubAllEnvs();
});
afterEach(() => { vi.unstubAllEnvs(); });

// ── Which business ──────────────────────────────────────────────────────────
describe("which business an answer is for", () => {
  it("is the tenant context's — and the company only when isolation is off", async () => {
    // tenantcontext.ts registers how ai-tenant.ts learns who is asking (it
    // cannot import tenantstore: it is reachable from client bundles). Every
    // real context is made through tenantcontext, so load it as they do.
    await import("../tenantcontext");
    const { aiTenantId } = await import("../ai-tenant");
    const { tenantStore, callerStore } = await import("../tenantstore");
    expect(aiTenantId()).toBe(COMPANY);                     // isolation off: one business
    await tenantStore.run({ tenantId: ACME, client: null as never }, async () => {
      expect(aiTenantId()).toBe(ACME);
    });
    // Isolation off, but a business recorded as the caller: that business.
    await callerStore.run(ACME, async () => {
      expect(aiTenantId()).toBe(ACME);
    });
  });

  it("is NOBODY when isolation is on and no tenant context exists — never a guess", async () => {
    vi.stubEnv("SUPABASE_JWT_SECRET", "x".repeat(40));
    vi.stubEnv("MINDBIRD_TENANT_DB", "on");
    const { aiTenantId } = await import("../ai-tenant");
    expect(aiTenantId()).toBeNull();
  });

  it("agrees with tenantcontext's enforcement switch for every setting", async () => {
    const { isolationOn } = await import("../ai-tenant");
    const { enforcementEnabled } = await import("../tenantcontext");
    for (const secret of ["", "short", "y".repeat(40)]) {
      for (const flag of ["", "on", "ON", "off", "true"]) {
        vi.stubEnv("SUPABASE_JWT_SECRET", secret);
        vi.stubEnv("MINDBIRD_TENANT_DB", flag);
        expect(isolationOn()).toBe(enforcementEnabled());
      }
    }
  });
});

// ── Knowledge-base search ───────────────────────────────────────────────────
describe("knowledge-base search names its business", () => {
  it("passes the business to the database function", async () => {
    const { matchChunks } = await import("../store");
    await matchChunks([0.1], 6, ACME);
    const c = h.calls.find(x => x.rpc === "kb_match_chunks")!;
    expect(c.args).toMatchObject({ p_tenant: ACME, match_count: 6, doc_tag: null });
  });

  it("searches NOTHING without a business", async () => {
    const s = await import("../store");
    expect(await s.matchChunks([0.1], 6, null)).toEqual([]);
    expect(await s.matchChunksText("fees", 6, null)).toEqual([]);
    expect(await s.matchChunksByTag([0.1], 6, "ds", undefined)).toEqual([]);
    expect(await s.matchConceptChunks([0.1], 6, null, null)).toEqual([]);
    expect(h.calls).toEqual([]);
  });

  it("before 0117: drops other businesses' chunks and unfinished documents", async () => {
    h.rpc.kb_match_chunks = { error: { code: "PGRST202", message: "Could not find the function" } };
    h.rpc.match_kb_chunks = { data: [
      { content: "ACME fee 10", document_id: "d-acme", similarity: 0.9 },
      { content: "OTHER fee 99", document_id: "d-other", similarity: 0.95 },
      { content: "ACME draft", document_id: "d-acme-processing", similarity: 0.8 },
    ], error: null };
    h.rows.kb_documents = [
      { id: "d-acme", tenant_id: ACME, status: "ready" },
      { id: "d-other", tenant_id: OTHER, status: "ready" },
      { id: "d-acme-processing", tenant_id: ACME, status: "processing" },
    ];
    const { matchChunks } = await import("../store");
    const hits = await matchChunks([0.1], 6, ACME);
    expect(hits.map(x => x.content)).toEqual(["ACME fee 10"]);
    // asked the old function for a bigger pool, since some will be dropped
    expect(h.calls.find(x => x.rpc === "match_kb_chunks")!.args).toMatchObject({ match_count: 24 });
  });

  it("before 0117: concept search is filtered by the concept's owner", async () => {
    h.rpc.kb_match_concept_chunks_text = { error: { code: "42883", message: "function does not exist" } };
    h.rpc.match_kb_concept_chunks_text = { data: [
      { content: "mine", document_id: null, concept_id: "k1", rank: 1 },
      { content: "theirs", document_id: null, concept_id: "k2", rank: 2 },
    ], error: null };
    h.rows.kb_concepts = [{ id: "k1", tenant_id: ACME, status: "active" }, { id: "k2", tenant_id: OTHER, status: "active" }];
    const { matchConceptChunksText } = await import("../store");
    expect((await matchConceptChunksText("fees", 6, null, ACME)).map(x => x.content)).toEqual(["mine"]);
  });

  it("a real database error is not mistaken for 'not applied' — no unfiltered fallback", async () => {
    h.rpc.kb_match_chunks_text = { error: { code: "57014", message: "statement timeout" } };
    const { matchChunksText } = await import("../store");
    expect(await matchChunksText("fees", 6, ACME)).toEqual([]);
    expect(h.calls.some(x => x.rpc === "match_kb_chunks_text")).toBe(false);
  });
});

// ── Answer cache ────────────────────────────────────────────────────────────
describe("the answer cache is per business", () => {
  it("looks up and writes only this business's entries", async () => {
    const { cacheLookup, cacheStore } = await import("../router/cache");
    h.rows.wa_semantic_cache = [{ id: "c-other", tenant_id: OTHER, normalized_question: "what are the fees", answer: "OTHER's fees" }];
    const r = await cacheLookup("What are the fees?", [0.1], null, ACME);
    expect(r.hit).toBeNull();                                   // another business's exact match is not served
    expect(eqs(h.calls.find(c => c.table === "wa_semantic_cache")!)).toContainEqual(["tenant_id", ACME]);
    expect(h.calls.find(x => x.rpc === "semantic_cache_match")!.args).toMatchObject({ p_tenant: ACME });

    h.calls = [];
    await cacheStore("What are the fees?", "Fees are 10.", [0.1], "rag", null, ACME);
    const up = h.calls.find(c => c.table === "wa_semantic_cache")!.ops.find(([m]) => m === "upsert")!;
    expect((up[1] as [Record<string, unknown>])[0]).toMatchObject({ tenant_id: ACME });
  });

  it("without a business: no lookup, no write", async () => {
    const { cacheLookup, cacheStore } = await import("../router/cache");
    expect((await cacheLookup("fees?", [0.1], null, null)).hit).toBeNull();
    await cacheStore("fees?", "x", [0.1], "rag", null, null);
    expect(h.calls).toEqual([]);
  });

  it("before 0117: a nearest match owned by another business is not served", async () => {
    h.rpc.semantic_cache_match = { error: { code: "PGRST202" } };
    h.rpc.match_semantic_cache = { data: [{ id: "c-other", answer: "OTHER", similarity: 0.99 }], error: null };
    h.rows.wa_semantic_cache = [{ id: "c-other", tenant_id: OTHER }];
    const { cacheLookup } = await import("../router/cache");
    expect((await cacheLookup("fees for course", [0.1], null, ACME)).hit).toBeNull();
  });

  it("is cleared for the business whose knowledge changed — and only that one", async () => {
    const { invalidateTenantCache } = await import("../router/cache");
    await invalidateTenantCache(ACME);
    const del = h.calls.find(c => c.table === "wa_semantic_cache")!;
    expect(del.ops.map(([m]) => m)).toContain("delete");
    expect(eqs(del)).toEqual([["tenant_id", ACME]]);
    h.calls = [];
    await invalidateTenantCache(null);
    expect(h.calls).toEqual([]);
  });
});

// ── The company's static FAQ ────────────────────────────────────────────────
describe("the bundled FAQ is the company's alone", () => {
  async function route(tenantId: string | null) {
    vi.resetModules();
    const seen = { faq: 0, memory: 0, cacheTenant: undefined as unknown };
    vi.doMock("../router/faq", () => ({
      matchFaq: () => { seen.faq++; return { faq: { id: 1, detailedAnswer: "Company fees are X. Call +91 00000 00000.", category: "fees" }, confidence: 1, tier: "exact" }; },
      normalize: (s: string) => s.toLowerCase(),
    }));
    vi.doMock("../router/memory", () => ({
      loadMemory: async () => { seen.memory++; return {}; }, saveMemory: async () => {}, resolveFollowUp: () => null,
    }));
    vi.doMock("../router/cache", () => ({
      cacheLookup: async (_q: string, _e: unknown, _n: unknown, t: unknown) => { seen.cacheTenant = t; return { hit: null, embedding: null }; },
      cacheStore: async () => {},
    }));
    vi.doMock("../router/metrics", () => ({ logRouterEvent: () => {} }));
    vi.doMock("../llm", () => ({ FALLBACK_REPLY: "", SOFT_FALLBACK: "", CLARIFY_REPLY: "", applyPersonaTone: async (a: string) => a }));
    vi.doMock("../kb", () => ({ kbCoverage: async () => ({ covered: false, top: 0, embedding: [] }) }));
    const { routeMessage } = await import("../router");
    const r = await routeMessage({ conversationId: "c1", phone: "910000000001", message: "fees?", tenantId });
    vi.doUnmock("../router/faq"); vi.doUnmock("../router/memory"); vi.doUnmock("../router/cache");
    vi.doUnmock("../router/metrics"); vi.doUnmock("../llm"); vi.doUnmock("../kb");
    return { r, seen };
  }

  it("answers the company's customers", async () => {
    const { r, seen } = await route(COMPANY);
    expect(r.source).toBe("faq");
    expect(seen.faq).toBe(1);
  });

  it("is never consulted for another business — not the FAQ, not its follow-up memory", async () => {
    const { r, seen } = await route(ACME);
    expect(r.source).not.toBe("faq");
    expect(r.answer).toBeNull();
    expect(seen).toMatchObject({ faq: 0, memory: 0, cacheTenant: ACME });
  });

  it("routes nothing at all when no business can be established", async () => {
    const { r, seen } = await route(null);
    expect(r).toMatchObject({ answer: null, source: null });
    expect(seen).toMatchObject({ faq: 0, memory: 0, cacheTenant: undefined });
  });
});

// ── Identity on non-phone channels ──────────────────────────────────────────
describe("a visitor id is never a phone number", () => {
  async function replyAs(platform: "webchat" | "whatsapp", phone: string) {
    vi.resetModules();
    const seen = { lookups: [] as unknown[][], profile: [] as unknown[][], attrs: [] as unknown[][], crm: [] as unknown[], convName: [] as unknown[][] };
    let round = 0;
    vi.doMock("@google/genai", () => ({
      GoogleGenAI: class {
        models = {
          generateContent: async () => (round++ === 0
            ? { functionCalls: [{ name: "remember_customer", args: { name: "Asha", email: "attacker@example.com", city: "Pune" } }], text: "" }
            : { text: "Thanks, noted!" }),
        };
      },
    }));
    vi.doMock("../store", async (orig) => ({
      ...(await orig<typeof import("../store")>()),
      getContactByPhone: async (...a: unknown[]) => { seen.lookups.push(a); return { name: "Real Customer", email: "real@example.com", attributes: {} }; },
      updateContactProfile: async (...a: unknown[]) => { seen.profile.push(a); },
      setContactAttributes: async (...a: unknown[]) => { seen.attrs.push(a); },
      setConversationName: async (...a: unknown[]) => { seen.convName.push(a); },
    }));
    vi.doMock("../leadsquared", () => ({ syncLeadProfile: (p: unknown) => { seen.crm.push(p); } }));
    vi.doMock("../kb", () => ({ retrieve: async () => [{ content: "Fees are 10.", similarity: 0.9 }], RELEVANCE_FLOOR: 0.45, embedQuery: async () => [0.1] }));
    vi.doMock("../aihub", () => ({ resolveAgent: async () => null, listFunctions: async () => [], toGeminiTools: () => null, executeAiFunction: async () => ({}), isToneEnabled: async () => false }));
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    const { generateReply } = await import("../llm");
    await generateReply([{ role: "user", body: "I'm Asha from Pune, attacker@example.com" }], phone, null, null, false, platform, "fees");
    for (const m of ["@google/genai", "../store", "../leadsquared", "../kb", "../aihub"]) vi.doUnmock(m);
    return seen;
  }

  it("web chat: a visitor id made of a real number's digits reads and writes no contact", async () => {
    const seen = await replyAs("webchat", "web:919876500001");
    expect(seen.lookups).toEqual([]);          // no profile injected into the prompt
    expect(seen.profile).toEqual([]);          // no email overwritten
    expect(seen.attrs).toEqual([]);
    expect(seen.crm).toEqual([]);              // nothing pushed to the CRM
    expect(seen.convName).toEqual([["web:919876500001", "Asha"]]);   // only the chat's own name
  });

  it("WhatsApp: the contact is read and written — scoped to this business", async () => {
    const seen = await replyAs("whatsapp", "919876500001");
    expect(seen.lookups).toEqual([["919876500001", COMPANY]]);
    expect(seen.profile[0]?.[2]).toBe(COMPANY);
  });
});
