// Self-serve Instagram connect — Business Login for Instagram.
//
// Connecting an Instagram account used to mean an admin pasting an IGSID and a
// hand-made access token, which nobody but the operator can do. This is the
// one-click flow, and it is worth pinning because every way it can go wrong goes
// wrong QUIETLY:
//
//  • Instagram Login is a different product from Facebook Login for Business,
//    with a different permission family. Asking for the wrong one yields a token
//    that grants nothing while Meta still shows a success screen.
//  • A scope the app is not approved for makes Instagram reject the WHOLE
//    authorize — so an unapproved comments permission takes DMs down with it.
//  • The token the code exchange returns lives about an hour. Storing it hands
//    over a channel that dies the same afternoon.
//  • The state is what stops a captured callback URL binding someone else's
//    Instagram account into this workspace.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const SECRET = "z".repeat(40);

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("ADMIN_JWT_SECRET", SECRET);
  vi.stubEnv("INSTAGRAM_APP_ID", "ig-app-1");
  vi.stubEnv("INSTAGRAM_APP_SECRET", "ig-secret-1");
  vi.stubEnv("INSTAGRAM_REDIRECT_URI", "");
  vi.stubEnv("INSTAGRAM_SCOPES", "");
  vi.stubEnv("META_INSTAGRAM_APP_ID", "");
  vi.stubEnv("META_INSTAGRAM_APP_SECRET", "");
  vi.stubEnv("META_INSTAGRAM_REDIRECT_URI", "");
  vi.stubEnv("META_INSTAGRAM_SCOPES", "");
});
afterEach(() => vi.unstubAllEnvs());

const load = () => import("../iglogin");

describe("which Meta product this is", () => {
  it("authorizes on instagram.com, not facebook.com", async () => {
    // The whole point. facebook.com/dialog/oauth cannot issue an
    // instagram_business_* token — the picker won't even offer the permission.
    const { igAuthorizeUrl } = await load();
    const u = new URL(igAuthorizeUrl("https://x.test/cb", "st"));
    expect(u.origin).toBe("https://www.instagram.com");
    expect(u.pathname).toBe("/oauth/authorize");
  });

  it("asks for the instagram_business_* family and never the Facebook-Login one", async () => {
    const { igAuthorizeUrl } = await load();
    const scopes = new URL(igAuthorizeUrl("https://x.test/cb", "st")).searchParams.get("scope") ?? "";
    expect(scopes).toContain("instagram_business_basic");
    expect(scopes).toContain("instagram_business_manage_messages");
    // instagram_basic / instagram_manage_messages belong to the other product.
    expect(scopes.split(",").some(s => s.startsWith("instagram_") && !s.startsWith("instagram_business_"))).toBe(false);
  });

  it("carries the app id and asks for a code, not an implicit token", async () => {
    const { igAuthorizeUrl } = await load();
    const p = new URL(igAuthorizeUrl("https://x.test/cb", "st")).searchParams;
    expect(p.get("client_id")).toBe("ig-app-1");
    expect(p.get("response_type")).toBe("code");
    expect(p.get("redirect_uri")).toBe("https://x.test/cb");
  });

  it("lets the scope list be trimmed without a deploy", async () => {
    // Instagram rejects the ENTIRE authorize when one scope isn't approved, so
    // while the comments permission is in review it has to be droppable from env
    // — otherwise an unapproved extra takes DM connect down with it.
    vi.stubEnv("INSTAGRAM_SCOPES", "instagram_business_basic,instagram_business_manage_messages");
    const { IG_SCOPES } = await load();
    expect(IG_SCOPES).toEqual(["instagram_business_basic", "instagram_business_manage_messages"]);
    expect(IG_SCOPES).not.toContain("instagram_business_manage_comments");
  });
});

