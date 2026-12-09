// Opening a chat took 3–5 s (measured 9 Dec 2026).
//
// Two causes, both fixed here:
//   1. Production ran in Washington DC (iad1) and the database is in Singapore,
//      so every one of a dozen database calls crossed the Pacific.
//   2. Those calls ran one after another, and "fill in template text" looked up
//      the sending number once per message (10 placeholders = 10 lookups).
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), "utf8");

describe("the server runs next to the database", () => {
  it("functions are pinned to Singapore (sin1), where the Supabase project lives", () => {
    const cfg = JSON.parse(read("vercel.json"));
    expect(cfg.regions).toEqual(["sin1"]);
  });
});

// ── Opening a chat: the independent lookups run at the same time ─────────────
const g = vi.hoisted(() => ({
  started: [] as string[],
  release: [] as (() => void)[],
  needsReply: false,
  markedRead: 0,
}));
function pending<T>(name: string, value: T): Promise<T> {
  g.started.push(name);
  return new Promise(res => g.release.push(() => res(value)));
}
vi.mock("@/lib/store", async (orig) => ({
  ...(await orig<typeof import("@/lib/store")>()),
  getConversation: async () => ({ id: "c1", phone: "919800000001", name: "A", channelId: "ch1", needsReply: g.needsReply }),
  getOwnerHistory: () => pending("ownerHistory", []),
  markConversationRead: async () => { g.markedRead++; },
}));
vi.mock("@/lib/messagearchive", () => ({ historyWithArchive: () => pending("history", []) }));
vi.mock("@/lib/convbroadcasts", async (orig) => ({
  ...(await orig<typeof import("@/lib/convbroadcasts")>()),
  broadcastMessagesFor: () => pending("broadcasts", []),
  fillTemplatePlaceholders: async (m: unknown[]) => m,
  deliveryFor: async (m: unknown[]) => m,
}));
vi.mock("@/lib/audience", async (orig) => ({
  ...(await orig<typeof import("@/lib/audience")>()),
  contactIdForPhone: () => pending("contactId", "k1"),
  batchesForContact: async () => [],
}));
vi.mock("@/lib/auth", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth")>()),
  currentUser: async () => ({ email: "a@example.com", name: "", role: "admin", team: null, tenantId: "t1" }),
}));
vi.mock("@/lib/routescope", () => ({ scoped: (h: unknown) => h }));

describe("opening a chat", () => {
  beforeEach(() => { g.started = []; g.release = []; g.needsReply = false; g.markedRead = 0; });

  const open = async (url: string) => {
    const { GET } = await import("@/app/api/admin/conversations/[id]/route");
    const res = GET(new Request(url), { params: Promise.resolve({ id: "c1" }) });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    for (const r of g.release) r();
    return res;
  };

  it("opening marks the chat read", async () => {
    g.needsReply = true;
    await open("http://x/api/admin/conversations/c1");
    expect(g.markedRead).toBe(1);
  });

  it("a preload on hover (peek) does not mark it read", async () => {
    g.needsReply = true;
    await open("http://x/api/admin/conversations/c1?peek=1");
    expect(g.markedRead).toBe(0);
  });

  it("starts the thread, broadcasts, owner trail and contact lookups together", async () => {
    const { GET } = await import("@/app/api/admin/conversations/[id]/route");
    const res = GET(new Request("http://x/api/admin/conversations/c1"), { params: Promise.resolve({ id: "c1" }) });
    // Let every lookup that does not wait on another one begin.
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(new Set(g.started)).toEqual(new Set(["history", "broadcasts", "ownerHistory", "contactId"]));
    for (const r of g.release) r();
    expect((await res).status).toBe(200);
  });
});

// ── Template text: one number lookup per number, not per message ─────────────
const t = vi.hoisted(() => ({ credsCalls: [] as (string | null)[] }));
vi.mock("@/lib/channels", async (orig) => ({
  ...(await orig<typeof import("@/lib/channels")>()),
  credsFor: async (id: string | null) => { t.credsCalls.push(id); return { phoneId: `p-${id}` }; },
}));
vi.mock("@/lib/whatsapp", async (orig) => ({
  ...(await orig<typeof import("@/lib/whatsapp")>()),
  renderTemplateBody: async (name: string) => `Body of ${name}`,
}));

describe("fillTemplatePlaceholders", () => {
  beforeEach(() => { t.credsCalls = []; });

  it("looks each sending number up once, however many lines use it", async () => {
    const { fillTemplatePlaceholders } = await vi.importActual<typeof import("@/lib/convbroadcasts")>("@/lib/convbroadcasts");
    const line = (i: number, ch: string) => ({ id: `m${i}`, role: "assistant", body: `template "rnr_${i}"`, channelId: ch, createdAt: "2026-12-09T00:00:00Z" });
    const msgs = [...Array.from({ length: 8 }, (_, i) => line(i, "chA")), line(8, "chB"), line(9, "chB")];
    const out = await fillTemplatePlaceholders(msgs as never);
    expect(t.credsCalls.sort()).toEqual(["chA", "chB"]);
    expect(out.map(m => m.body)).toEqual(msgs.map((_, i) => `Body of rnr_${i}`));
  });
});

describe("Live Chat feels instant", () => {
  const page = read("src/app/admin/page.tsx");
  it("a chat opened before shows at once from memory, then refreshes", () => {
    expect(page).toContain("const cached = threadCache.get(id);");
  });
  it("hovering a chat in the list loads it ahead of the click", () => {
    expect(page).toContain("onMouseEnter={() => prefetchThread(c.id)}");
  });
  it("the 4-second refresh never stacks a request on a slow one", () => {
    expect(page).toContain("if (inFlight.current) return void (again.current = true);");
  });
});
