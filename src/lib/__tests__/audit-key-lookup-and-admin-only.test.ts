// Backend audit, 9 Dec 2026 (WABA-013, WABA-014, WABA-022).
//
// WABA-013: every empty-valued query key on a key-gated route became a
// candidate credential and cost one database lookup, before any rate limit, so
// a URL of a few KB was hundreds of queries from an anonymous caller. Minted
// keys always start "mb_live_"; nothing else can match, so nothing else is
// looked up, and at most a handful are.
//
// WABA-014 / WABA-022: raising the daily send cap, deleting a batch, and
// creating or deleting Handle Hub entry points were open to any signed-in
// member. They are admin actions.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const lookups: string[] = [];
vi.mock("../supabase", () => ({
  serviceDb: () => ({
    from: () => ({
      select: () => ({
        eq: (_c: string, v: string) => ({ is: () => ({ maybeSingle: async () => { lookups.push(v); return { data: null, error: null }; } }) }),
      }),
    }),
  }),
}));

const { resolveAnyKey } = await import("../apikeys");

beforeEach(() => { lookups.length = 0; });

describe("only values shaped like a minted key are looked up (WABA-013)", () => {
  it("a URL full of junk query keys costs no database lookups", async () => {
    const junk = Array.from({ length: 300 }, (_, i) => `k${i}`).join("&");
    await resolveAnyKey(new Request(`https://app.example/api/records?${junk}`));
    expect(lookups).toHaveLength(0);
  });

  it("a real-looking key is still looked up", async () => {
    await resolveAnyKey(new Request("https://app.example/api/records", { headers: { authorization: "Bearer mb_live_abcdefghijklmnop" } }));
    expect(lookups).toHaveLength(1);
  });

  it("many mb_live_ candidates are capped", async () => {
    const many = Array.from({ length: 50 }, (_, i) => `mb_live_${"x".repeat(20)}${i}`).join("&");
    await resolveAnyKey(new Request(`https://app.example/api/records?${many}`));
    expect(lookups.length).toBeLessThanOrEqual(4);
  });
});

const src = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const handler = (file: string, method: string) => {
  const s = src(file);
  const start = s.indexOf(`export const ${method} = scoped(`);
  const next = s.indexOf("export const ", start + 10);
  return s.slice(start, next === -1 ? undefined : next);
};

describe("admin-only actions (WABA-014, WABA-022)", () => {
  it("changing the daily send cap needs the admin role", () => {
    expect(handler("src/app/api/admin/broadcast/limits/route.ts", "POST")).toMatch(/requireRoleAdmin\(\)/);
  });
  it("deleting a batch needs the admin role", () => {
    expect(handler("src/app/api/admin/batches/[id]/route.ts", "DELETE")).toMatch(/requireRoleAdmin\(\)/);
  });
  it("creating and deleting Handle Hub entry points needs the admin role", () => {
    expect(handler("src/app/api/admin/handle-hub/route.ts", "POST")).toMatch(/requireRoleAdmin\(\)/);
    expect(handler("src/app/api/admin/handle-hub/route.ts", "DELETE")).toMatch(/requireRoleAdmin\(\)/);
  });
});
