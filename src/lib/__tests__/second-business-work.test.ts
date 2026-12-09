// Business B's Do Not Contact list, B's queued work, and B's website chats
// must never be read, run or written by the company (A) — nor A's by B.
//
// The company runs on the UNCONFINED service client (tenantcontext.ts
// runAsCompany), and with enforcement off everybody does. The fake client below
// is unconfined in exactly that way: it applies only the filters the code asks
// for, so these pass only if the code names the business itself
// (tenantfilter.ts ownRows) or binds a chat to its widget. Each isolation check
// is paired with a positive control so an empty answer cannot pass for a
// correct one. See second-business-rows.test.ts for the lookups by phone/key.
import { describe, it, expect, vi, beforeEach } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";

const H = vi.hoisted(() => ({ tables: new Map<string, Record<string, unknown>[]>(), ctx: { tenant: null as string | null }, seq: 0 }));

vi.mock("../supabase", () => {
  type R = Record<string, unknown>;
  const COMPANY_ID = "00000000-0000-0000-0000-000000000001";
  const rows = (t: string) => { if (!H.tables.has(t)) H.tables.set(t, []); return H.tables.get(t)!; };
  const likeMatch = (v: unknown, pat: string) => {
    const s = String(v ?? "");
    const p = pat.replace(/\*/g, "%");
    if (p.startsWith("%") && p.endsWith("%")) return s.includes(p.slice(1, -1));
    if (p.startsWith("%")) return s.endsWith(p.slice(1));
    if (p.endsWith("%")) return s.startsWith(p.slice(0, -1));
    return s === p;
  };
  // One PostgREST filter term ("col.op.value"), as .or() receives them.
  const term = (r: R, part: string) => {
    const [c, o, ...rest] = part.split(".");
    const v = rest.join(".");
    if (o === "is") return v === "null" ? r[c] == null : String(r[c]) === v;
    if (o === "like") return likeMatch(r[c], v);
    if (o === "lt") return r[c] != null && String(r[c]) < v;
    if (o === "lte") return r[c] != null && String(r[c]) <= v;
    if (o === "not" && rest[0] === "in") return !rest.slice(1).join(".").replace(/[()]/g, "").split(",").includes(String(r[c]));
    return String(r[c]) === v;
  };
  function from(table: string) {
    let op: "select" | "update" | "insert" | "upsert" | "delete" = "select";
    let payload: R | R[] | null = null;
    let onConflict = "";
    const preds: ((r: R) => boolean)[] = [];
    let lim = Infinity;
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
      like: (c: string, p: string) => chain(r => likeMatch(r[c], p)),
      gte: (c: string, v: unknown) => chain(r => r[c] != null && String(r[c]) >= String(v)),
      gt: (c: string, v: unknown) => chain(r => r[c] != null && String(r[c]) > String(v)),
      lte: (c: string, v: unknown) => chain(r => r[c] != null && String(r[c]) <= String(v)),
      lt: (c: string, v: unknown) => chain(r => r[c] != null && String(r[c]) < String(v)),
      is: (c: string, v: unknown) => chain(r => (v === null ? r[c] == null : r[c] === v)),
      not: (c: string, o: string, v: unknown) => chain(r => (o === "is" && v === null ? r[c] != null
        : o === "in" ? !String(v).replace(/[()]/g, "").split(",").includes(String(r[c])) : true)),
      or: (expr: string) => chain(r => expr.split(",").some(part => term(r, part))),
      order: () => b,
      range: () => b,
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
    // Column default for tenant_id = the context's tenant, else the company.
    const stamp = (r: R): R => ({ id: `${table}-${++H.seq}`, tenant_id: H.ctx.tenant ?? COMPANY_ID, created_at: new Date().toISOString(), ...r });
    async function run(): Promise<{ data: unknown; error: unknown; count?: number }> {
      const all = rows(table);
      const hit = () => all.filter(r => preds.every(p => p(r))).slice(0, lim);
      if (op === "select") { const h = hit(); return { data: h, error: null, count: h.length }; }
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
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: () => {} }));
vi.mock("@/lib/ratelimit", () => ({
  clientIp: () => "1.2.3.4",
  rateLimit: async () => ({ allowed: true, retryAfterSec: 0 }),
  rateLimitAll: async () => ({ allowed: true, retryAfterSec: 0 }),
  WIDGET_MSG_PER_IP: { limit: 60, windowSec: 300 },
  WIDGET_POLL_PER_IP: { limit: 600, windowSec: 300 },
  widgetMsgPerSite: () => ({ limit: 600, windowSec: 300 }),
  apiPerKey: () => ({ limit: 600, windowSec: 60 }),
}));

// Registers the context→tenant lookup the explicit filter uses (tenantfilter.ts).
await import("../tenantcontext");
const { tenantStore } = await import("../tenantstore");
const store = await import("../store");
const { listChannels } = await import("../channels");
const { reclaimStalledRuleSends } = await import("../apirules");
const { listAdRules } = await import("../adrules");
const { getSequenceByTrigger, hasActiveEnrollment } = await import("../sequences");
const { crmSyncStats } = await import("../leadsquared");

// A real context naming the tenant — the company's is on the unconfined client.
const as = <T,>(tenant: string, fn: () => Promise<T>) => {
  H.ctx.tenant = tenant;
  return tenantStore.run({ tenantId: tenant, client: {} as never }, fn).finally(() => { H.ctx.tenant = null; });
};
const t = (name: string) => { if (!H.tables.has(name)) H.tables.set(name, []); return H.tables.get(name)!; };
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

beforeEach(() => {
  H.tables.clear();
  H.seq = 0;
  H.ctx.tenant = null;
});

// ── 2. Do Not Contact ──────────────────────────────────────────────────────────
describe("the Do Not Contact list is per business", () => {
  const X = "919876543210";

  it("a STOP to B's number opts the customer out of B only", async () => {
    await as(B, () => store.addOptout(X, "inbound STOP"));
    expect((await as(B, () => store.optoutSet())).has("9876543210")).toBe(true);   // control
    expect(await as(B, () => store.isOptedOut(X))).toBe(true);                       // control
    // ...and the company's broadcasts, checks and list do not skip / show them.
    expect((await as(COMPANY, () => store.optoutSet())).has("9876543210")).toBe(false);
    expect(await as(COMPANY, () => store.isOptedOut(X))).toBe(false);
    expect(await as(COMPANY, () => store.listOptouts())).toEqual([]);
  });

  it("a STOP to the company's number never marks B's contact opted out", async () => {
    t("contacts").push(
      { id: "c-a", phone: X, status: "active", tenant_id: COMPANY },
      { id: "c-b", phone: X, status: "active", tenant_id: B },
    );
    await as(COMPANY, () => store.addOptout(X, "inbound STOP"));
    expect(t("contacts").find(c => c.id === "c-a")!.status).toBe("optedout");       // control
    expect(t("contacts").find(c => c.id === "c-b")!.status).toBe("active");
    expect((await as(B, () => store.optoutSet())).size).toBe(0);
    expect(t("wa_optouts").map(r => r.tenant_id)).toEqual([COMPANY]);
  });

  it("START to the company never lifts B's opt-out, and B's broadcasts still skip it", async () => {
    t("wa_optouts").push(
      { phone: "9876543210", reason: "inbound STOP", tenant_id: COMPANY },
      { phone: "9876543210", reason: "inbound STOP", tenant_id: B },
    );
    t("contacts").push({ id: "c-b", phone: X, status: "optedout", tenant_id: B });
    await as(COMPANY, () => store.removeOptout(X));
    expect((await as(COMPANY, () => store.optoutSet())).size).toBe(0);              // control
    expect((await as(B, () => store.optoutSet())).has("9876543210")).toBe(true);
    expect(t("contacts").find(c => c.id === "c-b")!.status).toBe("optedout");
  });

  it("with enforcement off (no context) the list reads exactly as before", async () => {
    t("wa_optouts").push({ phone: "9876543210", tenant_id: COMPANY }, { phone: "9811111111", tenant_id: COMPANY });
    expect([...await store.optoutSet()].sort()).toEqual(["9811111111", "9876543210"]);
  });
});

// ── 3. The cron: each business's pass takes its own work, and all of it ────────
describe("cron readers: the company pass takes the company's rows, B's pass takes B's", () => {
  beforeEach(() => {
    const past = ago(60_000);
    for (const [tenant, tag] of [[COMPANY, "a"], [B, "b"]] as const) {
      t("wa_campaigns").push({ id: `camp-${tag}`, template_name: "t", status: "scheduled", scheduled_for: past, tenant_id: tenant });
      t("wa_send_queue").push({ id: `q-${tag}`, campaign_id: `camp-${tag}`, phone: "919800000000", status: "pending", tenant_id: tenant });
      t("wa_scheduled_sends").push({ id: `s-${tag}`, campaign_id: `camp-${tag}`, phone: "919800000000", status: "pending", send_after: past, tenant_id: tenant });
      t("wa_conversations").push(
        { id: `conv-${tag}`, phone: `9198000000${tag === "a" ? "01" : "02"}`, status: "active", bot_enabled: true, platform: "whatsapp", last_inbound_at: ago(10 * 60_000), last_outbound_at: null, tenant_id: tenant },
        { id: `esc-${tag}`, phone: `9198000001${tag === "a" ? "01" : "02"}`, status: "escalated", escalated_at: ago(40 * 86_400_000), tenant_id: tenant },
      );
      t("wa_send_log").push({ id: `log-${tag}`, status: "sent", sent_at: new Date().toISOString(), tenant_id: tenant });
      t("wa_channels").push({ id: `ch-${tag}`, kind: "whatsapp", name: tag, active: true, tenant_id: tenant });
      t("wa_rule_sends").push({ id: `rs-${tag}`, status: "sending", processed_at: null, send_after: past, tenant_id: tenant });
      t("wa_ad_rules").push({ id: `ar-${tag}`, name: tag, active: true, tenant_id: tenant });
      t("wa_sequences").push({ id: `seq-${tag}`, name: tag, trigger_kind: "inactivity", active: true, tenant_id: tenant });
      t("wa_sequence_enrollments").push({ id: `enr-${tag}`, phone: "919800000009", status: "active", tenant_id: tenant });
      t("wa_crm_sync").push({ id: `crm-${tag}`, status: "pending", tenant_id: tenant });
      t("kb_documents").push({ id: `kb-${tag}`, source_type: "url", last_synced_at: null, tenant_id: tenant });
    }
  });

  // Run a reader in each business's pass and with no context (enforcement off):
  // the two passes must PARTITION what the unscoped pass sees — nothing run by
  // both, nothing run by neither — and each must see only its own.
  const partition = async <T,>(read: () => Promise<T[]>, key: (x: T) => string) => {
    const a = (await as(COMPANY, read)).map(key).sort();
    const b = (await as(B, read)).map(key).sort();
    const all = (await read()).map(key).sort();
    return { a, b, all };
  };

  it("scheduled broadcasts", async () => {
    const r = await partition(() => store.getDueScheduledCampaigns(25), c => c.id);
    expect(r).toEqual({ a: ["camp-a"], b: ["camp-b"], all: ["camp-a", "camp-b"] });
  });

  it("broadcast queues", async () => {
    const r = await partition(() => store.campaignsWithPending(), id => id);
    expect(r).toEqual({ a: ["camp-a"], b: ["camp-b"], all: ["camp-a", "camp-b"] });
  });

  it("auto-sends", async () => {
    const r = await partition(() => store.getDueScheduledSends(150), s => s.id);
    expect(r).toEqual({ a: ["s-a"], b: ["s-b"], all: ["s-a", "s-b"] });
  });

  it("the reply backstop", async () => {
    const r = await partition(() => store.conversationsAwaitingReply(20, 120_000, { platforms: ["whatsapp"] }), c => c.id);
    expect(r).toEqual({ a: ["conv-a"], b: ["conv-b"], all: ["conv-a", "conv-b"] });
  });

  it("the escalation sweep resets the company's stale chats only", async () => {
    const reset = await as(COMPANY, () => store.resetStaleEscalations(30));
    expect(reset.map(x => x.id)).toEqual(["esc-a"]);
    expect(t("wa_conversations").find(c => c.id === "esc-b")!.status).toBe("escalated");
  });

  it("URL documents due a re-crawl", async () => {
    const r = await partition(() => store.listSyncableUrlDocs(6 * 3600_000, 10), d => d.id);
    expect(r).toEqual({ a: ["kb-a"], b: ["kb-b"], all: ["kb-a", "kb-b"] });
  });

  it("numbers (token refresh, bot resume, default sender)", async () => {
    const r = await partition(() => listChannels(), c => c.id);
    expect(r).toEqual({ a: ["ch-a"], b: ["ch-b"], all: ["ch-a", "ch-b"] });
    // The health sweep looks at every number on purpose.
    expect((await as(COMPANY, () => listChannels({ allBusinesses: true }))).map(c => c.id).sort()).toEqual(["ch-a", "ch-b"]);
  });

  it("ad rules and drip triggers", async () => {
    expect((await partition(() => listAdRules(), x => x.id))).toEqual({ a: ["ar-a"], b: ["ar-b"], all: ["ar-a", "ar-b"] });
    expect((await as(COMPANY, () => getSequenceByTrigger("inactivity")))?.id).toBe("seq-a");
    expect((await as(B, () => getSequenceByTrigger("inactivity")))?.id).toBe("seq-b");
  });

  it("another business's drip to the same person does not block this one's", async () => {
    t("wa_sequence_enrollments").splice(0, 1);   // only B's remains
    expect(await as(COMPANY, () => hasActiveEnrollment("919800000009"))).toBe(false);
    expect(await as(B, () => hasActiveEnrollment("919800000009"))).toBe(true);   // control
  });

  it("the daily cap counts the business's own sends", async () => {
    expect(await as(COMPANY, () => store.dailySentCount())).toBe(1);
    expect(await as(B, () => store.dailySentCount())).toBe(1);
    expect(await store.dailySentCount()).toBe(2);
  });

  it("stalled API-rule sends: the company pass reclaims its own only", async () => {
    const r = await as(COMPANY, () => reclaimStalledRuleSends(new Date()));
    expect(r.requeued).toBe(1);
    expect(t("wa_rule_sends").find(x => x.id === "rs-a")!.status).toBe("pending");
    expect(t("wa_rule_sends").find(x => x.id === "rs-b")!.status).toBe("sending");   // B's pass reclaims it
  });

  it("the CRM backlog is the business's own", async () => {
    expect((await as(COMPANY, () => crmSyncStats())).pending).toBe(1);
    expect((await crmSyncStats()).pending).toBe(2);
  });
});

// ── 4. Website chat: a visitor id is bound to the widget it came through ───────
describe("the website chat widget", () => {
  const VID = "v_9f3a21c8b704";
  beforeEach(() => {
    t("wa_channels").push(
      { id: "web-a", kind: "webchat", name: "A site", active: true, site_key: "sk_a", allowed_origins: [], tenant_id: COMPANY },
      { id: "web-b", kind: "webchat", name: "B site", active: true, site_key: "sk_b", allowed_origins: [], tenant_id: B },
      { id: "web-b2", kind: "webchat", name: "B other site", active: true, site_key: "sk_b2", allowed_origins: [], tenant_id: B },
    );
    t("wa_conversations").push({ id: "conv-web-b", phone: `web:${VID}`, name: "Visitor", platform: "webchat", channel_id: "web-b", status: "active", bot_enabled: false, tenant_id: B });
    t("wa_conv_messages").push(
      { id: "m1", conversation_id: "conv-web-b", role: "user", body: "my order", source: "inbound", channel_id: "web-b", created_at: ago(60_000), tenant_id: B },
      { id: "m2", conversation_id: "conv-web-b", role: "assistant", body: "B's private reply", source: "agent", channel_id: "web-b", created_at: ago(30_000), tenant_id: B },
    );
  });
  const poll = async (siteKey: string) => {
    const { GET } = await import("../../app/api/widget/poll/route");
    const res = await GET(new Request(`https://x.test/api/widget/poll?siteKey=${siteKey}&visitorId=${VID}`));
    return (await res.json()) as { messages: { body: string }[] };
  };
  const send = async (siteKey: string) => {
    const { POST } = await import("../../app/api/widget/message/route");
    return POST(new Request("https://x.test/api/widget/message", { method: "POST", body: JSON.stringify({ siteKey, visitorId: VID, text: "hello" }) }));
  };

  it("B's own widget reads its chat (control)", async () => {
    expect((await poll("sk_b")).messages.map(m => m.body)).toEqual(["B's private reply"]);
  });

  it("another business's widget cannot read it with the same visitor id", async () => {
    expect((await poll("sk_a")).messages).toEqual([]);
  });

  it("another of B's own widgets cannot read it either", async () => {
    expect((await poll("sk_b2")).messages).toEqual([]);
  });

  // Every business sees only its own rows now, so A's widget cannot even tell
  // that B has a chat under this visitor id. It gets a chat of its own (the
  // phone key is unique per business, migration 0087) — and B's chat, its
  // messages and its owner are left exactly as they were.
  const bUntouched = () => {
    const conv = t("wa_conversations").find(c => c.id === "conv-web-b")!;
    expect(conv.tenant_id).toBe(B);
    expect(t("wa_conv_messages").filter(m => m.conversation_id === "conv-web-b").map(m => m.id)).toEqual(["m1", "m2"]);
    expect(t("wa_conv_messages").filter(m => m.tenant_id === B).map(m => m.id)).toEqual(["m1", "m2"]);
    return conv;
  };

  it("another business's widget cannot post into it — or claim it", async () => {
    await send("sk_a");
    expect(bUntouched().channel_id).toBe("web-b");
    const mine = t("wa_conversations").filter(c => c.phone === `web:${VID}` && c.id !== "conv-web-b");
    for (const c of mine) expect(c.tenant_id).toBe(COMPANY);
    // ...and A still cannot read B's chat.
    expect((await poll("sk_a")).messages.map(m => m.body)).not.toContain("B's private reply");
  });

  it("an unowned (legacy) chat is not claimed by a widget the visitor never used", async () => {
    t("wa_conversations").find(c => c.id === "conv-web-b")!.channel_id = null;
    await send("sk_a");
    expect(bUntouched().channel_id).toBeNull();
    // ...while the widget the visitor did write through still reads it.
    expect((await poll("sk_b")).messages.map(m => m.body)).toEqual(["B's private reply"]);
  });

  it("a chat reassigned to another of B's widgets still answers the widget the visitor writes through", async () => {
    t("wa_conversations").find(c => c.id === "conv-web-b")!.channel_id = "web-b2";
    expect((await poll("sk_b")).messages.map(m => m.body)).toEqual(["B's private reply"]);
    expect((await store.webchatConversationFor(`web:${VID}`, "web-a")).foreign).toBe(true);
  });
});
