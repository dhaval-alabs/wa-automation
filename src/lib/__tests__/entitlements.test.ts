import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { computeEntitlements, countRefusal, featureRefusal, PLAN_FEATURES, FEATURES, TRIAL_RECIPIENT_CAP } from "../entitlements";
import { COMPANY_TENANT_ID } from "../tenant";

const T = "11111111-1111-4111-8111-111111111111";
const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const row = (seats: number | null, numbers: number | null, flows: number | null, rules: number | null) =>
  ({ included_seats: seats, max_numbers: numbers, max_flows: flows, max_rules: rules });
const INBOX = row(6, 1, 2, 0), GROWTH = row(10, 2, 25, 10), SCALE = row(25, 5, null, null);

describe("what each plan includes (features document, 18-19 Nov 2026)", () => {
  it("Inbox: no paid features; 6 seats, 1 number, 2 flows, no rules", () => {
    const e = computeEntitlements({ tenantId: T, tier: "inbox", plan: INBOX });
    expect(e.features.size).toBe(0);
    expect([e.seats, e.numbers, e.flows, e.rules]).toEqual([6, 1, 2, 0]);
  });
  it("Growth: automation, API, integrations; not lead scoring, voice, teams, audit, MCP", () => {
    const e = computeEntitlements({ tenantId: T, tier: "growth", plan: GROWTH });
    for (const f of ["drips", "api", "rules", "ai_followups", "integrations", "links", "ads", "catalog", "broadcast_insights", "per_number_ai", "ai_assist", "comment_rules"] as const) expect(e.features.has(f)).toBe(true);
    for (const f of ["lead_scoring", "voice", "teams", "audit", "mcp"] as const) expect(e.features.has(f)).toBe(false);
    expect([e.seats, e.numbers, e.flows, e.rules]).toEqual([10, 2, 25, 10]);
  });
  it("Scale and Enterprise: everything; unlimited flows and rules", () => {
    const e = computeEntitlements({ tenantId: T, tier: "scale", plan: SCALE });
    expect(e.features.size).toBe(FEATURES.length);
    expect([e.flows, e.rules]).toEqual([null, null]);
    expect(PLAN_FEATURES.enterprise).toEqual(PLAN_FEATURES.scale);
  });
  it("trial: Growth plus Scale's extras except AI-agent access; 10 seats, 2 numbers, 200 recipients", () => {
    const e = computeEntitlements({ tenantId: T, status: "trialing", tier: null });
    expect(e.source).toBe("trial");
    expect(e.features.has("voice")).toBe(true);
    expect(e.features.has("mcp")).toBe(false);
    expect([e.seats, e.numbers, e.trialRecipientCap]).toEqual([10, 2, TRIAL_RECIPIENT_CAP]);
  });
  it("no plan, or an unknown plan: Inbox (fail closed)", () => {
    for (const e of [computeEntitlements({ tenantId: T }), computeEntitlements({ tenantId: T, tier: "platinum", plan: SCALE })]) {
      expect(e.source).toBe("default");
      expect(e.features.size).toBe(0);
      expect(e.seats).toBe(6);
    }
  });
  it("our own company account: everything, unlimited, no trial cap", () => {
    const e = computeEntitlements({ tenantId: COMPANY_TENANT_ID, status: "trialing" });
    expect(e.source).toBe("company");
    expect(e.features.size).toBe(FEATURES.length);
    expect([e.seats, e.numbers, e.flows, e.rules, e.trialRecipientCap]).toEqual([null, null, null, null, null]);
  });
  it("extra seats and numbers add to the plan, only for that plan, only while active", () => {
    const now = Date.parse("2026-11-19T00:00:00Z");
    const e = computeEntitlements({ tenantId: T, tier: "growth", plan: GROWTH, now, grants: [
      { kind: "seat", plan_tier: "growth", quantity: 3, starts_at: null, ends_at: null },
      { kind: "number", plan_tier: "growth", quantity: 1, starts_at: null, ends_at: null },
      { kind: "seat", plan_tier: "inbox", quantity: 5, starts_at: null, ends_at: null },
      { kind: "seat", plan_tier: "growth", quantity: 2, starts_at: null, ends_at: "2026-11-01T00:00:00Z" },
    ] });
    expect([e.seats, e.numbers]).toEqual([13, 3]);
  });
});