describe("readiness", () => {
  it("names the missing env instead of failing obscurely", async () => {
    vi.stubEnv("INSTAGRAM_APP_ID", "");
    const { igLoginReady, igLoginMissing } = await load();
    expect(igLoginReady()).toBe(false);
    expect(igLoginMissing()).toEqual(["INSTAGRAM_APP_ID"]);
  });

  it("reads the SAME variables the Instagram webhook already verifies with", async () => {
    // The webhook checks X-Hub-Signature-256 against INSTAGRAM_APP_SECRET. There
    // is one Instagram app, so onboarding reading a parallel META_INSTAGRAM_*
    // pair would mean setting one secret twice and a silent mismatch if they
    // ever drifted.
    const { igAppId, igLoginReady } = await load();
    expect(igAppId()).toBe("ig-app-1");
    expect(igLoginReady()).toBe(true);
  });

  it("still accepts the META_-prefixed spelling the SaaS build uses", async () => {
    vi.stubEnv("INSTAGRAM_APP_ID", "");
    vi.stubEnv("INSTAGRAM_APP_SECRET", "");
    vi.stubEnv("META_INSTAGRAM_APP_ID", "ig-app-2");
    vi.stubEnv("META_INSTAGRAM_APP_SECRET", "ig-secret-2");
    const { igAppId, igLoginReady } = await load();
    expect(igAppId()).toBe("ig-app-2");
    expect(igLoginReady()).toBe(true);
  });

  it("uses its own app id, NOT the WhatsApp app's", async () => {
    // Two different Meta products, two different app ids. Reusing META_WA_APP_ID
    // here is a silent authentication failure.
    vi.stubEnv("INSTAGRAM_APP_ID", "");
    vi.stubEnv("META_WA_APP_ID", "wa-app-9");
    const { igAppId, igLoginReady } = await load();
    expect(igAppId()).toBe("");
    expect(igLoginReady()).toBe(false);
  });
});

describe("redirect uri", () => {
  it("derives from the request so preview deployments work", async () => {
    const { igRedirectUri } = await load();
    expect(igRedirectUri("https://waba.example.in/api/admin/onboarding/instagram/start"))
      .toBe("https://waba.example.in/api/admin/onboarding/instagram/callback");
  });

  it("can be pinned for a proxy that rewrites the host", async () => {
    vi.stubEnv("INSTAGRAM_REDIRECT_URI", "https://pinned.example.in/api/admin/onboarding/instagram/callback/");
    const { igRedirectUri } = await load();
    // Trailing slash stripped: Meta matches the whitelist byte-for-byte, so
    // "…/callback/" and "…/callback" are two different URIs to Meta.
    expect(igRedirectUri("https://ignored.test/x")).toBe("https://pinned.example.in/api/admin/onboarding/instagram/callback");
  });
});

describe("CSRF state", () => {
  it("round-trips for the admin who started the flow", async () => {
    const { signState, verifyState } = await load();
    const now = 1_700_000_000_000;
    expect(verifyState(signState("a@b.co.in", now), "a@b.co.in", now + 1000)).toEqual({ ok: true });
  });

  it("refuses a state minted in a DIFFERENT sign-in", async () => {
    // Without this an attacker could hand a signed-in admin a callback URL
    // carrying the ATTACKER's authorization code, silently binding the
    // attacker's Instagram account into this workspace.
    const { signState, verifyState } = await load();
    const now = 1_700_000_000_000;
    const r = verifyState(signState("attacker@evil.test", now), "victim@b.co.in", now);
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("different sign-in");
  });

  it("keeps emails with dots intact", async () => {
    // The payload is "<email>.<timestamp>" and addresses are full of dots, so
    // splitting on the FIRST dot would reject every real address.
    const { signState, verifyState } = await load();
    const now = 1_700_000_000_000;
    const email = "priyesh.kumar@scaletrix.ai";
    expect(verifyState(signState(email, now), email, now)).toEqual({ ok: true });
  });

  it("expires, so a stale link can't be replayed", async () => {
    const { signState, verifyState } = await load();
    const now = 1_700_000_000_000;
    const st = signState("a@b.co.in", now);
    expect(verifyState(st, "a@b.co.in", now + 11 * 60_000).reason).toBe("expired");
    // A state from the future is equally wrong.
    expect(verifyState(signState("a@b.co.in", now + 5 * 60_000), "a@b.co.in", now).reason).toBe("expired");
  });

  it("rejects a tampered signature and malformed input", async () => {
    const { signState, verifyState } = await load();
    const now = 1_700_000_000_000;
    const st = signState("a@b.co.in", now);
    const [body] = st.split(".");
    expect(verifyState(`${body}.deadbeef`, "a@b.co.in", now).ok).toBe(false);
    expect(verifyState("garbage", "a@b.co.in", now).reason).toBe("malformed");
    expect(verifyState("", "a@b.co.in", now).reason).toBe("malformed");
  });

  it("won't sign with no secret rather than signing with an empty key", async () => {
    vi.stubEnv("ADMIN_JWT_SECRET", "");
    const { signState } = await load();
    expect(() => signState("a@b.co.in", Date.now())).toThrow(/ADMIN_JWT_SECRET/);
  });
});

