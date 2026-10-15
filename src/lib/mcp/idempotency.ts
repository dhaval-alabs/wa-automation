// Making a retried write safe to retry.
//
// ── Why the INSERT is the claim ────────────────────────────────────────────
//
// The obvious shape is: look for a record, and if there isn't one, do the
// work and write one. That is a race with a window, and this codebase has
// already paid for it — a claim that read before it wrote re-sent 1,739
// duplicate templates, because two workers both saw "not claimed" before
// either of them wrote.
//
// So there is no read. The INSERT against a unique (tenant, key, idem_key)
// index IS the claim: exactly one caller can win it, and the one that loses
// gets a duplicate-key error rather than a stale answer. Postgres arbitrates,
// not us.
//
// ── Why a failure stores nothing ───────────────────────────────────────────
//
// A write that threw is a write the caller must be able to retry. If the
// failure were recorded as the result, the retry would return "already done"
// and the work would never happen — the caller left believing it had. So the
// claim is released on the way out.

import { db } from "../supabase";

/** Postgres unique-violation. Somebody else already claimed this. */
const UNIQUE_VIOLATION = "23505";

/**
 * Run `work` once per (key, idemKey), returning the first result thereafter.
 *
 * `idemKey` null means the caller did not ask for this, and gets at-least-
 * once delivery — which is what omitting it means.
 */
export async function withIdempotency<T>(
  keyId: string,
  idemKey: string | null,
  tool: string,
  work: () => Promise<T>,
): Promise<T> {
  if (!idemKey) return work();

  const { error } = await db()
    .from("mcp_idempotency")
    .insert({ key_id: keyId, idem_key: idemKey, tool });

  if (error) {
    if ((error as { code?: string }).code !== UNIQUE_VIOLATION) throw error;
    // Somebody else holds the claim. Their result is the answer.
    const { data } = await db()
      .from("mcp_idempotency")
      .select("result")
      .eq("key_id", keyId)
      .eq("idem_key", idemKey)
      .maybeSingle();
    const stored = (data as { result?: unknown } | null)?.result;
    if (stored !== null && stored !== undefined) return stored as T;
    // Claimed but not finished: the first call is still in flight. Saying so
    // is better than running the work alongside it.
    throw new Error("A call with this idempotency_key is still running. Retry shortly, or use a new key.");
  }

  try {
    const result = await work();
    await db()
      .from("mcp_idempotency")
      .update({ result: result ?? {} })
      .eq("key_id", keyId)
      .eq("idem_key", idemKey);
    return result;
  } catch (e) {
    // Release the claim so the caller can actually retry.
    await db()
      .from("mcp_idempotency")
      .delete()
      .eq("key_id", keyId)
      .eq("idem_key", idemKey)
      .then(() => undefined, () => undefined);
    throw e;
  }
}
