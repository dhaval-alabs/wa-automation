// Your profile: name, job title and photo, edited by the person themselves (16 Dec 2026).
//
// What this pins:
//   • who is being edited comes from the session only, never from the request;
//   • a photo must be an image this business uploaded through Mindbird's own
//     storage, at most 2 MB; any other link is refused, and the saved link is
//     the one rebuilt from the storage record, not the one sent;
//   • the server-only owner account has no profile row and is never given one;
//   • before migration 0137, names still save and a photo gets a plain answer.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ownMediaSha, cleanProfile, PHOTO_MAX_BYTES } from "../profile";

const T = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-2222-4333-8444-555555555555";
const SHA = "a".repeat(64);

describe("ownMediaSha: only this business's stored files", () => {
  it("reads the file's fingerprint from a stored link (R2 and Supabase)", () => {
    expect(ownMediaSha(`https://media.mindbird.ai/t/${T}/${SHA}/photo.jpg`, T)).toBe(SHA);
    expect(ownMediaSha(`https://x.supabase.co/storage/v1/object/public/wa-uploads/t/${T}/${SHA}/me.png`, T)).toBe(SHA);
    expect(ownMediaSha(`https://media.mindbird.ai/t/${T.toUpperCase()}/${SHA}/photo.jpg`, T)).toBe(SHA);
  });
  it("refuses another business's file, plain web links and anything that isn't https", () => {
    expect(ownMediaSha(`https://media.mindbird.ai/t/${OTHER}/${SHA}/photo.jpg`, T)).toBeNull();
    expect(ownMediaSha("https://example.com/me.jpg", T)).toBeNull();
    expect(ownMediaSha(`http://media.mindbird.ai/t/${T}/${SHA}/photo.jpg`, T)).toBeNull();
    expect(ownMediaSha("javascript:alert(1)", T)).toBeNull();
    expect(ownMediaSha(42, T)).toBeNull();
    expect(ownMediaSha(`https://media.mindbird.ai/t/${T}/${"z".repeat(64)}/photo.jpg`, T)).toBeNull();
  });
});

describe("cleanProfile", () => {
  it("trims the name and title", () => {
    expect(cleanProfile({ name: "  Priya  ", title: " Sales lead " })).toEqual({ ok: true, name: "Priya", title: "Sales lead" });
  });
  it("only touches what was sent", () => {
    expect(cleanProfile({ title: "Ops" })).toEqual({ ok: true, title: "Ops" });
    expect(cleanProfile({})).toEqual({ ok: true });
  });
  it("needs a name, and keeps both short", () => {
    expect(cleanProfile({ name: "   " })).toMatchObject({ ok: false, error: expect.stringMatching(/name/i) });
    expect(cleanProfile({ name: "x".repeat(61) })).toMatchObject({ ok: false });
    expect(cleanProfile({ title: "x".repeat(61) })).toMatchObject({ ok: false });
    expect(cleanProfile({ name: 7 })).toMatchObject({ ok: false });
  });
  it("drops control characters", () => {
    expect(cleanProfile({ name: "Pri\u0000ya\n" })).toEqual({ ok: true, name: "Priya" });
  });
});

// ── The route ──────────────────────────────────────────────────────────────
type Row = Record<string, unknown>;
const H = vi.hoisted(() => ({
  user: null as null | { email: string; name: string; role: string; tenantId: string },
  row: null as Row | null,
  ledger: null as Row | null,
  updates: [] as { table: string; patch: Row; filters: string[] }[],
  reads: [] as { table: string; filters: string[] }[],
  updateError: null as null | { code: string; message: string },
}));
vi.mock("@/lib/auth", () => ({ currentUser: async () => H.user }));
vi.mock("@/lib/routescope", () => ({ scoped: <F,>(h: F) => h }));
vi.mock("@/lib/mediastore", () => ({
  backendFor: (name: string) => (name === "r2" ? { publicUrl: (p: string) => `https://media.mindbird.ai/${p}` } : null),
}));
vi.mock("@/lib/supabase", () => ({
  db: () => ({
    from(table: string) {
      const filters: string[] = [];
      let patch: Row | null = null;
      const chain = {
        select() {
          if (patch) {
            H.updates.push({ table, patch, filters });
            return Promise.resolve(H.updateError ? { data: null, error: H.updateError } : { data: H.row ? [{ id: "u1" }] : [], error: null });
          }
          return chain;
        },
        eq(k: string, v: unknown) { filters.push(`${k}=${v}`); return chain; },
        update(p: Row) { patch = p; return chain; },
        async maybeSingle() {
          H.reads.push({ table, filters });
          return { data: table === "wa_users" ? H.row : H.ledger, error: null };
        },
      };
      return chain;
    },
  }),
}));

