// Business B's rows and the company's (A) must never cross through the main
// lookups that find rows by phone number, settings key or event name.
//
// The company runs on the UNCONFINED service client (tenantcontext.ts
// runAsCompany), so a bare `.eq("phone", p)` in a company webhook used to find —
// and then patch, merge or delete — B's conversation or contact with the same
// customer. The fake client below is unconfined in exactly that way: it applies
// only the filters the code asks for, so the tests pass only if the code names
// the tenant itself (tenantfilter.ts ownRows). Each isolation check is paired
// with a positive control so an empty answer cannot pass for a correct one.
import { describe, it, expect, vi, beforeEach } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";

const H = vi.hoisted(() => ({ tables: new Map<string, Record<string, unknown>[]>(), ctx: { tenant: null as string | null }, seq: 0 }));

vi.mock("../supabase", () => {
  type R = Record<string, unknown>;
  const rows = (t: string) => { if (!H.tables.has(t)) H.tables.set(t, []); return H.tables.get(t)!; };
  const likeMatch = (v: unknown, pat: string) => {
    const s = String(v ?? "");
    const p = pat.replace(/\*/g, "%");
    if (p.startsWith("%") && p.endsWith("%")) return s.includes(p.slice(1, -1));
    if (p.startsWith("%")) return s.endsWith(p.slice(1));
    if (p.endsWith("%")) return s.startsWith(p.slice(0, -1));
    return s === p;
  };
  function from(table: string) {
    let op: "select" | "update" | "insert" | "upsert" | "delete" = "select";
    let payload: R | R[] | null = null;
    let onConflict = "";
    let ignoreDup = false;
    const preds: ((r: R) => boolean)[] = [];
    let lim = Infinity;
    const b: Record<string, unknown> = {};
    const chain = (f?: (r: R) => boolean) => { if (f) preds.push(f); return b; };
    Object.assign(b, {
      select: () => b,
      update: (p: R) => { op = "update"; payload = p; return b; },
      insert: (p: R | R[]) => { op = "insert"; payload = p; return b; },
      upsert: (p: R | R[], o?: { onConflict?: string; ignoreDuplicates?: boolean }) => { op = "upsert"; payload = p; onConflict = o?.onConflict ?? ""; ignoreDup = !!o?.ignoreDuplicates; return b; },
      delete: () => { op = "delete"; return b; },
      eq: (c: string, v: unknown) => chain(r => r[c] === v),
      neq: (c: string, v: unknown) => chain(r => r[c] !== v),
      in: (c: string, vs: unknown[]) => chain(r => vs.includes(r[c])),
      like: (c: string, p: string) => chain(r => likeMatch(r[c], p)),
      gte: (c: string, v: unknown) => chain(r => String(r[c] ?? "") >= String(v)),
      not: (c: string, o: string, v: unknown) => chain(r => (o === "is" && v === null ? r[c] != null : true)),
      or: (expr: string) => chain(r => expr.split(",").some(part => {
        const [c, o, ...rest] = part.split(".");
        return o === "like" ? likeMatch(r[c], rest.join(".")) : String(r[c]) === rest.join(".");
      })),
      order: () => b,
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
    const stamp = (r: R): R => ({ id: `${table}-${++H.seq}`, tenant_id: H.ctx.tenant ?? COMPANY, ...r });
    async function run(): Promise<{ data: unknown; error: unknown }> {
      const all = rows(table);
      const hit = () => all.filter(r => preds.every(p => p(r))).slice(0, lim);
      if (op === "select") return { data: hit(), error: null };
      if (op === "update") { const h = hit(); for (const r of h) Object.assign(r, payload); return { data: h, error: null }; }
      if (op === "delete") { const h = hit(); for (const r of h) all.splice(all.indexOf(r), 1); return { data: h, error: null }; }
      const list = (Array.isArray(payload) ? payload : [payload!]).map(stamp);
      if (op === "upsert" && onConflict) {
        const keys = onConflict.split(",");
        const out: R[] = [];
        for (const r of list) {
          const ex = all.find(e => keys.every(k => e[k] === r[k]));
          if (ex) { if (!ignoreDup) { Object.assign(ex, r); out.push(ex); } }
          else { all.push(r); out.push(r); }
        }
        return { data: out, error: null };
      }
      all.push(...list);
      return { data: list, error: null };
    }
    return b;
  }
  const client = { from, rpc: async () => ({ data: null, error: null }) };
  return { db: () => client, serviceDb: () => client, setTenantClientResolver: () => {} };
});

// Registers the context→tenant lookup the explicit filter uses (tenantfilter.ts).
await import("../tenantcontext");
const { tenantStore } = await import("../tenantstore");
const store = await import("../store");
const { growthToolForOptIn } = await import("../growth");
const { processEvent } = await import("../apirules");

// The company's real context: its tenant id, on the unconfined client.
const as = <T,>(tenant: string, fn: () => Promise<T>) => {
  H.ctx.tenant = tenant;
  return tenantStore.run({ tenantId: tenant, client: {} as never }, fn).finally(() => { H.ctx.tenant = null; });
};
const t = (name: string) => { if (!H.tables.has(name)) H.tables.set(name, []); return H.tables.get(name)!; };

beforeEach(() => {
  H.tables.clear();
  H.seq = 0;
  H.ctx.tenant = null;
});

describe("settings are per business", () => {
  it("each business reads its own value for the same key", async () => {
    t("wa_settings").push(
      { key: "ai_replies", value: false, tenant_id: COMPANY },
      { key: "ai_replies", value: true, tenant_id: B },
    );
    expect(await as(COMPANY, () => store.getSetting("ai_replies", "fallback"))).toBe(false);
    expect(await as(B, () => store.getSetting("ai_replies", "fallback"))).toBe(true);
  });

  it("the company never reads a key only B has saved", async () => {
    t("wa_settings").push({ key: "otp_template", value: "b_otp", tenant_id: B });
    expect(await as(COMPANY, () => store.getSetting("otp_template", "none"))).toBe("none");
    expect(await as(B, () => store.getSetting("otp_template", "none"))).toBe("b_otp");   // control
  });
});

describe("conversations: the same customer messaging both businesses", () => {
  it("a company inbound never attaches to — or edits — B's conversation", async () => {
    t("wa_conversations").push({ id: "conv-b", phone: "919876543210", name: "", channel_id: null, tenant_id: B });
    const conv = await as(COMPANY, () => store.getOrCreateConversation("+91 98765 43210", "Asha", "ch-company"));
    expect(conv.id).not.toBe("conv-b");
    const bRow = t("wa_conversations").find(r => r.id === "conv-b")!;
    expect(bRow.name).toBe("");          // not renamed
    expect(bRow.channel_id).toBeNull();  // not claimed by the company's number
    expect(t("wa_conversations").find(r => r.id === conv.id)!.tenant_id).toBe(COMPANY);
  });

  it("B finds its own conversation, not the company's", async () => {
    t("wa_conversations").push(
      { id: "conv-a", phone: "919876543210", name: "A's lead", tenant_id: COMPANY },
      { id: "conv-b", phone: "919876543210", name: "B's lead", tenant_id: B },
    );
    expect((await as(B, () => store.getOrCreateConversation("919876543210"))).id).toBe("conv-b");
    expect((await as(COMPANY, () => store.getOrCreateConversation("919876543210"))).id).toBe("conv-a");
  });
});

describe("contacts: phone lookups and the de-duplicating upsert", () => {
  beforeEach(() => {
    t("contacts").push(
      { id: "c-a", phone: "919876543210", name: "A's Asha", tags: ["a"], attributes: {}, tenant_id: COMPANY },
      { id: "c-b", phone: "9876543210", name: "B's Asha", tags: ["b"], attributes: { course: "b-secret" }, tenant_id: B },
    );
  });

  it("loose and exact lookups return only the asking business's contact", async () => {
    expect((await as(COMPANY, () => store.getContactByPhoneLoose("9876543210")))?.id).toBe("c-a");
    expect((await as(B, () => store.getContactByPhoneLoose("919876543210")))?.id).toBe("c-b");
    expect((await as(COMPANY, () => store.getContactByPhone("9876543210")))).toBeNull();
    expect((await as(B, () => store.getContactByPhone("9876543210")))?.id).toBe("c-b");
  });

  it("a company upsert never merges B's contact into its own, edits it, or deletes it", async () => {
    const r = await as(COMPANY, () => store.upsertContacts([{ phone: "919876543210", name: "Asha", tags: ["new"] }], "whatsapp"));
    expect(r.updated).toBe(1);                         // control: the company's own contact was found
    const bRow = t("contacts").find(c => c.id === "c-b");
    expect(bRow).toBeDefined();                        // not deleted as a "duplicate"
    expect(bRow!.tags).toEqual(["b"]);
    expect(bRow!.phone).toBe("9876543210");
    expect(t("contacts").find(c => c.id === "c-a")!.attributes).not.toHaveProperty("course");   // B's data not merged in
  });

  it("'not on WhatsApp' from the company's send flags only the company's contact", async () => {
    t("contacts").push({ id: "c-b2", phone: "919876543210", name: "B exact", tenant_id: B });
    expect(await as(COMPANY, () => store.markNumberNotOnWhatsApp("919876543210", "Meta 131026"))).toBe(true);
    expect(t("contacts").find(c => c.id === "c-a")!.wa_unreachable_at).toBeTruthy();
    expect(t("contacts").find(c => c.id === "c-b2")!.wa_unreachable_at).toBeUndefined();
  });
});

describe("growth tools and API rules", () => {
  it("an opt-in message matches only the asking business's growth tool", async () => {
    t("wa_growth_tools").push({ id: "g-b", name: "B tool", kind: "link", slug: "b", prefill: "join b webinar", active: true, tenant_id: B });
    expect(await as(COMPANY, () => growthToolForOptIn("Hi! join b webinar please"))).toBeNull();
    expect((await as(B, () => growthToolForOptIn("Hi! join b webinar please")))?.id).toBe("g-b");
  });

  it("an event fires only the asking business's rules", async () => {
    t("wa_api_rules").push({ id: "rule-b", name: "B welcome", active: true, event_key: "lead.created", template_name: "b_welcome", conditions: [], variables: [], tenant_id: B });
    expect(await as(COMPANY, () => processEvent({ event: "lead.created", phone: "919876543210", dryRun: true }))).toEqual([]);
    const bRun = await as(B, () => processEvent({ event: "lead.created", phone: "919876543210", dryRun: true }));
    expect(bRun.map(x => x.ruleId)).toEqual(["rule-b"]);
  });
});
