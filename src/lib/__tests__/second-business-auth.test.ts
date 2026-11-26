// A second business (B) and the company: audit trail, seats, a deleted
// workspace's sessions, passkey sign-in, and the trial recipient cap — with
// tenant isolation switched OFF, so db() is the unconfined service client and
// only the code naming the business keeps the two apart.
//
// Every refusal has a positive control beside it.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";

const H = vi.hoisted(() => ({
  tables: new Map<string, Record<string, unknown>[]>(),
  seq: 0,
  user: null as null | { email: string; name: string; role: string; tenantId: string },
  seatsFull: false,
  seatChecks: 0,
  unavailable: false,
  passkeyEmail: "",
  trialLeft: new Map<string, number | null>(),
  campaigns: 0,
}));

vi.mock("../supabase", () => {
  type R = Record<string, unknown>;
  const rows = (t: string) => { if (!H.tables.has(t)) H.tables.set(t, []); return H.tables.get(t)!; };
  function from(table: string) {
    let op: "select" | "update" | "insert" | "delete" = "select";
    let payload: R | R[] | null = null;
    const preds: ((r: R) => boolean)[] = [];
    const b: Record<string, unknown> = {};
    const chain = (f?: (r: R) => boolean) => { if (f) preds.push(f); return b; };
    Object.assign(b, {
      select: () => b,
      update: (p: R) => { op = "update"; payload = p; return b; },
      insert: (p: R | R[]) => { op = "insert"; payload = p; return b; },
      delete: () => { op = "delete"; return b; },
      eq: (c: string, v: unknown) => chain(r => r[c] === v),
      in: (c: string, vs: unknown[]) => chain(r => vs.includes(r[c])),
      is: (c: string, v: unknown) => chain(r => (r[c] ?? null) === v),
      order: () => b,
      limit: () => b,
      maybeSingle: () => run().then(({ data }) => ({ data: (data as R[])[0] ?? null, error: null })),
      single: () => run().then(({ data }) => ({ data: (data as R[])[0] ?? null, error: null })),
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => run().then(res, rej),
    });
    const stamp = (r: R): R => ({ id: `${table}-${++H.seq}`, tenant_id: COMPANY, ...r });
    async function run(): Promise<{ data: unknown; error: unknown }> {
      const all = rows(table);
      const hit = () => all.filter(r => preds.every(p => p(r)));
      if (op === "select") return { data: hit(), error: null };
      if (op === "update") { const h = hit(); for (const r of h) Object.assign(r, payload); return { data: h, error: null }; }
      if (op === "delete") { const h = hit(); for (const r of h) all.splice(all.indexOf(r), 1); return { data: h, error: null }; }
      const list = (Array.isArray(payload) ? payload : [payload!]).map(stamp);
      all.push(...list);
      return { data: list, error: null };
    }
    return b;
  }
  const client = { from, rpc: async () => ({ data: null, error: null }) };
  return { db: () => client, serviceDb: () => client, setTenantClientResolver: () => {} };
});

vi.mock("../auth", async (orig) => ({
  ...(await orig<typeof import("../auth")>()),
  currentUser: async () => H.user,
  requireRoleAdmin: async () => H.user?.role === "admin",
  isPlatformOwner: async () => false,
  mayManageAccount: async () => true,
}));
vi.mock("../featuregate", async (orig) => ({
  ...(await orig<typeof import("../featuregate")>()),
  featureGate: async () => null,
  tenantRowCount: async () => 3,
  countGate: async () => { H.seatChecks++; return H.seatsFull ? NextResponse.json({ error: "No free seat" }, { status: 402 }) : null; },
  trialRecipientsLeft: async (t: string | null) => (t && H.trialLeft.has(t) ? H.trialLeft.get(t)! : null),
}));
vi.mock("../recovery", () => ({ claimForAccount: async () => {} }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "sealed" }) }) }));
vi.mock("../passkeys", async (orig) => ({
  ...(await orig<typeof import("../passkeys")>()),
  openChallenge: async () => ({ challenge: "c" }),
  findByCredentialId: async () => ({ credentialId: "cred", email: H.passkeyEmail, publicKey: "AA", counter: 0, transports: [] }),
  relyingParty: () => ({ rpID: "x", rpName: "x", origin: "https://x" }),
  touchPasskey: async () => {},
}));
vi.mock("@simplewebauthn/server", () => ({
  verifyAuthenticationResponse: async () => ({ verified: true, authenticationInfo: { newCounter: 1 } }),
}));
vi.mock("../loginthrottle", () => ({
  loginThrottle: async () => ({ allowed: true }), recordLoginFailure: async () => {}, clearLoginFailures: async () => {}, loginKey: () => "k",
}));
vi.mock("../tenantcontext", async (orig) => ({
  ...(await orig<typeof import("../tenantcontext")>()),
  businessUnavailableReason: (t: string | null | undefined) => (H.unavailable && t && t !== COMPANY ? "unavailable" : null),
}));
vi.mock("../whatsapp", async (orig) => ({
  ...(await orig<typeof import("../whatsapp")>()),
  checkTemplateSendable: async () => ({ ok: true }),
}));
vi.mock("../store", async (orig) => ({
  ...(await orig<typeof import("../store")>()),
  createCampaign: async () => { H.campaigns++; return { id: "camp-1" }; },
}));
vi.mock("../campaign", () => ({
  startSend: async () => ({ status: "sending", sentNow: 1, queuedRemaining: 0, failed: 0, skipped: 0, message: "ok" }),
}));

