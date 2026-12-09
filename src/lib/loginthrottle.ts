// DB-backed login brute-force throttle. Serverless-safe (no in-process state).
// Degrades OPEN if the wa_login_attempts table is missing (migration 0027 not
// applied) so a missing migration never bricks login — but once applied it
// locks a key after MAX_FAILS failures within WINDOW_MIN.

import { serviceDb } from "./supabase";

const MAX_FAILS = 5;
const WINDOW_MIN = 15;   // count failures within this window
const LOCK_MIN = 15;     // lock duration once the threshold is hit

// Stable throttle key from the request: client IP + the attempted username, so
// one IP guessing many users, or many IPs guessing one user, both get limited.
export function loginKey(req: Request, username: string): string {
  const xff = req.headers.get("x-forwarded-for") ?? "";
  const ip = xff.split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";
  return `${ip}:${username.toLowerCase()}`.slice(0, 200);
}

// failClosed: refuse when the table cannot be read. Login keeps degrading
// open (a missing migration must not lock everyone out of the portal); public
// signup, which sends a paid WhatsApp message per attempt, does not (audit
// WABA-002).
export async function loginThrottle(key: string, opts: { failClosed?: boolean } = {}): Promise<{ allowed: boolean; retryAfterSec?: number }> {
  const unreadable = opts.failClosed ? { allowed: false, retryAfterSec: 60 } : { allowed: true };
  try {
    const since = new Date(Date.now() - WINDOW_MIN * 60_000).toISOString();
    // serviceDb, not db(): wa_login_attempts is platform-level with RLS on and
    // no policy, so a tenant-confined client would read zero attempts and the
    // brute-force throttle would silently stop working.
    const { data, error } = await serviceDb()
      .from("wa_login_attempts")
      .select("created_at")
      .eq("key", key)
      .gte("created_at", since)
      .order("created_at", { ascending: false });
    if (error) return unreadable;                 // table missing → degrade open (unless failClosed)
    const fails = data?.length ?? 0;
    if (fails >= MAX_FAILS) {
      const newest = new Date(data![0].created_at as string).getTime();
      const retryAfterSec = Math.max(1, Math.ceil((newest + LOCK_MIN * 60_000 - Date.now()) / 1000));
      return { allowed: false, retryAfterSec };
    }
    return { allowed: true };
  } catch {
    return unreadable;
  }
}

// How many attempts were recorded under keys starting with `prefix` in the last
// `minutes`, across every address. For a ceiling no single address can see:
// one IP is capped by loginThrottle, a run spread over many IPs is not.
// Throws when unreadable, so the caller decides (signup refuses).
export async function recentAttempts(prefix: string, minutes: number): Promise<number> {
  const since = new Date(Date.now() - minutes * 60_000).toISOString();
  const { count, error } = await serviceDb()
    .from("wa_login_attempts")
    .select("*", { count: "exact", head: true })
    .like("key", `${prefix}%`)
    .gte("created_at", since);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

export async function recordLoginFailure(key: string): Promise<void> {
  try { await serviceDb().from("wa_login_attempts").insert({ key }); } catch { /* best-effort */ }
}

export async function clearLoginFailures(key: string): Promise<void> {
  try { await serviceDb().from("wa_login_attempts").delete().eq("key", key); } catch { /* best-effort */ }
}
