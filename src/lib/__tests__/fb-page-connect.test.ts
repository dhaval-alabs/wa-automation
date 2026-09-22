// Self-serve Facebook Page connect — Facebook Login for Business.
//
// Adding a Messenger Page meant pasting a Page ID and a hand-made Page token.
// This is the one-click flow, and it is worth pinning because every failure here
// reports itself as "no Facebook Page found" while Meta's own dialog was happily
// listing the Pages:
//
//  • /me/accounts does not always include an inline access_token. A Page reached
//    through a Business portfolio comes back as id + name + tasks, so requiring
//    the inline token silently filtered three Pages down to zero.
//  • "Opt in to current Pages only" produces an asset-scoped grant whose Page
//    ids live in the token's granular_scopes and may not appear in /me/accounts
//    at all.
//  • A PAGE token inherits the lifetime of the user token it came from, so the
//    long-lived upgrade must happen BEFORE the Page tokens are minted.
//  • Meta rejects a whole webhook subscription when one field isn't permitted, so
//    asking for feed+messaging together let an unapproved comments permission
//    take Messenger DMs down with it.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  accounts: null as null | { data?: unknown } | { error: { message: string } },
  accountsOk: true,
  granular: null as null | { scope?: string; target_ids?: string[] }[],
  pageLookup: {} as Record<string, { id?: string; name?: string; access_token?: string } | null>,
  permissions: [] as { permission: string; status: string }[],
  permissionsOk: true,
  longLived: { ok: true, token: "long-user-token" } as { ok: boolean; token?: string },
  calls: [] as string[],
  subscribeOk: {} as Record<string, boolean>,
  subscribeCalls: [] as string[],
}));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("META_WA_APP_ID", "app-1");
  vi.stubEnv("META_APP_SECRET", "secret-1");
  h.accounts = { data: [] };
  h.accountsOk = true;
  h.granular = null;
  h.pageLookup = {};
  h.permissions = [{ permission: "pages_show_list", status: "granted" }, { permission: "pages_messaging", status: "granted" }];
  h.permissionsOk = true;
  h.longLived = { ok: true, token: "long-user-token" };
  h.calls.length = 0;
  h.subscribeOk = {};
  h.subscribeCalls.length = 0;

  vi.stubGlobal("fetch", async (input: unknown, _init?: { method?: string }) => {
    const url = String(input);
    h.calls.push(url);
    const json = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body }) as unknown as Response;

    if (url.includes("/subscribed_apps")) {
      const fields = decodeURIComponent(new URL(url).searchParams.get("subscribed_fields") ?? "");
      h.subscribeCalls.push(fields);
      const ok = !!h.subscribeOk[fields];
      return json(ok ? { success: true } : { error: { message: `(#200) ${fields} not permitted` } }, ok, ok ? 200 : 400);
    }
    if (url.includes("grant_type=fb_exchange_token")) {
      return json(h.longLived.ok ? { access_token: h.longLived.token } : { error: { message: "no" } }, h.longLived.ok, h.longLived.ok ? 200 : 400);
    }
    if (url.includes("/me/permissions")) {
      return json(h.permissionsOk ? { data: h.permissions } : { error: { message: "probe failed" } }, h.permissionsOk, h.permissionsOk ? 200 : 400);
    }
    if (url.includes("/debug_token")) {
      return json(h.granular ? { data: { granular_scopes: h.granular } } : {}, !!h.granular, h.granular ? 200 : 400);
    }
    if (url.includes("/me/accounts")) {
      return json(h.accounts, h.accountsOk, h.accountsOk ? 200 : 400);
    }
    // GET /{page-id}?fields=id,name,access_token
    const id = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
    const row = h.pageLookup[id] ?? null;
    return json(row ?? { error: { message: "no token" } }, !!row?.access_token, row?.access_token ? 200 : 400);
  });
});

const lib = () => import("../embeddedsignup");

