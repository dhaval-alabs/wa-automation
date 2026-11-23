// The per-conversation cap, the 80%/100% credit emails, and Mindbird AI's cost
// tuning (0129).
import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const ACME = "22222222-2222-2222-2222-222222222222";

const h = vi.hoisted(() => ({
  rpc: [] as { fn: string; args: Record<string, unknown> }[],
  convAllowed: true as boolean | null,
  rpcError: null as unknown,
  used: 0,
  claims: new Set<string>(),
  inserts: [] as Record<string, unknown>[],
  admins: [{ email: "Owner@Example.test" }, { email: "owner@example.test" }, { email: "" }],
  mails: [] as { to: string; subject: string; kind?: string }[],
}));

vi.mock("../supabase", () => ({
  serviceDb: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      h.rpc.push({ fn, args });
      if (h.rpcError) return { data: null, error: h.rpcError };
      if (fn === "ai_conv_hit") return { data: h.convAllowed, error: null };
      if (fn === "ai_meter_check") return { data: [{ allowed: true, used_micros: h.used }], error: null };
      return { data: null, error: null };
    },
    from: (table: string) => ({
      insert: async (row: Record<string, unknown>) => {
        h.inserts.push(row);
        const k = String(row.key);
        if (h.claims.has(k)) return { error: { code: "23505", message: "duplicate key" } };
        h.claims.add(k);
        return { error: null };
      },
      select: () => {
        const q = { eq: () => q, then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: table === "wa_users" ? h.admins : [] }).then(ok) };
        return q;
      },
    }),
  }),
  db: () => ({}),
}));
vi.mock("../planlimits", () => ({ aiCreditsFor: async () => 1000 }));
vi.mock("../mail", () => ({ sendMail: async (m: { to: string; subject: string; kind?: string }) => { h.mails.push(m); return { ok: true }; } }));

beforeEach(() => {
  h.rpc = []; h.convAllowed = true; h.rpcError = null; h.used = 0; h.claims.clear(); h.inserts = []; h.mails = [];
  delete process.env.AI_CONV_DAILY_LIMIT;
  process.env.USD_INR_RATE = "100"; process.env.AI_CREDIT_PAISE = "60";   // 1000 credits = $6 = 6,000,000 micro-USD
  vi.resetModules();
});

describe("one conversation per day", () => {
  it("counts one AI reply against the chat, keyed by channel and contact, with the day's limit", async () => {
    const { conversationAiAllowed } = await import("../aibudget");
    expect(await conversationAiAllowed(ACME, "whatsapp:919800000001", new Date("2026-11-23T10:00:00Z"))).toBe(true);
    expect(h.rpc[0]).toEqual({ fn: "ai_conv_hit", args: { p_tenant: ACME, p_key: "whatsapp:919800000001", p_day: "2026-11-23", p_limit: 40 } });
  });

  it("refuses past the limit", async () => {
    h.convAllowed = false;
    const { conversationAiAllowed } = await import("../aibudget");
    expect(await conversationAiAllowed(ACME, "webchat:v1")).toBe(false);
  });

  it("is a loop guard, so it fails OPEN when the counter is unreachable", async () => {
    h.rpcError = { message: "function ai_conv_hit does not exist" };
    const { conversationAiAllowed } = await import("../aibudget");
    expect(await conversationAiAllowed(ACME, "webchat:v1")).toBe(true);
  });

  it("0 switches it off; nonsense falls back to the default", async () => {
    process.env.AI_CONV_DAILY_LIMIT = "0";
    let m = await import("../aibudget");
    expect(await m.conversationAiAllowed(ACME, "x")).toBe(true);
    expect(h.rpc).toHaveLength(0);
    process.env.AI_CONV_DAILY_LIMIT = "lots"; vi.resetModules();
    m = await import("../aibudget");
    expect(m.convDailyLimit()).toBe(40);
  });

  it("generateReply checks it before any AI work, for every channel, and hands the chat to the team", () => {
    const src = read("src/lib/llm.ts");
    const fn = src.slice(src.indexOf("export async function generateReply"), src.indexOf("// ── Inbound media"));
    expect(fn).toContain("if (phone && !(await conversationAiAllowed(aiTenantId(), `${platform}:${phone}`))) {");
    expect(fn).toContain('return { reply: null, escalate: true, reason: "daily AI reply limit for this chat reached", usedChunks: 0 };');
  });

  it("migration 0129: the counter only moves under the limit, in one statement", () => {
    const sql = read("supabase/migrations/0129_ai_credits.sql");
    expect(sql).toContain("and (p_limit <= 0 or c.replies < p_limit)");
    expect(sql).toContain("alter table wa_ai_conv_daily enable row level security");
  });
});

