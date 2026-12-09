// Live Chat could only find a chat from the last few hours (9 Dec 2026).
//
// The list is the 150 most recently active chats. On 9 Dec that page reached
// back 7 hours. The search box filtered only those 150 in the browser, and
// "Open chat" from Contacts looked for the number only in those 150, so any
// older chat could not be found or opened, and "Open chat" did nothing at all.
//
// Search now goes to the server and covers every chat in the person's scope,
// and "Open chat" opens by id, or asks the server when it only has a number.
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { conversationSearchOr, samePhone } from "../convsearch";

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), "utf8");

describe("conversationSearchOr", () => {
  it("is null for an empty search", () => {
    expect(conversationSearchOr("")).toBeNull();
    expect(conversationSearchOr("   ")).toBeNull();
  });

  it("searches a typed number by its last 10 digits, however it was written", () => {
    const f = conversationSearchOr("+91 98765-43210")!;
    expect(f).toContain('phone.ilike."%9876543210%"');
    expect(f).toContain('lead_phone.ilike."%9876543210%"');
    expect(f).not.toContain("name.ilike");
  });

  it("finds a number by its last few digits", () => {
    expect(conversationSearchOr("2636")).toContain('phone.ilike."%2636%"');
  });

  it("searches names too, with commas kept as text rather than filter syntax", () => {
    const f = conversationSearchOr("Smith, Jones")!;
    expect(f).toContain('name.ilike."%Smith, Jones%"');
    // Three disjuncts, no more: the comma inside the quotes did not add one.
    expect(f.split(/,(?=(?:name|phone|lead_phone)\.)/)).toHaveLength(3);
  });

  it("caps a very long search", () => {
    const f = conversationSearchOr("a".repeat(500))!;
    expect(f).toContain(`"%${"a".repeat(80)}%"`);
    expect(f).not.toContain("a".repeat(81));
  });
});

describe("samePhone", () => {
  it("matches the same number written two ways", () => {
    expect(samePhone("919876543210", "+91 98765 43210")).toBe(true);
    expect(samePhone("919876543210", "919876543211")).toBe(false);
  });
  it("never matches empty numbers", () => {
    expect(samePhone("", "")).toBe(false);
    expect(samePhone(null, "919876543210")).toBe(false);
  });
});

const h = vi.hoisted(() => ({ ors: [] as string[] }));
vi.mock("../supabase", () => ({
  db: () => ({
    from: () => {
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "order", "limit", "eq", "in"]) chain[m] = () => chain;
      chain.or = (f: string) => { h.ors.push(f); return chain; };
      chain.then = (ok: (x: { data: unknown[] }) => unknown) => Promise.resolve(ok({ data: [] }));
      return chain;
    },
  }),
  serviceDb: () => { throw new Error("not used"); },
}));

describe("listConversations search", () => {
  beforeEach(() => { h.ors = []; });

  it("searches every chat, on both halves of the activity order", async () => {
    const { listConversations } = await import("../store");
    await listConversations({ limit: 150, order: "activity", search: "98765 43210" });
    expect(h.ors).toHaveLength(2);
    for (const f of h.ors) expect(f).toBe(conversationSearchOr("98765 43210"));
  });

  it("adds no filter without a search", async () => {
    const { listConversations } = await import("../store");
    await listConversations({ limit: 150, order: "activity" });
    expect(h.ors).toHaveLength(0);
  });
});

describe("wiring", () => {
  it("the inbox route passes the search to the list", () => {
    const r = read("src/app/api/admin/conversations/route.ts");
    expect(r).toMatch(/const search = .*searchParams\.get\("search"\)/);
    expect(r).toMatch(/listConversations\(\{[^}]*search[^}]*\}\)/);
  });

  it("Live Chat sends the search box to the server", () => {
    const page = read("src/app/admin/page.tsx");
    expect(page).toContain('if (serverSearch) p.set("search", serverSearch);');
  });

  it("Open chat from a contact opens their chat by id", () => {
    const page = read("src/app/admin/page.tsx");
    expect(page).toContain('goTo("livechat", { openConversationId: p?.conversation?.id, openPhone: phone })');
  });

  it("a number not on the page is looked up on the server, and a miss is said out loud", () => {
    const page = read("src/app/admin/page.tsx");
    expect(page).toContain("/api/admin/conversations?search=${encodeURIComponent(phone)}");
    expect(page).toContain("No chat with this number yet");
  });
});
