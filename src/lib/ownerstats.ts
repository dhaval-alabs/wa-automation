// Per-tenant activity, for the owner board.
//
// Counted with PostgREST's `head: true, count: "exact"` rather than by fetching
// rows and measuring the array. That is not a micro-optimisation: PostgREST
// caps EVERY response at 1000 rows, so a fetch-and-count silently reports 1000
// for any tenant busier than that, and reports it confidently. A head count is
// answered by the database.
//
// One set of queries per tenant. With a handful of tenants that is a few dozen
// cheap counts; if the register ever grows into the hundreds this should become
// a single SQL aggregate grouped by tenant_id. Noting the ceiling rather than
// building for it.

import { db } from "./supabase";
import { aiUsageFor } from "./aibudget";

export interface TenantStats {
  channels: number;
  members: number;
  conversations: number;
  escalated: number;
  needsReply: number;
  messages30d: number;
  lastInboundAt: string | null;
  // True when a count could not be read at all. The board shows a dash rather
  // than a zero, because "no conversations" and "we could not ask" are
  // different facts and only one of them is reassuring.
  partial: boolean;
  /** Mindbird AI credits used this month (on OUR key; a business on its own key uses none). */
  aiCredits: number;
  /** The monthly allowance in credits. null = no ceiling. */
  aiAllowance: number | null;
}

const EMPTY: TenantStats = {
  channels: 0, members: 0, conversations: 0, escalated: 0,
  needsReply: 0, messages30d: 0, lastInboundAt: null, aiCredits: 0, aiAllowance: 0, partial: true,
};

// Filters as data rather than a callback, so the Supabase builder's types are
// never cast away — a cast here would hide a wrong column name until runtime,
// where it returns null and the board shows a dash.
type Filter = ["eq" | "gte", string, unknown];

// A count that reports failure instead of zero.
async function countOf(table: string, tenantId: string, filters: Filter[] = []): Promise<number | null> {
  try {
    let q = db().from(table).select("*", { count: "exact", head: true }).eq("tenant_id", tenantId);
    for (const [op, col, val] of filters) q = op === "eq" ? q.eq(col, val) : q.gte(col, val);
    const { count, error } = await q;
    if (error) return null;
    return count ?? 0;
  } catch {
    return null;
  }
}

export async function tenantStats(tenantId: string): Promise<TenantStats> {
  const since30d = new Date(Date.now() - 30 * 24 * 60 * 60_000).toISOString();

  const [channels, members, conversations, escalated, needsReply, messages30d, lastInbound] = await Promise.all([
    countOf("wa_channels", tenantId, [["eq", "active", true]]),
    countOf("wa_users", tenantId, [["eq", "active", true]]),
    countOf("wa_conversations", tenantId),
    countOf("wa_conversations", tenantId, [["eq", "status", "escalated"]]),
    countOf("wa_conversations", tenantId, [["eq", "needs_reply", true]]),
    countOf("wa_conv_messages", tenantId, [["gte", "created_at", since30d]]),
    lastInboundAt(tenantId),
  ]);

  // What this tenant has spent of Mindbird's AI this month. Zero is the honest
  // answer for a business on its own key as well as for one that used none:
  // its provider bills it. The owner's AI spend page shows both.
  const ai = await aiUsageFor(tenantId);

  const counts = [channels, members, conversations, escalated, needsReply, messages30d];
  return {
    channels: channels ?? 0,
    members: members ?? 0,
    conversations: conversations ?? 0,
    escalated: escalated ?? 0,
    needsReply: needsReply ?? 0,
    messages30d: messages30d ?? 0,
    lastInboundAt: lastInbound,
    aiCredits: ai.usedCredits,
    aiAllowance: ai.allowanceCredits,
    partial: counts.some(c => c === null),
  };
}

async function lastInboundAt(tenantId: string): Promise<string | null> {
  try {
    const { data, error } = await db()
      .from("wa_conversations").select("last_inbound_at")
      .eq("tenant_id", tenantId).not("last_inbound_at", "is", null)
      .order("last_inbound_at", { ascending: false }).limit(1).maybeSingle();
    if (error) return null;
    return (data?.last_inbound_at as string | null) ?? null;
  } catch {
    return null;
  }
}

export { EMPTY as EMPTY_TENANT_STATS };