process.env.ADMIN_JWT_SECRET = "x".repeat(40);
delete process.env.MINDBIRD_TENANT_DB;

const { callerStore, tenantStore } = await import("../tenantstore");
const team = await import("../team");
const { liveSessionUser } = await import("../auth");
const { runBroadcast } = await import("../broadcast");

const t = (name: string) => { if (!H.tables.has(name)) H.tables.set(name, []); return H.tables.get(name)!; };
const asB = <T,>(fn: () => Promise<T>) => callerStore.run(B, fn);
const asCompany = <T,>(fn: () => Promise<T>) => callerStore.run(COMPANY, fn);

beforeEach(() => {
  H.tables.clear();
  H.seq = 0;
  H.user = null;
  H.seatsFull = false;
  H.seatChecks = 0;
  H.unavailable = false;
  H.passkeyEmail = "";
  H.trialLeft = new Map();
  H.campaigns = 0;
  t("tenants").push({ id: COMPANY, deleted_at: null }, { id: B, deleted_at: null });
  t("wa_users").push(
    { id: "u-a", email: "a@co.test", role: "admin", active: true, token_version: 0, tenant_id: COMPANY },
    { id: "u-b", email: "b@b.test", role: "admin", active: true, token_version: 0, tenant_id: B },
    { id: "u-b2", email: "b2@b.test", role: "member", active: false, token_version: 4, tenant_id: B },
  );
});

// ── 5. Audit trail and seats ─────────────────────────────────────────────────
describe("activity log is per business", () => {
  it("B reads B's entries only; the company reads its own", async () => {
    t("wa_activity_log").push(
      { id: "l-a", user_email: "a@co.test", action: "channel.save", detail: "company secret", at: "2", tenant_id: COMPANY },
      { id: "l-b", user_email: "b@b.test", action: "team.add", detail: "", at: "1", tenant_id: B },
    );
    expect((await asB(() => team.listActivity())).map(e => e.id)).toEqual(["l-b"]);
    expect((await asCompany(() => team.listActivity())).map(e => e.id)).toEqual(["l-a"]);
    // A real context (isolation on, or the company's own) answers the same way.
    expect((await tenantStore.run({ tenantId: B, client: {} as never }, () => team.listActivity())).map(e => e.id)).toEqual(["l-b"]);
    expect(await team.listActivity()).toEqual([]);   // nobody asking → nothing, not everything
  });
});

describe("seats", () => {
  const post = async (body: Record<string, unknown>) => {
    const { POST } = await import("../../app/api/admin/team/route");
    return POST(new Request("https://x/api/admin/team", { method: "POST", body: JSON.stringify(body) }));
  };

  it("switching a deactivated member back on needs a free seat", async () => {
    H.user = { email: "b@b.test", name: "B", role: "admin", tenantId: B };
    H.seatsFull = true;
    const res = await post({ id: "u-b2", email: "b2@b.test", name: "B2", role: "member", active: true });
    expect(res.status).toBe(402);
    expect(t("wa_users").find(r => r.id === "u-b2")!.active).toBe(false);
    // Omitting `active` reactivates too (saveUser defaults it on), so it is gated the same.
    expect((await post({ id: "u-b2", email: "b2@b.test", name: "B2", role: "member" })).status).toBe(402);
  });

  it("control: editing an already-active member needs no seat", async () => {
    H.user = { email: "b@b.test", name: "B", role: "admin", tenantId: B };
    H.seatsFull = true;
    const res = await post({ id: "u-b", email: "b@b.test", name: "B renamed", role: "admin" });
    expect(res.status).toBe(200);
    expect(H.seatChecks).toBe(0);
  });

  it("control: keeping a member deactivated needs no seat", async () => {
    H.user = { email: "b@b.test", name: "B", role: "admin", tenantId: B };
    H.seatsFull = true;
    expect((await post({ id: "u-b2", email: "b2@b.test", name: "B2", role: "member", active: false })).status).toBe(200);
  });
});

