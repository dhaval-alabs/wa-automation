// How far a broadcast has got while it is still going out (9 Dec 2026): the
// Christmas offer sat at "sending" for hours with ~800 queued and nowhere to
// see it. Sent / held back / failed come from the send log, waiting from the
// queue. Messages being sent this second are still "waiting" until logged.
import { db } from "./supabase";
import { idChunks, pageAll } from "./pagedselect";

export interface SendProgress { waiting: number; sent: number; failed: number; heldBack: number }

type CountQuery = PromiseLike<{ count: number | null; error: unknown }> & {
  in(col: string, v: unknown[]): CountQuery; eq(col: string, v: string): CountQuery;
};

async function count(table: string, ids: string[], filter: (q: CountQuery) => CountQuery): Promise<number> {
  let n = 0;
  for (const part of idChunks(ids)) {
    const q = db().from(table).select("id", { count: "exact", head: true }) as unknown as CountQuery;
    const { count: c, error } = await filter(q.in("campaign_id", part));
    if (error) throw error;
    n += c ?? 0;
  }
  return n;
}

/** null when nothing is waiting: there is no bar to show, and the rest is not counted. */
export async function sendProgress(campaignIds: string[]): Promise<SendProgress | null> {
  const ids = [...new Set(campaignIds.filter(Boolean))];
  if (!ids.length) return null;
  const waiting = await count("wa_send_queue", ids, q => q.eq("status", "pending"));
  if (!waiting) return null;
  const [sent, failed, heldBack] = await Promise.all([
    count("wa_send_log", ids, q => q.in("status", ["sent", "delivered", "read"])),
    count("wa_send_log", ids, q => q.eq("status", "failed")),
    count("wa_send_log", ids, q => q.eq("status", "skipped")),
  ]);
  return { waiting, sent, failed, heldBack };
}

/**
 * Everyone still waiting in these campaigns' queues, by the last ten digits.
 * Send again leaves them out: they are already on their way.
 */
export async function waitingPhones(campaignIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  const ids = [...new Set(campaignIds.filter(Boolean))];
  for (const part of idChunks(ids)) {
    const rows = await pageAll<{ phone: string }>(
      () => db().from("wa_send_queue").select("phone").in("campaign_id", part).eq("status", "pending").order("id") as never,
      { label: "send_queue_waiting" },
    );
    for (const r of rows) out.add((r.phone || "").replace(/\D/g, "").slice(-10));
  }
  return out;
}
