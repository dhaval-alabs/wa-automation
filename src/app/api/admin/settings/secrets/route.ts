import { NextResponse } from "next/server";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import { secretStates, setTenantSecret, clearTenantSecret, SECRET_BY_KEY } from "@/lib/tenantsecrets";
import { logActivity } from "@/lib/team";
import { lsqConfigured } from "@/lib/leadsquared";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// Whether each integration these credentials feed is actually switched on,
// answered by the same check the integration itself uses — so the panel can
// say "Connected" only when the sync would really run. Inside scoped(), so it
// reads this business's keys, never another's.
async function connections() {
  return { leadsquared: await lsqConfigured().catch(() => false) };
}

// A tenant's own integration credentials.
//
// Admin-only within the tenant, and scoped like every other portal route, so a
// tenant can only ever read or write their own row — the values never cross a
// tenant boundary even if the key string were wrong.
//
// GET never returns a value, only whether one is set and what is being used
// instead. There is no legitimate reason to send a stored credential back to a
// browser: the person who typed it has it, and anyone else reading it is the
// problem this encrypts against.

export const GET = scoped(async () => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  // The session's business, never a guess: no user here is refused (scoped()
  // already 401s it), not read as the company's credentials.
  const tenantId = (await currentUser())?.tenantId;
  if (!tenantId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return NextResponse.json({ secrets: await secretStates(tenantId), connections: await connections() });
  } catch (err) {
    return NextResponse.json({ ...errorBody(String(err instanceof Error ? err.message : err)) }, { status: 500 });
  }
});

export const PUT = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const actor = (await currentUser())?.email ?? "";

  let body: { key?: string; value?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const key = (body.key ?? "").trim();
  if (!SECRET_BY_KEY.has(key)) return NextResponse.json({ error: `Unknown credential "${key}"` }, { status: 400 });

  try {
    await setTenantSecret(key, body.value ?? "", actor);
    // The VALUE is never logged — only that it changed, and by whom.
    void logActivity({ email: actor }, "settings.credential", `${key} ${(body.value ?? "").trim() ? "set" : "cleared"}`);
    const tenantId = (await currentUser())?.tenantId;
    if (!tenantId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    return NextResponse.json({ secrets: await secretStates(tenantId), connections: await connections() });
  } catch (err) {
    return NextResponse.json({ ...errorBody(String(err instanceof Error ? err.message : err)) }, { status: 500 });
  }
});

export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const actor = (await currentUser())?.email ?? "";
  const key = (new URL(req.url).searchParams.get("key") ?? "").trim();
  if (!SECRET_BY_KEY.has(key)) return NextResponse.json({ error: `Unknown credential "${key}"` }, { status: 400 });

  try {
    await clearTenantSecret(key);
    void logActivity({ email: actor }, "settings.credential", `${key} cleared`);
    const tenantId = (await currentUser())?.tenantId;
    if (!tenantId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    return NextResponse.json({ secrets: await secretStates(tenantId), connections: await connections() });
  } catch (err) {
    return NextResponse.json({ ...errorBody(String(err instanceof Error ? err.message : err)) }, { status: 500 });
  }
});