const { GET, PATCH } = await import("../../app/api/admin/profile/route");
const patch = (body: unknown) => PATCH(new Request("http://x/api/admin/profile", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
const photo = `https://media.mindbird.ai/t/${T}/${SHA}/me.jpg`;

beforeEach(() => {
  H.user = { email: "priya@biz.test", name: "Priya", role: "member", tenantId: T };
  H.row = { id: "u1", email: "priya@biz.test", name: "Priya", title: "Sales", avatar_url: null };
  H.ledger = { path: `t/${T}/${SHA}/me.jpg`, backend: "r2", mime: "image/jpeg", bytes: 120_000 };
  H.updates = []; H.reads = []; H.updateError = null;
});

describe("GET /api/admin/profile", () => {
  it("no session: 401", async () => {
    H.user = null;
    expect((await GET()).status).toBe(401);
  });
  it("your own row, by your session's email", async () => {
    const r = await (await GET()).json();
    expect(r).toMatchObject({ email: "priya@biz.test", name: "Priya", title: "Sales", avatarUrl: null, editable: true });
    expect(H.reads[0]).toEqual({ table: "wa_users", filters: ["email=priya@biz.test"] });
  });
  it("the server-only owner account: shown, not editable", async () => {
    H.row = null;
    const r = await (await GET()).json();
    expect(r).toMatchObject({ email: "priya@biz.test", editable: false });
  });
});

describe("PATCH /api/admin/profile", () => {
  it("no session: 401, nothing saved", async () => {
    H.user = null;
    expect((await patch({ name: "X" })).status).toBe(401);
    expect(H.updates).toEqual([]);
  });
  it("saves your name and title on your own row, whatever the request says about who you are", async () => {
    const res = await patch({ name: " Priya S ", title: "Lead", email: "boss@biz.test", id: "someone-else" });
    expect(res.status).toBe(200);
    expect(H.updates).toEqual([{ table: "wa_users", patch: { name: "Priya S", title: "Lead" }, filters: ["email=priya@biz.test"] }]);
  });
  it("an empty name is refused in plain words", async () => {
    const res = await patch({ name: "" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/name/i);
    expect(H.updates).toEqual([]);
  });
  it("a photo from this business's storage is saved as the link rebuilt from the storage record", async () => {
    const res = await patch({ avatarUrl: `${photo}?x=1` });
    expect(res.status).toBe(200);
    expect(H.reads.find(r => r.table === "wa_media_files")?.filters).toEqual([`sha256=${SHA}`]);
    expect(H.updates[0].patch).toEqual({ avatar_url: photo });
  });
  it.each([
    ["another business's file", `https://media.mindbird.ai/t/${OTHER}/${SHA}/me.jpg`, null],
    ["a link from anywhere else", "https://example.com/me.jpg", null],
    ["a file Mindbird has no record of", photo, "no-ledger"],
    ["a file that isn't a photo", photo, { mime: "application/pdf" }],
    ["a photo over 2 MB", photo, { bytes: PHOTO_MAX_BYTES + 1 }],
  ] as const)("refuses %s", async (_n, url, ledger) => {
    if (ledger === "no-ledger") H.ledger = null;
    else if (ledger) H.ledger = { ...H.ledger!, ...ledger };
    const res = await patch({ avatarUrl: url });
    expect(res.status).toBe(400);
    expect(H.updates).toEqual([]);
  });
  it("removing the photo", async () => {
    expect((await patch({ avatarUrl: null })).status).toBe(200);
    expect(H.updates[0].patch).toEqual({ avatar_url: null });
  });
  it("the server-only owner account has no row: told so, nothing created", async () => {
    H.row = null;
    const res = await patch({ name: "Owner" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/server/i);
  });
  it("before the database update, a photo gets a plain answer", async () => {
    H.updateError = { code: "PGRST204", message: "Could not find the 'avatar_url' column of 'wa_users' in the schema cache" };
    const res = await patch({ avatarUrl: photo });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/database update/i);
  });
});
