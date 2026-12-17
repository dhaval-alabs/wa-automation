import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("../supabase", () => ({ serviceDb: () => ({}) }));
vi.mock("../scopedclient", () => ({ scopeToBusiness: (c: unknown) => c }));
vi.mock("../mediastore", () => ({ bucketPathOf: () => null, r2PathOf: () => null }));
vi.mock("../personerase", () => ({
  removeStoredFile: async () => {},
  phoneVariants: (p: string) => { const d = p.replace(/\D/g, ""); return d.length >= 8 ? { exact: [d], last10: d.slice(-10) } : null; },
}));

const { takedownFile, takedownMessage, findMessages, orderProblem, REMOVED_NOTE } = await import("../takedown");

type Row = Record<string, unknown>;

/** A small fake of the query builder: eq / in / like filters, update, delete, select. */
function fakeDb(tables: Record<string, Row[]>, log: string[]) {
  return {
    from(table: string) {
      const rows = () => tables[table] ?? (tables[table] = []);
      const filters: ((r: Row) => boolean)[] = [];
      let patch: Row | null = null, del = false;
      const run = () => {
        const hit = rows().filter(r => filters.every(f => f(r)));
        if (patch) { for (const r of hit) Object.assign(r, patch); log.push(`update ${table} ${hit.length}`); }
        if (del) { tables[table] = rows().filter(r => !hit.includes(r)); log.push(`delete ${table} ${hit.length}`); }
        return { data: hit, error: null };
      };
      const q = {
        select: () => q,
        update: (p: Row) => { patch = p; return q; },
        delete: () => { del = true; return q; },
        eq: (c: string, v: unknown) => { filters.push(r => r[c] === v); return q; },
        in: (c: string, vs: unknown[]) => { filters.push(r => vs.includes(r[c])); return q; },
        like: (c: string, pat: string) => { const tail = pat.replace(/^%/, ""); filters.push(r => String(r[c] ?? "").includes(tail.replace(/_/g, ""))); return q; },
        order: () => q,
        limit: () => q,
        maybeSingle: async () => ({ data: run().data[0] ?? null, error: null }),
        then: (res: (v: unknown) => unknown) => Promise.resolve(run()).then(res),
      };
      return q;
    },
  } as never;
}

const pathOf = (u: string) => (u.startsWith("https://media.example/") ? u.slice("https://media.example/".length) : null);

function setup(removeFails = false) {
  const log: string[] = [];
  const tables: Record<string, Row[]> = {
    wa_media_files: [{ sha256: "s1", path: "chat/a.jpg", backend: "r2", tenant_id: "t1" }],
    wa_conv_messages: [
      { id: "m1", tenant_id: "t1", conversation_id: "c1", media_url: "https://media.example/chat/a.jpg", body: "look", role: "user", created_at: "2" },
      { id: "m2", tenant_id: "t2", conversation_id: "c9", media_url: "https://media.example/chat/a.jpg", body: "fwd", role: "assistant", created_at: "1" },
      { id: "m3", tenant_id: "t1", conversation_id: "c1", media_url: "https://media.example/chat/xa.jpg", body: "other", role: "user", created_at: "3" },
      { id: "m4", tenant_id: "t1", conversation_id: "c1", media_url: null, body: "bad words", role: "user", created_at: "4" },
    ],
    wa_conversations: [{ id: "c1", phone: "919876543210", tenant_id: "t1" }],
  };
  const db = fakeDb(tables, log);
  const removed: string[] = [];
  const deps = {
    platformDb: db, businessDb: () => db, pathOf,
    removeFile: async (r: { path: string }) => { if (removeFails) throw new Error("storage down"); removed.push(r.path); log.push(`remove ${r.path}`); },
  };
  return { tables, deps, log, removed };
}

describe("takedowns", () => {
  it("an order reference is required", () => {
    expect(orderProblem("")).toMatch(/order/);
    expect(orderProblem("  ab ")).toMatch(/order/);
    expect(orderProblem("MeitY 69A/2026/14, 17 Dec")).toBeNull();
  });

  it("a file: bytes removed first, then every message that showed it, in any business — exact path only", async () => {
    const { tables, deps, log, removed } = setup();
    const r = await takedownFile("https://media.example/chat/a.jpg", deps);
    expect(removed).toEqual(["chat/a.jpg"]);
    expect(log[0]).toBe("remove chat/a.jpg");
    expect(r).toMatchObject({ path: "chat/a.jpg", files: 1, messages: 2 });
    expect(r.tenants.sort()).toEqual(["t1", "t2"]);
    const byId = Object.fromEntries(tables.wa_conv_messages.map(m => [m.id, m]));
    expect(byId.m1.media_url).toBeNull();
    expect(byId.m2.media_url).toBeNull();
    expect(byId.m3.media_url).toBe("https://media.example/chat/xa.jpg");   // a similar path is untouched
    expect(tables.wa_media_files).toHaveLength(0);
  });

  it("if the file can't be removed, nothing else changes (so it can simply be retried)", async () => {
    const { tables, deps } = setup(true);
    await expect(takedownFile("https://media.example/chat/a.jpg", deps)).rejects.toThrow("storage down");
    expect(tables.wa_conv_messages[0].media_url).toBe("https://media.example/chat/a.jpg");
    expect(tables.wa_media_files).toHaveLength(1);
  });

  it("refuses a link that isn't one of ours", async () => {
    const { deps } = setup();
    await expect(takedownFile("https://elsewhere.example/x.jpg", deps)).rejects.toThrow(/isn't a file stored by Mindbird/);
  });

  it("a message: text replaced by the note, and its file taken down", async () => {
    const { tables, deps, removed } = setup();
    const r = await takedownMessage("t1", "m1", deps);
    expect(r.file?.path).toBe("chat/a.jpg");
    expect(removed).toEqual(["chat/a.jpg"]);
    expect(tables.wa_conv_messages.find(m => m.id === "m1")).toMatchObject({ body: REMOVED_NOTE, media_url: null });
    await takedownMessage("t1", "m4", deps);
    expect(tables.wa_conv_messages.find(m => m.id === "m4")?.body).toBe(REMOVED_NOTE);
    await expect(takedownMessage("t1", "nope", deps)).rejects.toThrow(/isn't in this business/);
  });

  it("finding lists that number's messages in that business only", async () => {
    const { deps } = setup();
    const found = await findMessages("t1", "+91 98765 43210", deps);
    expect(found.map(m => m.id).sort()).toEqual(["m1", "m3", "m4"]);
    expect(found.find(m => m.id === "m1")?.from).toBe("customer");
    await expect(findMessages("", "9876543210", deps)).rejects.toThrow();
  });

  it("the route is owner-only, needs the order, and audits every action", () => {
    const src = readFileSync(join(process.cwd(), "src/app/api/owner/takedown/route.ts"), "utf8");
    expect(src.indexOf("await isPlatformOwner()")).toBeLessThan(src.indexOf("req.json()"));
    expect(src.indexOf("orderProblem(body.order)")).toBeLessThan(src.indexOf("findMessages("));
    for (const a of ["takedown.lookup", "takedown.file", "takedown.message"]) expect(src).toContain(`"${a}"`);
  });
});
