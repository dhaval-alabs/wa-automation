// /me hands back TWO Instagram ids and only one of them ever matches a webhook.
//
//   id      — app-scoped, unique to this app+user pairing   28135964229362729
//   user_id — the Instagram professional account id         17841443643539827
//
// Inbound webhooks stamp entry.id with user_id, and getChannelByIgId matches it
// exactly. Asking Graph only for `id` stored the app-scoped one, so a connect
// looked perfect — row saved, webhooks subscribed to messages+comments, granted
// scopes recorded — and then every DM arrived, matched no channel and was
// dropped. Confirmed in production on 2026-09-01: @gaur_avpandey80 connected
// cleanly and Live Chat stayed on "Instagram 0".
//
// So the id is pinned here, and so is the repair: a row already written with the
// wrong id must heal itself rather than needing someone to guess that
// reconnecting would fix it.
import { describe, it, expect, vi, beforeEach } from "vitest";

const APP_SCOPED = "28135964229362729";
const WEBHOOK_ID = "17841443643539827";

const h = vi.hoisted(() => ({
  me: {} as Record<string, unknown>,
  meOk: true,
  rows: [] as Record<string, unknown>[],
  probeOwner: null as string | null,     // which account the probed token can read
  updates: [] as { id: string; ig_user_id: string }[],
  updateError: null as string | null,
  subscribeOk: {} as Record<string, boolean>,
  subscribeCalls: [] as string[],
}));

vi.mock("../supabase", () => ({
  db: () => ({
    from: () => {
      const b: Record<string, unknown> = {
        select: () => b,
        eq: () => b,
        neq: () => b,
        limit: async () => ({ data: h.rows, error: null }),
        update: (row: Record<string, unknown>) => ({
          eq: async (_c: string, id: string) => {
            if (h.updateError) return { error: { message: h.updateError } };
            h.updates.push({ id, ig_user_id: row.ig_user_id as string });
            return { error: null };
          },
        }),
      };
      return b;
    },
  }),
}));

beforeEach(() => {
  vi.resetModules();
  h.me = { id: APP_SCOPED, user_id: WEBHOOK_ID, username: "gaur_avpandey80" };
  h.meOk = true;
  h.rows = [];
  h.probeOwner = null;
  h.updates.length = 0;
  h.updateError = null;
  h.subscribeOk = { "messages,comments": true, messages: true };
  h.subscribeCalls.length = 0;

  vi.stubGlobal("fetch", async (input: unknown, _init?: { method?: string }) => {
    const url = String(input);
    if (url.includes("/subscribed_apps")) {
      const fields = decodeURIComponent(new URL(url).searchParams.get("subscribed_fields") ?? "");
      h.subscribeCalls.push(fields);
      const ok = !!h.subscribeOk[fields];
      return { ok, status: ok ? 200 : 400, json: async () => ok ? { success: true } : { error: { message: `(#10) ${fields} not permitted` } } } as unknown as Response;
    }
    if (url.includes("/me?")) {
      return { ok: h.meOk, status: h.meOk ? 200 : 400, json: async () => h.meOk ? h.me : { error: { message: "bad token" } } } as unknown as Response;
    }
    // The repair probe: GET /{account-id} with a candidate channel's token.
    const id = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
    const tok = new URL(url).searchParams.get("access_token") ?? "";
    const owns = h.probeOwner === tok && id === WEBHOOK_ID;
    return { ok: owns, status: owns ? 200 : 400, json: async () => owns ? { id, username: "x" } : { error: { message: "not authorized" } } } as unknown as Response;
  });
});

describe("resolveIgAccountId", () => {
  it("stores the id webhooks actually use, not the app-scoped one", async () => {
    const { resolveIgAccountId } = await import("../channels");
    const r = await resolveIgAccountId("tok");
    expect(r.id).toBe(WEBHOOK_ID);          // entry.id — the only one that matches
    expect(r.appScopedId).toBe(APP_SCOPED);  // kept, so a wrong row can be repaired
    expect(r.username).toBe("gaur_avpandey80");
  });

  it("asks Graph for user_id at all — the field the old call omitted", async () => {
    let asked = "";
    const prev = globalThis.fetch;
    vi.stubGlobal("fetch", async (u: unknown) => {
      asked = String(u);
      return (prev as (i: unknown) => Promise<Response>)(u);
    });
    const { resolveIgAccountId } = await import("../channels");
    await resolveIgAccountId("tok");
    expect(asked).toContain("user_id");
  });

  it("falls back to the app-scoped id rather than failing when user_id is absent", async () => {
    // Better a channel that might need repair than a connect that refuses.
    h.me = { id: APP_SCOPED, username: "x" };
    const { resolveIgAccountId } = await import("../channels");
    expect((await resolveIgAccountId("tok")).id).toBe(APP_SCOPED);
  });

  it("reports an error instead of inventing an id", async () => {
    h.meOk = false;
    const { resolveIgAccountId } = await import("../channels");
    const r = await resolveIgAccountId("tok");
    expect(r.id).toBeUndefined();
    expect(r.error).toBe("bad token");
  });
});

