// What order the inbox puts chats in, and which ones therefore exist.
//
// The list is capped at 150 rows, so the sort key is not a cosmetic choice —
// it decides what is on the page at all. Ranking on last_inbound_at alone meant
// a chat only counted as recent when the CUSTOMER had written: a counsellor
// could message someone this morning and the chat would stay buried under
// conversations last heard from weeks ago. On 7 Oct 2026, 658 of the 799
// conversations messaged in the previous week were below the cut, including one
// messaged that morning that had never had an inbound message and so sorted
// last of 3,734.
//
// PostgREST cannot order by greatest(inbound, outbound), so "activity" takes
// the top page by each column and merges. These tests pin that the merge is
// exact rather than merely plausible, and that the OTHER callers — which
// genuinely want "who wrote to us last" for the 24-hour window — are untouched.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  /** Every order column asked for, in call order. */
  ordered: [] as string[],
  limits: [] as number[],
  filters: [] as { col: string; vals: string[] }[],
}));

vi.mock("../supabase", () => ({
  db: () => ({
    from: () => {
      let col = "";
      let lim = 1000;
      const chain: Record<string, unknown> = {
        select: () => chain,
        order: (c: string) => { col = c; h.ordered.push(c); return chain; },
        limit: (n: number) => { lim = n; h.limits.push(n); return chain; },
        eq: () => chain,
        in: (c: string, v: string[]) => { h.filters.push({ col: c, vals: v }); return chain; },
        // Sort the fixture the way PostgREST would for this column: descending,
        // nulls last, then cut to the limit. The row cap is the whole point.
        then: (res: (x: { data: Record<string, unknown>[] }) => unknown) => {
          const data = [...h.rows]
            .sort((a, b) => String(b[col] ?? "").localeCompare(String(a[col] ?? "")))
            .slice(0, lim);
          return Promise.resolve(res({ data }));
        },
      };
      return chain;
    },
  }),
}));

const conv = (id: string, inAt: string | null, outAt: string | null) => ({
  id, phone: id, name: id, status: "active", bot_enabled: true,
  last_inbound_at: inAt, last_outbound_at: outAt, created_at: "2026-01-01T00:00:00Z",
});

beforeEach(() => { vi.resetModules(); h.rows = []; h.ordered = []; h.limits = []; h.filters = []; });

describe("conversationActivityAt", () => {
  it("takes whichever direction was later", async () => {
    const { conversationActivityAt } = await import("../store");
    const later = conversationActivityAt({ lastInboundAt: "2026-10-01T00:00:00Z", lastOutboundAt: "2026-10-06T00:00:00Z" });
    expect(later).toBe(Date.parse("2026-10-06T00:00:00Z"));
    expect(conversationActivityAt({ lastInboundAt: "2026-10-06T00:00:00Z", lastOutboundAt: "2026-10-01T00:00:00Z" })).toBe(later);
  });

  it("works when one side has never happened", async () => {
    const { conversationActivityAt } = await import("../store");
    expect(conversationActivityAt({ lastInboundAt: null, lastOutboundAt: "2026-10-06T00:00:00Z" }))
      .toBe(Date.parse("2026-10-06T00:00:00Z"));
    expect(conversationActivityAt({ lastInboundAt: null, lastOutboundAt: null })).toBe(0);
  });
});

