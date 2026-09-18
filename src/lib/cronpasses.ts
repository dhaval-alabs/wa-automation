// The parts of the cron tick that are decisions rather than work: how to
// split a tick between tenants, and how to add the results back up.
//
// They live here rather than in the route because a Next route file may only
// export handlers and config — and because these two are where the reasoning
// is, so they are the parts worth testing directly.
import { listTenants, tenantMaySend } from "./tenant";
import { enforcementEnabled } from "./tenantcontext";
import { getPlatformSetting, setPlatformSetting } from "./platformsettings";

// Add up two passes' counters so the response keeps the shape it has always
// had. Booleans are OR-ed: `ran: true` for any tenant means the throttled sweep
// ran on this tick.
export function mergePasses(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const prev = out[k];
    if (typeof v === "number" && typeof prev === "number") out[k] = prev + v;
    else if (typeof v === "boolean" && typeof prev === "boolean") out[k] = prev || v;
    else if (v && prev && typeof v === "object" && typeof prev === "object" && !Array.isArray(v)) {
      out[k] = mergePasses(prev as Record<string, unknown>, v as Record<string, unknown>);
    } else out[k] = v ?? prev;
  }
  return out;
}

/**
 * Which tenants this tick should serve, in an order that rotates.
 *
 * Returns [null] — one unscoped pass, today's exact behaviour — when
 * enforcement is off, and also when the register cannot be read. Failing that
 * way round is deliberate: a tenants query that errors must not stop the
 * platform sending, and one unscoped pass is what every tick did before any of
 * this existed.
 *
 * ── Why the order rotates ────────────────────────────────────────────────────
 *
 * A fixed order plus a shared deadline starves the tail. The first tenant takes
 * what it needs, and with enough work in front of it the last tenant's queue is
 * never reached on any tick — so its broadcasts simply never send, with nothing
 * logged anywhere, because every tick looks like it did its job. That cannot
 * happen while there is one tenant, which is exactly why it is worth handling
 * before there are two.
 *
 * The cursor advances one tenant per tick, so over N ticks each gets the first
 * slice once.
 */
export async function sendingTenants(): Promise<(string | null)[]> {
  if (!enforcementEnabled()) return [null];
  try {
    const all = (await listTenants()).filter(t => tenantMaySend(t.status));
    if (all.length === 0) return [];
    if (all.length === 1) return [all[0].id];

    const ids = all.map(t => t.id).sort();   // stable order to rotate within
    const cursor = Number(await getPlatformSetting("cron_tenant_cursor", 0)) || 0;
    const start = ((cursor % ids.length) + ids.length) % ids.length;
    void setPlatformSetting("cron_tenant_cursor", (start + 1) % ids.length).catch(() => undefined);
    return [...ids.slice(start), ...ids.slice(0, start)];
  } catch (e) {
    console.error("[cron] tenant register unreadable — running one unscoped pass", e);
    return [null];
  }
}