describe("repairIgChannelId", () => {
  it("rewrites the row whose token actually owns the account", async () => {
    h.rows = [
      { id: "ch-other", kind: "instagram", ig_user_id: "999", access_token: "tok-other", active: true },
      { id: "ch-broken", kind: "instagram", ig_user_id: APP_SCOPED, access_token: "tok-real", active: true },
    ];
    h.probeOwner = "tok-real";
    const { repairIgChannelId } = await import("../channels");
    const ch = await repairIgChannelId(WEBHOOK_ID);
    expect(ch?.id).toBe("ch-broken");
    expect(ch?.igUserId).toBe(WEBHOOK_ID);
    expect(h.updates).toEqual([{ id: "ch-broken", ig_user_id: WEBHOOK_ID }]);
  });

  it("identifies the channel by AUTHORIZATION, not by comparing ids", async () => {
    // The bug is not knowing which id /me returns, so re-deriving the id from the
    // same call would repeat the mistake. Only the token that can READ the
    // account is proof — here the wrong channel's id happens to look plausible.
    h.rows = [{ id: "ch-decoy", kind: "instagram", ig_user_id: "17841000000000000", access_token: "tok-decoy", active: true }];
    h.probeOwner = "tok-real";                    // no candidate owns it
    const { repairIgChannelId } = await import("../channels");
    expect(await repairIgChannelId(WEBHOOK_ID)).toBeNull();
    expect(h.updates).toEqual([]);
  });

  it("returns null rather than throwing when nothing can be repaired", async () => {
    h.rows = [];
    const { repairIgChannelId } = await import("../channels");
    await expect(repairIgChannelId(WEBHOOK_ID)).resolves.toBeNull();
  });

  it("does not claim success when the rewrite fails", async () => {
    h.rows = [{ id: "ch-broken", kind: "instagram", ig_user_id: APP_SCOPED, access_token: "tok-real", active: true }];
    h.probeOwner = "tok-real";
    h.updateError = "permission denied";
    const { repairIgChannelId } = await import("../channels");
    expect(await repairIgChannelId(WEBHOOK_ID)).toBeNull();
  });

  it("ignores an empty incoming id", async () => {
    const { repairIgChannelId } = await import("../channels");
    expect(await repairIgChannelId("")).toBeNull();
  });
});

describe("subscribeIgToApp", () => {
  it("subscribes messages and comments when both are permitted", async () => {
    const { subscribeIgToApp } = await import("../channels");
    const r = await subscribeIgToApp(WEBHOOK_ID, "tok");
    expect(r.ok).toBe(true);
    expect(r.degraded).toBeFalsy();
    expect(h.subscribeCalls).toEqual(["messages,comments"]);
  });

  it("keeps DMs when comments isn't approved, instead of losing both", async () => {
    // Meta rejects the WHOLE subscription if one field isn't permitted, so asking
    // for both at once meant a pending comments review silently cost the account
    // its DMs — the thing it was connected for.
    h.subscribeOk = { "messages,comments": false, messages: true };
    const { subscribeIgToApp } = await import("../channels");
    const r = await subscribeIgToApp(WEBHOOK_ID, "tok");
    expect(r.ok).toBe(true);
    expect(r.degraded).toBe(true);
    expect(r.detail).toContain("instagram_business_manage_comments");
    expect(h.subscribeCalls).toEqual(["messages,comments", "messages"]);
  });

  it("fails honestly when even messages is refused", async () => {
    h.subscribeOk = { "messages,comments": false, messages: false };
    const { subscribeIgToApp } = await import("../channels");
    const r = await subscribeIgToApp(WEBHOOK_ID, "tok");
    expect(r.ok).toBe(false);
    expect(r.degraded).toBeFalsy();
  });
});
