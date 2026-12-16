// "Which number is connected and which is not?" (15 Dec 2026)
//
// System health showed rows of red for numbers whose chats were still arriving,
// and nothing on the Numbers list said which line actually worked. Two lines
// (old Pooja and Devaki numbers) had silently dropped off Meta that day, and
// the two new ones had never finished connecting, so nothing from them reached
// Mindbird or the CRM.
//
// What this pins:
//   • Meta's answer about a number becomes ONE plain status per number:
//     connected, replies only (no payment method), can't send, not connected,
//     restricted, or not checked;
//   • a number that was never linked, or that Meta no longer finds, is "Not
//     connected" even when Meta also reports a payment block;
//   • the status route answers admins only, for this business's WhatsApp
//     numbers only, and never returns a token;
//   • the Numbers list and the Edit drawer show it.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { describeNumber, latestInbound } from "../numberstatus";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const health = (can: string, codes: [string, number][] = []) => ({
  can_send_message: can,
  entities: codes.map(([entity_type, error_code]) => ({ entity_type, can_send_message: can, errors: [{ error_code }] })),
});

describe("Meta's answer about a number, said plainly", () => {
  it("connected and able to send", () => {
    const s = describeNumber({ status: "CONNECTED", platform_type: "CLOUD_API", health_status: health("AVAILABLE") });
    expect(s.state).toBe("connected");
    expect(s.label).toBe("Connected");
  });

  it("LIMITED is still connected (Meta's normal state for a phone-app number)", () => {
    expect(describeNumber({ status: "CONNECTED", platform_type: "CLOUD_API", health_status: health("LIMITED", [["PHONE_NUMBER", 138024]]) }).state).toBe("connected");
  });

  it("blocked for a missing payment method: replies only, with what still works and where to fix it", () => {
    const s = describeNumber({ status: "CONNECTED", platform_type: "CLOUD_API", health_status: health("BLOCKED", [["WABA", 141006]]) });
    expect(s.state).toBe("replies_only");
    expect(s.label).toBe("Replies only");
    expect(s.detail).toMatch(/payment method/);
    expect(s.detail).toMatch(/24 hours/);
    expect(s.detail).toMatch(/Billing/);
  });

  // A number that also stays on the WhatsApp Business phone app is not blocked
  // from new conversations: chats started on the phone are free and still go
  // out. Only what Mindbird starts through Meta's API needs the payment method,
  // so saying "Meta blocks new conversations from this number" was wrong there.
  it("a phone-app (coexistence) number: chats from the phone still work; only what Mindbird starts is blocked", () => {
    const s = describeNumber({ status: "CONNECTED", platform_type: "CLOUD_API", health_status: health("BLOCKED", [["WABA", 141006]]) }, { coex: true });
    expect(s.state).toBe("replies_only");
    expect(s.label).toBe("Replies only");
    expect(s.detail).not.toMatch(/blocks new conversations from this number/);
    expect(s.detail).toMatch(/from the WhatsApp Business app on the phone still work and are free/);
    expect(s.detail).toMatch(/Mindbird starts/);
    expect(s.detail).toMatch(/templates, broadcasts and automations/);
    expect(s.detail).toMatch(/payment method/);
    expect(s.detail).toMatch(/24 hours/);
    expect(s.detail).toMatch(/this number's WhatsApp account/);
    expect(s.detail).toMatch(/Billing/);
  });

  it("a number that is only on Meta's API keeps the plain wording (it really can't start conversations)", () => {
    const s = describeNumber({ status: "CONNECTED", platform_type: "CLOUD_API", health_status: health("BLOCKED", [["WABA", 141006]]) }, { coex: false });
    expect(s.detail).toMatch(/blocks new conversations from this number/);
    expect(s.detail).not.toMatch(/phone/);
  });

  it("blocked for another reason: can't send, with Meta's code", () => {
    const s = describeNumber({ status: "CONNECTED", platform_type: "CLOUD_API", health_status: health("BLOCKED", [["PHONE_NUMBER", 131056]]) });
    expect(s.state).toBe("cannot_send");
    expect(s.label).toBe("Can't send");
    expect(s.detail).toMatch(/131056/);
  });

  it("Meta no longer finds the number: not connected, and how to reconnect it", () => {
    const s = describeNumber({ error: { code: 100, message: "Unsupported get request. Object with ID '1' does not exist, cannot be loaded due to missing permissions" } }, { coex: true });
    expect(s.state).toBe("not_connected");
    expect(s.label).toBe("Not connected");
    expect(s.detail).toMatch(/no longer finds/);
    // Points at the number's own Reconnect, never at "Connect existing app
    // number", which made a second entry and split the chats (15 Dec 2026).
    expect(s.detail).toMatch(/Reconnect this number/);
    expect(s.detail).toMatch(/scans a code from the WhatsApp Business app/);
    expect(s.detail).not.toMatch(/Connect existing app number/);
  });

  it("a number that was never linked is not connected, even when Meta also reports a payment block", () => {
    const s = describeNumber({ status: "PENDING", platform_type: "NOT_APPLICABLE", health_status: health("BLOCKED", [["PHONE_NUMBER", 141000], ["WABA", 141006]]) }, { coex: true });
    expect(s.state).toBe("not_connected");
    expect(s.detail).toMatch(/never finished/);
    expect(s.detail).toMatch(/CRM/);
  });

  it("a number that is not on the phone app reconnects by signing in with Facebook", () => {
    const s = describeNumber({ status: "DISCONNECTED", platform_type: "CLOUD_API" }, { coex: false });
    expect(s.state).toBe("not_connected");
    expect(s.detail).toMatch(/Reconnect this number/);
    expect(s.detail).toMatch(/sign in with Facebook/);
    expect(s.detail).not.toMatch(/scans a code/);
    expect(s.detail).not.toMatch(/Connect existing app number/);
  });

  it("restricted by Meta", () => {
    expect(describeNumber({ status: "BANNED" }).state).toBe("restricted");
  });

  it("no answer, or an error that says nothing about the number: not checked, never red", () => {
    expect(describeNumber(null).state).toBe("unknown");
    expect(describeNumber({ error: { code: 4, message: "Application request limit reached" } }).state).toBe("unknown");
    expect(describeNumber(null).label).toBe("Not checked");
  });

  it("no status word is technical", () => {
    const all = [
      describeNumber({ status: "CONNECTED", health_status: health("AVAILABLE") }),
      describeNumber({ status: "CONNECTED", health_status: health("BLOCKED", [["WABA", 141006]]) }),
      describeNumber({ error: { code: 100, message: "does not exist" } }, { coex: true }),
      describeNumber({ status: "PENDING", platform_type: "NOT_APPLICABLE" }, { coex: true }),
    ];
    for (const s of all) expect(`${s.label} ${s.detail}`).not.toMatch(/WABA|phone[_ ]?id|token|platform_type|CLOUD_API|health_status/i);
  });
});

describe("when each number last received a message", () => {
  const ids = ["a", "b", "c"];
  it("newest message per number; a number with none in a complete window is null", () => {
    const r = latestInbound([
      { channel_id: "a", created_at: "2026-12-15T10:00:00Z" },
      { channel_id: "a", created_at: "2026-12-15T09:00:00Z" },
      { channel_id: "b", created_at: "2026-12-15T08:00:00Z" },
      { channel_id: "zz", created_at: "2026-12-15T11:00:00Z" },
    ], true, ids);
    expect(r).toEqual({ a: "2026-12-15T10:00:00Z", b: "2026-12-15T08:00:00Z", c: null });
  });
  it("a cut-off window never claims 'no messages': the number is left unknown", () => {
    const r = latestInbound([{ channel_id: "a", created_at: "2026-12-15T10:00:00Z" }], false, ids);
    expect(r.a).toBe("2026-12-15T10:00:00Z");
    expect(r.c).toBeUndefined();
    expect("c" in r).toBe(false);
  });
});

// ── The route ────────────────────────────────────────────────────────────────

const H = vi.hoisted(() => ({
  role: "admin" as string | null,
  channels: [] as Record<string, unknown>[],
  meta: {} as Record<string, unknown>,
  metaCalls: [] as string[],
  messages: [] as Record<string, unknown>[],
  msgQuery: [] as string[],
}));

vi.mock("@/lib/auth", () => ({
  currentUser: async () => (H.role ? { email: "a@b.test", name: "A", role: H.role } : null),
  requireRoleAdmin: async () => H.role === "admin",
}));
vi.mock("@/lib/routescope", () => ({ scoped: <T,>(h: T) => h }));
vi.mock("@/lib/channels", () => ({ listChannels: async () => H.channels }));
vi.mock("@/lib/tenantfilter", () => ({ ownRows: (q: unknown) => { H.msgQuery.push("ownRows"); return q; } }));
vi.mock("@/lib/extfetch", () => ({
  extFetch: async (url: string) => {
    H.metaCalls.push(url);
    const id = String(url).split("/").pop()!.split("?")[0];
    return { json: async () => H.meta[id] ?? { error: { code: 100, message: "does not exist" } } };
  },
}));
vi.mock("@/lib/supabase", () => ({
  db: () => ({
    from: (t: string) => {
      H.msgQuery.push(`from:${t}`);
      const chain = {
        select: () => chain,
        eq: (k: string, v: unknown) => { H.msgQuery.push(`eq:${k}=${v}`); return chain; },
        in: (k: string, v: unknown[]) => { H.msgQuery.push(`in:${k}=${v.join(",")}`); return chain; },
        gte: () => chain,
        order: () => chain,
        limit: async () => ({ data: H.messages, error: null }),
      };
      return chain;
    },
  }),
}));

describe("GET /api/admin/channels/status", () => {
  beforeEach(() => {
    H.role = "admin"; H.metaCalls = []; H.msgQuery = [];
    H.channels = [
      { id: "ch-ok", kind: "whatsapp", name: "Ok", phoneId: "111", wabaId: "w1", token: "EAA-secret-1", coex: true, active: true },
      { id: "ch-dead", kind: "whatsapp", name: "Dead", phoneId: "222", wabaId: "w2", token: "EAA-secret-2", coex: true, active: true },
      { id: "ch-ig", kind: "instagram", name: "IG", phoneId: "", wabaId: "", token: "EAA-secret-3", coex: false, active: true },
    ];
    H.meta = { "111": { status: "CONNECTED", platform_type: "CLOUD_API", health_status: { can_send_message: "AVAILABLE" } } };
    H.messages = [{ channel_id: "ch-ok", created_at: "2026-12-15T10:00:00Z" }];
  });

  it("each WhatsApp number of this business gets one status, with no token anywhere in the answer", async () => {
    const { GET } = await import("../../app/api/admin/channels/status/route");
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(Object.keys(body.numbers).sort()).toEqual(["ch-dead", "ch-ok"]);
    expect(body.numbers["ch-ok"]).toMatchObject({ state: "connected", lastInboundAt: "2026-12-15T10:00:00Z" });
    expect(body.numbers["ch-dead"]).toMatchObject({ state: "not_connected", lastInboundAt: null });
    expect(JSON.stringify(body)).not.toMatch(/EAA-secret/);
    expect(H.metaCalls.some(u => u.includes("health_status"))).toBe(true);
  });

  it("reads messages only for this business's own numbers", async () => {
    const { GET } = await import("../../app/api/admin/channels/status/route");
    await GET();
    expect(H.msgQuery).toContain("ownRows");
    expect(H.msgQuery).toContain("in:channel_id=ch-ok,ch-dead");
    expect(H.msgQuery).toContain("eq:role=user");
  });

  it("refuses anyone who is not an admin, before asking Meta anything", async () => {
    const { GET } = await import("../../app/api/admin/channels/status/route");
    H.role = "member";
    expect((await GET()).status).toBe(403);
    H.role = null;
    expect((await GET()).status).toBe(403);
    expect(H.metaCalls).toEqual([]);
  });
});

describe("forgetNumberStatus", () => {
  it("after a reconnect the next check asks Meta again instead of using the 5-minute memory", async () => {
    H.metaCalls = [];
    H.meta = { "777": { status: "CONNECTED", platform_type: "CLOUD_API", health_status: { can_send_message: "AVAILABLE" } } };
    const { numberStatus, forgetNumberStatus } = await import("../numberstatus");
    await numberStatus({ phoneId: "777", token: "t" });
    await numberStatus({ phoneId: "777", token: "t" });
    expect(H.metaCalls.filter(u => u.includes("/777?")).length).toBe(1);
    forgetNumberStatus("777");
    await numberStatus({ phoneId: "777", token: "t" });
    expect(H.metaCalls.filter(u => u.includes("/777?")).length).toBe(2);
  });
});

describe("the Numbers screen shows it", () => {
  const page = read("src/app/admin/page.tsx");
  it("loads the statuses and shows one on every number row and in the edit drawer", () => {
    expect(page).toContain(`fetch("/api/admin/channels/status")`);
    expect(page).toMatch(/<NumberStatusBrief[^>]*status=\{numStatus\[c\.id\]\}/);
    expect(page).toMatch(/<NumberStatusLine[^>]*status=\{numStatus\[form\.id\]\}/);
  });
  it("says how many numbers are not connected, even inside a folded team group", () => {
    expect(page).toContain("NumbersStatusSummary");
    expect(page).toMatch(/not connected/);
  });
});