describe("80% and 100% of the month's credits", () => {
  const settle = () => new Promise(r => setTimeout(r, 5));

  it("below 80%: no email", async () => {
    h.used = 4_000_000;
    const { checkAiBudget } = await import("../aibudget");
    await checkAiBudget(ACME, "platform"); await settle();
    expect(h.mails).toHaveLength(0);
  });

  it("at 80%: one email per admin (deduplicated), marked as an alert for this business", async () => {
    h.used = 4_900_000;
    const { checkAiBudget } = await import("../aibudget");
    await checkAiBudget(ACME, "platform"); await settle();
    expect(h.mails.map(m => m.to)).toEqual(["owner@example.test"]);
    expect(h.mails[0]).toMatchObject({ kind: "alert", subject: "You have used 80% of this month's AI credits" });
    expect(h.inserts[0]).toMatchObject({ tenant_id: ACME, key: expect.stringMatching(/^ai_credit_alert:\d{4}-\d{2}:warn$/) });
  });

  it("only once per level per month, even from another server (the claim row already exists)", async () => {
    h.used = 4_900_000;
    let m = await import("../aibudget");
    await m.checkAiBudget(ACME, "platform"); await settle();
    vi.resetModules();                         // a second server: no in-memory memo
    m = await import("../aibudget");
    await m.checkAiBudget(ACME, "platform"); await settle();
    expect(h.mails).toHaveLength(1);
  });

  it("at 100% a second, different email", async () => {
    h.used = 6_000_000;
    const { checkAiBudget } = await import("../aibudget");
    await checkAiBudget(ACME, "platform"); await settle();
    expect(h.mails[0].subject).toBe("Your AI credits for this month are used up");
  });

  it("the wording is plain and points at what to do", async () => {
    const { creditAlertMail, creditLevel } = await import("../aibudget");
    expect(creditLevel(79, 100)).toBeNull();
    expect(creditLevel(80, 100)).toBe("warn");
    expect(creditLevel(100, 100)).toBe("full");
    expect(creditLevel(5, null)).toBeNull();
    const t = creditAlertMail("full", 3000).text;
    expect(t).toContain("3,000 AI credits");
    expect(t).toContain("nothing is lost");
    expect(t).toContain("Settings > AI");
  });
});

describe("Mindbird AI is tuned for cost; the company and own keys are not", () => {
  const src = read("src/lib/llm.ts");
  it("fewer knowledge-base chunks and capped thinking, only when the reply runs on our key", () => {
    expect(src).toContain("const managed = await isManagedAi();");
    expect(src).toContain("chunks = await retrieveForReply(history, primaryKbTag, query, managed ? MANAGED_TOP_K : 8);");
    expect(src).toContain("thinkingConfig: { thinkingBudget: managed ? MANAGED_THINKING_BUDGET : CHAT_THINKING_BUDGET }");
    expect(src).toContain("const MANAGED_TOP_K = 5;");
  });
  it("isManagedAi is true only for Gemini on the platform key", () => {
    const g = read("src/lib/genai.ts");
    const fn = g.slice(g.indexOf("export async function isManagedAi"));
    expect(fn).toContain('if ((await providerChoice(tenantId)).provider !== "gemini") return false;');
    expect(fn).toContain('return (await resolveGeminiKey()).keySource === "platform";');
  });
});
