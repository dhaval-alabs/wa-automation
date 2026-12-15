// When each WhatsApp number last received a message, for the Numbers list
// (route: /api/admin/channels/status).
//
// Kept apart from numberstatus.ts on purpose: that file caches Meta's answer
// per phone number for the whole process, and a file that both reads business
// data through db() and holds a process-wide cache is how one business ends up
// served another's value (no-global-tenant-cache.test.ts). This file caches
// nothing.

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { latestInbound } from "./numberstatus";

const WINDOW_MS = 24 * 3600_000;
const MAX_ROWS = 1000;   // PostgREST returns at most 1000 rows whatever the limit

/**
 * When each of these numbers last received a message, over the last day. One
 * bounded query (messages are indexed by business and time, not by number),
 * confined to the caller's business. A failed read is an empty answer.
 */
export async function recentInbound(ids: string[]): Promise<Record<string, string | null>> {
  if (!ids.length) return {};
  try {
    const since = new Date(Date.now() - WINDOW_MS).toISOString();
    const { data, error } = await ownRows(db().from("wa_conv_messages").select("channel_id,created_at"))
      .eq("role", "user").in("channel_id", ids).gte("created_at", since)
      .order("created_at", { ascending: false }).limit(MAX_ROWS);
    if (error || !data) return {};
    const rows = data as { channel_id: string | null; created_at: string }[];
    return latestInbound(rows, rows.length < MAX_ROWS, ids);
  } catch { return {}; }
}