describe("the inbox order (order: \"activity\")", () => {
  it("puts a chat we replied to this morning above one last heard from yesterday", async () => {
    // The exact shape from the screenshot: Daniya's row showed the preview of a
    // reply sent at 05:17 but was stamped and sorted by her 16:50 inbound the
    // previous day, so it sat below chats nothing had happened on since.
    h.rows = [
      conv("replied-today", "2026-10-06T16:50:00Z", "2026-10-07T05:17:00Z"),
      conv("heard-yesterday", "2026-10-06T18:24:00Z", "2026-10-06T18:25:00Z"),
    ];
    const { listConversations } = await import("../store");
    const got = await listConversations({ order: "activity" });
    expect(got.map(c => c.id)).toEqual(["replied-today", "heard-yesterday"]);
  });

  it("keeps a chat that has NEVER had an inbound message, if we messaged it", async () => {
    // Sorting on inbound put these last of 3,734 — a broadcast recipient who
    // has not replied yet is invisible in the inbox that is supposed to be
    // waiting for their reply.
    h.rows = [
      conv("never-replied", null, "2026-10-07T05:30:00Z"),
      conv("old-chat", "2026-09-01T00:00:00Z", "2026-09-01T00:00:00Z"),
    ];
    const { listConversations } = await import("../store");
    expect((await listConversations({ order: "activity" })).map(c => c.id))
      .toEqual(["never-replied", "old-chat"]);
  });

  it("finds a recently-messaged chat that is off the inbound page entirely", async () => {
    // The row cap is what makes this data loss rather than mis-ordering. With a
    // limit of 2, "messaged-yesterday" is 3rd by inbound and never returned by
    // that query — the outbound page is the only thing that rescues it.
    h.rows = [
      conv("chatty-a", "2026-10-06T10:00:00Z", "2026-10-06T10:00:00Z"),
      conv("chatty-b", "2026-10-06T09:00:00Z", "2026-10-06T09:00:00Z"),
      conv("messaged-yesterday", "2026-08-17T10:09:00Z", "2026-10-06T12:03:00Z"),
    ];
    const { listConversations } = await import("../store");
    const got = await listConversations({ order: "activity", limit: 2 });
    expect(got.map(c => c.id)).toEqual(["messaged-yesterday", "chatty-a"]);
  });

  it("returns each chat once, though both pages contain it", async () => {
    h.rows = [conv("both", "2026-10-06T10:00:00Z", "2026-10-06T11:00:00Z")];
    const { listConversations } = await import("../store");
    expect(await listConversations({ order: "activity" })).toHaveLength(1);
  });

  it("never returns more than the caller's limit after merging two pages", async () => {
    h.rows = Array.from({ length: 10 }, (_, i) =>
      conv(`c${i}`, `2026-10-0${(i % 9) + 1}T00:00:00Z`, `2026-10-0${(i % 9) + 1}T01:00:00Z`));
    const { listConversations } = await import("../store");
    expect(await listConversations({ order: "activity", limit: 3 })).toHaveLength(3);
  });

  it("asks the database for both columns, and applies the number scope to each", async () => {
    // A scope applied to only one of the two pages would leak another team's
    // chats through the other.
    const { listConversations } = await import("../store");
    await listConversations({ order: "activity", channelIds: ["ch-ppc"] });
    expect(h.ordered).toEqual(["last_inbound_at", "last_outbound_at"]);
    expect(h.filters).toEqual([{ col: "channel_id", vals: ["ch-ppc"] }, { col: "channel_id", vals: ["ch-ppc"] }]);
  });

  it("still short-circuits an empty scope without querying", async () => {
    const { listConversations } = await import("../store");
    expect(await listConversations({ order: "activity", channelIds: [] })).toEqual([]);
    expect(h.ordered).toEqual([]);
  });
});

describe("the default order is unchanged", () => {
  it("orders by inbound only, in one query", async () => {
    // The sequence test-contacts picker asks "who wrote to us inside the 24-hour
    // window" — for that question inbound IS the right key, and pulling in
    // outbound-only chats would fill the list with people who cannot be messaged.
    h.rows = [
      conv("replied-today", "2026-10-06T16:50:00Z", "2026-10-07T05:17:00Z"),
      conv("heard-yesterday", "2026-10-06T18:24:00Z", "2026-10-06T18:25:00Z"),
    ];
    const { listConversations } = await import("../store");
    expect((await listConversations({})).map(c => c.id)).toEqual(["heard-yesterday", "replied-today"]);
    expect(h.ordered).toEqual(["last_inbound_at"]);
  });
});
