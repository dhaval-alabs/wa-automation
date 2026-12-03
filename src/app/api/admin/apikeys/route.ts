import { featureGate } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";
import { listApiKeys, mintApiKey, revokeApiKey, mintProblem, API_SCOPES, type ApiScope } from "@/lib/apikeys";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// Admin-only, all three verbs. A key is the ability to send to this business's
// whole contact list from outside the portal, so this is not something a member
// working the inbox should be able to create — and revoking one is how an
// incident gets stopped, which is equally not theirs to do by accident.
const DENY = NextResponse.json({ error: "Admins only" }, { status: 403 });

export const GET = scoped(async () => {
  if (!(await requireRoleAdmin())) return DENY;
  try {
    return NextResponse.json({ keys: await listApiKeys(), scopes: API_SCOPES });
  } catch (e) {
    // The table may not exist yet on a deployment that is a migration behind.
    // Say so, rather than showing an empty list that reads as "no keys".
    return NextResponse.json(
      { ...errorBody(e instanceof Error ? e.message : "Could not read the keys"), scopes: API_SCOPES, keys: [] },
      { status: 503 },
    );
  }
});

// POST — mint. The plaintext key is in this response and NOWHERE else, ever.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return DENY;
  // Plan gate (entitlements.ts): creating and changing need the plan; reading and deleting do not.
  { const gate = await featureGate("api"); if (gate) return gate; }
  let body: { name?: string; scopes?: string[] };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const name = (body.name ?? "").trim();
  const scopes = Array.isArray(body.scopes) ? body.scopes : [];
  const problem = mintProblem(name, scopes);
  if (problem) return NextResponse.json({ ...errorBody(problem) }, { status: 400 });

  const user = await currentUser();
  try {
    const { key, record } = await mintApiKey(name, scopes as ApiScope[], user?.email ?? "");
    // The name and permissions are logged; the key is not, and must never be.
    logActivity(user, "apikey.create", `${name} [${scopes.join(", ")}] ${record.prefix}…`);
    return NextResponse.json({ key, record });
  } catch (e) {
    return NextResponse.json({ ...errorBody(e instanceof Error ? e.message : "Could not create the key") }, { status: 500 });
  }
});

// DELETE — revoke. Takes effect on the next request that presents it; there is
// no cache in front of the lookup, deliberately, because a revocation that
// takes five minutes to bite is not a revocation during an incident.
export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return DENY;
  let body: { id?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const id = (body.id ?? "").trim();
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });

  try {
    const done = await revokeApiKey(id);
    if (done) logActivity(await currentUser(), "apikey.revoke", id);
    // false means it was already revoked, or belongs to another tenant and RLS
    // never showed it to us. Both are "it is not live", which is what was asked.
    return NextResponse.json({ success: true, changed: done });
  } catch (e) {
    return NextResponse.json({ ...errorBody(e instanceof Error ? e.message : "Could not revoke the key") }, { status: 500 });
  }
});