describe("messages people see", () => {
  const inbox = computeEntitlements({ tenantId: T, tier: "inbox", plan: INBOX });
  it("count limits say what is included and what to do", () => {
    expect(countRefusal(inbox, "seats", 5)).toBeNull();
    expect(countRefusal(inbox, "seats", 6)).toBe("Your plan includes 6 seats and you are using 6. Add an extra seat, or upgrade your plan.");
    expect(countRefusal(inbox, "numbers", 1)).toBe("Your plan includes 1 WhatsApp number and you are using 1. Add an extra WhatsApp number, or upgrade your plan.");
    expect(countRefusal(inbox, "flows", 2)).toBe("Your plan includes 2 chatbot flows and you are using 2. Upgrade your plan for more.");
    expect(countRefusal(inbox, "rules", 0)).toBe("Event rules are part of the Growth plan. Contact us to upgrade.");
    expect(countRefusal(computeEntitlements({ tenantId: T, tier: "scale", plan: SCALE }), "flows", 9999)).toBeNull();
  });
  it("feature refusals name the plan", () => {
    expect(featureRefusal("drips")).toBe("Drip sequences, WhatsApp forms and lead welcome are part of the Growth plan. Contact us to upgrade.");
    expect(featureRefusal("voice")).toBe("Voice-note transcription is part of the Scale plan. Contact us to upgrade.");
  });
});