// ── 6. A workspace being deleted stops signing in, live sessions included ────
describe("deleted workspace", () => {
  it("its members' live state reads as signed out; a live workspace's does not", async () => {
    expect(await team.getMemberAuthState("b@b.test")).toMatchObject({ tenantId: B });   // control
    t("tenants").find(r => r.id === B)!.deleted_at = "2026-11-26T00:00:00Z";
    expect(await team.getMemberAuthState("b@b.test")).toBeNull();
    expect(await liveSessionUser("b@b.test", "B")).toBeNull();          // the 2FA and passkey path
    expect(await team.getMemberAuthState("a@co.test")).toMatchObject({ tenantId: COMPANY });   // control
  });

  it("revokeAllSessions signs every member of that workspace out, and only them", async () => {
    expect(await team.revokeAllSessions(B)).toBe(2);
    expect(t("wa_users").find(r => r.id === "u-b")!.token_version).toBe(1);
    expect(t("wa_users").find(r => r.id === "u-b2")!.token_version).toBe(5);
    expect(t("wa_users").find(r => r.id === "u-a")!.token_version).toBe(0);
    await expect(team.revokeAllSessions(COMPANY)).rejects.toThrow(/company/i);
  });
});

describe("passkey sign-in applies the workspace gates", () => {
  const verify = async () => {
    const { POST } = await import("../../app/api/admin/login/passkey/verify/route");
    return POST(new Request("https://x/api/admin/login/passkey/verify", { method: "POST", body: JSON.stringify({ response: { id: "cred" } }) }));
  };

  it("a workspace scheduled for deletion cannot sign in with a passkey", async () => {
    H.passkeyEmail = "b@b.test";
    expect((await verify()).status).toBe(200);   // control
    t("tenants").find(r => r.id === B)!.deleted_at = "2026-11-26T00:00:00Z";
    const res = await verify();
    expect(res.status).toBe(403);
    expect(res.headers.get("set-cookie") ?? "").not.toContain("wa_admin_session=ey");
  });

  it("another business cannot sign in with a passkey while businesses are not allowed here", async () => {
    H.unavailable = true;
    H.passkeyEmail = "b@b.test";
    expect((await verify()).status).toBe(403);
    H.passkeyEmail = "a@co.test";
    expect((await verify()).status).toBe(200);   // control: the company is never refused
  });
});

// ── 8. Trial recipient cap, decided inside the broadcast engine ──────────────
describe("trial recipient cap", () => {
  const send = (n: number) => runBroadcast({
    mode: "recipients", templateName: "hello",
    recipients: Array.from({ length: n }, (_, i) => ({ phone: `9198000000${String(i).padStart(2, "0")}` })),
  });

  it("a trial business over its cap is refused even when the caller passes no cap (CRM broadcast, proposals)", async () => {
    H.trialLeft.set(B, 2);
    await expect(asB(() => send(3))).rejects.toMatchObject({ status: 402 });
    expect(H.campaigns).toBe(0);
    await expect(tenantStore.run({ tenantId: B, client: {} as never }, () => send(3))).rejects.toMatchObject({ status: 402 });
  });

  it("controls: within the cap sends; the company and unattended work are not capped; an explicit cap still wins", async () => {
    H.trialLeft.set(B, 2);
    expect((await asB(() => send(2))).success).toBe(true);
    expect((await asCompany(() => send(50))).success).toBe(true);
    expect((await send(50)).success).toBe(true);
    await expect(asCompany(() => runBroadcast({ mode: "recipients", templateName: "x", recipients: [{ phone: "919800000001" }, { phone: "919800000002" }] }, { recipientsLeft: 1 })))
      .rejects.toMatchObject({ status: 402 });
  });
});