describe("token exchange", () => {
  const okJson = (body: unknown, ok = true, status = 200) =>
    ({ ok, status, json: async () => body }) as unknown as Response;

  it("strips the #_ Instagram appends to the code", async () => {
    // Instagram returns the code in a browser fragment as "<code>#_". Sending it
    // through verbatim fails the exchange with a useless error.
    let sentCode = "";
    vi.stubGlobal("fetch", async (_u: unknown, init?: { body?: string }) => {
      sentCode = new URLSearchParams(init?.body ?? "").get("code") ?? "";
      return okJson({ access_token: "short-1", user_id: 123, permissions: ["instagram_business_basic"] });
    });
    const { exchangeIgCode } = await load();
    const r = await exchangeIgCode("AQB-real-code#_", "https://x.test/cb");
    expect(sentCode).toBe("AQB-real-code");
    expect(r.ok).toBe(true);
    expect(r.token).toBe("short-1");
    expect(r.userId).toBe("123");
  });

  it("reads the granted permissions whether Meta sends a list or a string", async () => {
    // This list is the only honest answer about what was granted — subscribing to
    // the `comments` webhook field succeeds even without permission to receive it.
    vi.stubGlobal("fetch", async () => okJson({ access_token: "s", permissions: "instagram_business_basic, instagram_business_manage_messages" }));
    const { exchangeIgCode } = await load();
    const r = await exchangeIgCode("c", "https://x.test/cb");
    expect(r.permissions).toEqual(["instagram_business_basic", "instagram_business_manage_messages"]);
  });

  it("surfaces Meta's own message when the exchange fails", async () => {
    vi.stubGlobal("fetch", async () => okJson({ error_message: "Invalid redirect_uri" }, false, 400));
    const { exchangeIgCode } = await load();
    const r = await exchangeIgCode("c", "https://x.test/cb");
    expect(r.ok).toBe(false);
    expect(r.error).toBe("Invalid redirect_uri");
  });

  it("refuses to try at all when the app isn't configured", async () => {
    vi.stubEnv("INSTAGRAM_APP_SECRET", "");
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    const { exchangeIgCode } = await load();
    const r = await exchangeIgCode("c", "https://x.test/cb");
    expect(r.ok).toBe(false);
    expect(r.error).toContain("INSTAGRAM_APP_SECRET");
    expect(spy).not.toHaveBeenCalled();
  });

  it("upgrades to a long-lived token — the short one dies within the hour", async () => {
    vi.stubGlobal("fetch", async (u: unknown) => {
      const url = String(u);
      expect(url).toContain("graph.instagram.com");
      expect(url).toContain("grant_type=ig_exchange_token");
      return okJson({ access_token: "long-60d", expires_in: 5_184_000 });
    });
    const { igLongLivedToken } = await load();
    const r = await igLongLivedToken("short-1");
    expect(r.token).toBe("long-60d");
    expect(r.expiresIn).toBe(5_184_000);
  });

  it("extends a long-lived token rather than letting it lapse at 60 days", async () => {
    vi.stubGlobal("fetch", async (u: unknown) => {
      expect(String(u)).toContain("grant_type=ig_refresh_token");
      return okJson({ access_token: "long-again", expires_in: 5_184_000 });
    });
    const { refreshIgToken } = await load();
    expect((await refreshIgToken("long-60d")).token).toBe("long-again");
  });

  it("never throws on a network error — the popup has to render something", async () => {
    vi.stubGlobal("fetch", async () => { throw new Error("socket hang up"); });
    const { exchangeIgCode, igLongLivedToken, refreshIgToken } = await load();
    expect((await exchangeIgCode("c", "https://x.test/cb")).error).toBe("socket hang up");
    expect((await igLongLivedToken("s")).error).toBe("socket hang up");
    expect((await refreshIgToken("l")).error).toBe("socket hang up");
  });
});