describe("resolveFacebookPages", () => {
  it("takes the inline token when Meta supplies one", async () => {
    h.accounts = { data: [{ id: "100", name: "Alabs", access_token: "page-tok" }] };
    const { resolveFacebookPages } = await lib();
    const r = await resolveFacebookPages("user-tok");
    expect(r.ok).toBe(true);
    expect(r.pages).toEqual([{ id: "100", name: "Alabs", token: "page-tok" }]);
  });

  it("fetches the Page's own token when the listing omits it", async () => {
    // A Page reached through a Business portfolio lists as id + name only.
    // Dropping those rows turned three Pages into "no Page found".
    h.accounts = { data: [{ id: "100", name: "Alabs" }] };
    h.pageLookup["100"] = { id: "100", name: "Alabs", access_token: "page-tok" };
    const { resolveFacebookPages } = await lib();
    const r = await resolveFacebookPages("user-tok");
    expect(r.pages).toEqual([{ id: "100", name: "Alabs", token: "page-tok" }]);
  });

  it("finds a Page that only appears in granular_scopes", async () => {
    // "Opt in to current Pages only" — the Page was ticked on Meta's screen and
    // /me/accounts still came back empty.
    h.accounts = { data: [] };
    h.granular = [{ scope: "pages_messaging", target_ids: ["200"] }];
    h.pageLookup["200"] = { id: "200", name: "Scoped Page", access_token: "tok-200" };
    const { resolveFacebookPages } = await lib();
    const r = await resolveFacebookPages("user-tok");
    expect(r.pages).toEqual([{ id: "200", name: "Scoped Page", token: "tok-200" }]);
  });

  it("does not duplicate a Page listed in both sources", async () => {
    h.accounts = { data: [{ id: "100", name: "Alabs", access_token: "page-tok" }] };
    h.granular = [{ scope: "pages_messaging", target_ids: ["100"] }];
    const { resolveFacebookPages } = await lib();
    expect((await resolveFacebookPages("user-tok")).pages).toHaveLength(1);
  });

  it("says Pages were listed but no token issued — a different fix entirely", async () => {
    // Not "you have no Page": that sends someone to create a Page they already
    // have. This is a Page-role problem inside a business portfolio.
    h.accounts = { data: [{ id: "100", name: "Alabs" }] };
    h.pageLookup["100"] = null;
    const { resolveFacebookPages } = await lib();
    const r = await resolveFacebookPages("user-tok");
    expect(r.ok).toBe(false);
    expect(r.error).toContain("would not issue an access token");
    expect(r.error).toContain("Alabs");
  });

  it("reports genuinely having no Page separately", async () => {
    const { resolveFacebookPages } = await lib();
    const r = await resolveFacebookPages("user-tok");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/No Facebook Page found/);
  });

  it("ignores non-pages_ granular scopes", async () => {
    h.granular = [{ scope: "instagram_business_basic", target_ids: ["999"] }];
    const { granularPageTargets } = await lib();
    expect(await granularPageTargets("user-tok")).toEqual([]);
  });

  it("returns null — not [] — when debug_token itself fails", async () => {
    // [] would read as "no Pages granted" and blame the wrong thing.
    h.granular = null;
    const { granularPageTargets } = await lib();
    expect(await granularPageTargets("user-tok")).toBeNull();
  });
});

describe("grantedScopes / noGrantMessage", () => {
  it("lists only what Meta actually granted", async () => {
    h.permissions = [
      { permission: "pages_show_list", status: "granted" },
      { permission: "pages_read_user_content", status: "declined" },
    ];
    const { grantedScopes } = await lib();
    expect(await grantedScopes("t")).toEqual(["pages_show_list"]);
  });

  it("returns null when the probe fails, so 'unknown' never reads as 'denied'", async () => {
    h.permissionsOk = false;
    const { grantedScopes, noGrantMessage } = await lib();
    const scopes = await grantedScopes("t");
    expect(scopes).toBeNull();
    // Only a confirmed empty grant justifies blaming our own configuration.
    expect(noGrantMessage(scopes, "pages_", "Facebook Page")).toBeNull();
  });

  it("names our own app when nothing in the family was granted", async () => {
    const { noGrantMessage } = await lib();
    const m = noGrantMessage([], "pages_", "Facebook Page");
    expect(m).toContain("App Review");
    expect(m).not.toMatch(/your fault|you did/i);
  });

  it("says nothing when something WAS granted", async () => {
    const { noGrantMessage } = await lib();
    expect(noGrantMessage(["pages_show_list"], "pages_", "Facebook Page")).toBeNull();
  });
});

describe("token lifetime", () => {
  it("upgrades the user token before any Page token is derived", async () => {
    // A Page token inherits the user token's lifetime, so doing this afterwards
    // stores Page tokens that expire within the hour.
    const { exchangeForLongLivedToken } = await lib();
    const r = await exchangeForLongLivedToken("short");
    expect(r.ok).toBe(true);
    expect(r.token).toBe("long-user-token");
  });

  it("reports failure instead of silently returning the short token", async () => {
    h.longLived = { ok: false };
    const { exchangeForLongLivedToken } = await lib();
    expect((await exchangeForLongLivedToken("short")).ok).toBe(false);
  });

  it("refuses without app credentials rather than calling Meta", async () => {
    vi.stubEnv("META_APP_SECRET", "");
    const { exchangeForLongLivedToken } = await lib();
    const r = await exchangeForLongLivedToken("short");
    expect(r.ok).toBe(false);
    expect(r.error).toContain("META_APP_SECRET");
  });
});

describe("subscribePageToApp", () => {
  const MESSAGING = "messages,messaging_postbacks,messaging_optins,message_deliveries";

  it("subscribes messaging and feed when both are permitted", async () => {
    h.subscribeOk = { [`${MESSAGING},feed`]: true };
    const { subscribePageToApp } = await import("../channels");
    const r = await subscribePageToApp("100", "page-tok");
    expect(r.ok).toBe(true);
    expect(r.degraded).toBeFalsy();
    expect(h.subscribeCalls).toEqual([`${MESSAGING},feed`]);
  });

  it("keeps Messenger DMs when feed isn't permitted, instead of losing both", async () => {
    h.subscribeOk = { [MESSAGING]: true };
    const { subscribePageToApp } = await import("../channels");
    const r = await subscribePageToApp("100", "page-tok");
    expect(r.ok).toBe(true);
    expect(r.degraded).toBe(true);
    expect(r.detail).toContain("pages_read_user_content");
    expect(h.subscribeCalls).toEqual([`${MESSAGING},feed`, MESSAGING]);
  });

  it("fails honestly when even messaging is refused", async () => {
    h.subscribeOk = {};
    const { subscribePageToApp } = await import("../channels");
    const r = await subscribePageToApp("100", "page-tok");
    expect(r.ok).toBe(false);
    expect(r.degraded).toBeFalsy();
  });
});