describe("the gates are wired", () => {
  it("every paid feature's write routes check the plan", () => {
    const routes: Record<string, string> = {
      sequences: "drips", waforms: "drips", "lead-welcome": "drips", apikeys: "api", otp: "api", "ask-data": "ai_assist", digest: "ai_assist",
      "fb-comment-rules": "comment_rules", "ig-comment-rules": "comment_rules", growth: "links", "handle-hub": "links",
      "lead-score-drips": "lead_scoring", "stage-drips": "lead_scoring", products: "catalog", "api-rules": "rules",
    };
    for (const [r, f] of Object.entries(routes)) {
      const src = read(`src/app/api/admin/${r}/route.ts`);
      const post = src.slice(src.indexOf("export const POST"));
      expect(post, r).toContain(`featureGate("${f}")`);
      expect(src.indexOf("export const GET")).toBeLessThan(src.indexOf(`featureGate("${f}")`) === -1 ? Infinity : src.indexOf(`featureGate("${f}")`) + 1);
    }
  });
  it("reading and deleting are never gated (data stays reachable after a downgrade)", () => {
    for (const r of ["sequences", "products", "growth", "handle-hub", "waforms"]) {
      const src = read(`src/app/api/admin/${r}/route.ts`);
      const get = src.slice(src.indexOf("export const GET"), src.indexOf("export const POST"));
      expect(get, r).not.toContain("featureGate(");
      const del = src.slice(src.indexOf("export const DELETE"));
      expect(del, r).not.toContain("featureGate(");
    }
  });
  it("count limits: seats on invite, numbers on both add paths, flows, rules", () => {
    expect(read("src/app/api/admin/team/route.ts")).toContain('countGate("seats", await tenantRowCount("wa_users", { active: true }))');
    expect(read("src/app/api/admin/team/route.ts")).toContain('featureGate("teams")');
    for (const p of ["src/app/api/admin/channels/route.ts", "src/app/api/admin/onboarding/whatsapp/route.ts"]) expect(read(p)).toContain('countGate("numbers", await tenantRowCount("wa_channels", { kind: "whatsapp", active: true }))');
    expect(read("src/app/api/admin/flows/route.ts")).toContain('countGate("flows", await tenantRowCount("wa_flows"))');
    expect(read("src/app/api/admin/api-rules/route.ts")).toContain('countGate("rules", await tenantRowCount("wa_api_rules"))');
  });
  it("row counts are per business even with tenant isolation off", () => {
    expect(read("src/lib/featuregate.ts")).toContain('.eq("tenant_id", id)');
  });
  it("API keys, MCP, the activity log, integrations and the campaign funnel are gated", () => {
    expect(read("src/lib/routescope.ts")).toContain('featureGate("api", principal.tenantId)');
    expect(read("src/app/api/mcp/route.ts")).toContain('featureGate("mcp", principal.tenantId)');
    expect(read("src/app/api/admin/activity/route.ts")).toContain('featureGate("audit")');
    expect(read("src/app/api/admin/integrations/route.ts")).toContain('if (kind !== "google_sheets") { const gate = await featureGate("integrations")');
    expect(read("src/app/api/admin/campaigns/[id]/funnel/route.ts")).toContain('featureGate("broadcast_insights")');
  });
  it("cron skips jobs for features the plan lacks", () => {
    const cron = read("src/app/api/cron/process-queue/route.ts");
    for (const [job, f] of [["drainSequences", "drips"], ["drainAiFollowups", "ai_followups"], ["drainRuleSends", "rules"], ["drainDailyDigest", "ai_assist"], ["drainAdsSnapshot", "ads"], ["drainAbandonedCarts", "catalog"], ["flushCrmSessions", "integrations"]]) {
      expect(cron, job).toMatch(new RegExp(`if \\(can\\("${f}"\\)\\) try \\{ \\w+ = await ${job}\\(`));
    }
    expect(cron).toContain("runPass(deadlineAt, id, slow)");
  });
  it("voice transcription and per-number AI follow the plan", () => {
    expect(read("src/app/api/webhooks/whatsapp/route.ts")).toContain('features.has("voice")');
    for (const f of ["instagram", "messenger"]) expect(read(`src/app/api/webhooks/${f}/route.ts`)).toContain('features.has("voice")');
    // Per-number agent/KB is gated in ONE place, the AI reply plan every
    // pipeline asks (aiaudienceplan.ts), so no pipeline can skip the gate.
    expect(read("src/lib/aiaudienceplan.ts")).toContain("await aiChannel(");
    for (const p of ["src/lib/assistant.ts", "src/lib/replybackstop.ts", "src/app/api/widget/message/route.ts", "src/app/api/webhooks/instagram/route.ts", "src/app/api/webhooks/messenger/route.ts"]) {
      expect(read(p)).toContain("aiReplyPlan(");
      expect(read(p)).not.toMatch(/effectiveAgentId\(conv/);
    }
  });
  it("a trial's 200-recipient cap applies in the portal and through the API", () => {
    expect(read("src/app/api/admin/broadcast/route.ts")).toContain("recipientsLeft: await trialRecipientsLeft(callerTenantId())");
    expect(read("src/app/api/broadcast/route.ts")).toContain("recipientsLeft: await trialRecipientsLeft(principal?.tenantId ?? null)");
    expect(read("src/lib/broadcast.ts").match(/capCheck\(recipients\.length, opts\.recipientsLeft\)/g)?.length).toBe(2);
  });
});

describe("the migration and the code agree", () => {
  const sql = read("supabase/migrations/0126_plan_entitlements.sql");
  it("feature arrays match PLAN_FEATURES", () => {
    const arr = (tier: string) => {
      const m = sql.match(new RegExp(`features = array\\[([^\\]]*)\\]\\s*where tier ${tier}`));
      return (m?.[1] ?? "").split(",").map(x => x.trim().replace(/'/g, "")).filter(Boolean);
    };
    const base = ["inbox", "broadcasts", "templates", "ai_reply", "webchat", "sheets"];
    expect(arr("= 'inbox'")).toEqual(base);
    expect(arr("= 'growth'")).toEqual([...base, ...PLAN_FEATURES.growth]);
    expect(new Set(arr("in \\('scale', 'enterprise'\\)"))).toEqual(new Set([...base, ...PLAN_FEATURES.scale]));
  });
  it("seat and number add-ons at the decided prices", () => {
    for (const s of ["'seat_inbox',    'Extra seat',             'seat',   'inbox',   29900", "'seat_growth',   'Extra seat',             'seat',   'growth',  34900", "'seat_scale',    'Extra seat',             'seat',   'scale',   44900",
                     "'number_growth', 'Extra WhatsApp number',  'number', 'growth',  99900", "'number_scale',  'Extra WhatsApp number',  'number', 'scale',  149900"]) expect(sql).toContain(s);
  });
});
