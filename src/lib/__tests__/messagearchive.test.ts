import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const T = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const CONV = "33333333-3333-4333-8333-333333333333";
const sha = (d: Uint8Array) => createHash("sha256").update(d).digest("hex");

// A tiny fake of the index query the reader makes.
let indexRows: { object_key: string; sha256: string; tenant_id: string; conversation_id: string }[] = [];
let filters: [string, unknown][] = [];
function chain() {
  const o: Record<string, unknown> = {};
  o.from = () => o; o.select = () => o;
  o.eq = (c: string, v: unknown) => { filters.push([c, v]); return o; };
  o.order = () => o;
  o.limit = async () => ({ data: indexRows.filter(r => filters.every(([c, v]) => (r as Record<string, unknown>)[c] === v)), error: null });
  return o;
}
vi.mock("../supabase", () => ({ serviceDb: () => chain(), db: () => chain() }));

const R2 = {
  R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef", R2_ACCESS_KEY_ID: "id", R2_SECRET_ACCESS_KEY: "secret",
  R2_MEDIA_BUCKET: "m", R2_STAGING_BUCKET: "s", R2_ARCHIVE_BUCKET: "mindbird-archive", R2_PUBLIC_BASE_URL: "https://media.example.test",
};

beforeEach(() => { indexRows = []; filters = []; });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("the file format", () => {
  it("packs and unpacks messages losslessly", async () => {
    const { packMessages, unpackMessages } = await import("../messagearchive");
    const rows = [{ id: "a", body: "hello, नमस्ते 👋", created_at: "2025-01-01T00:00:00Z" }, { id: "b", body: "line\nbreak", created_at: "2025-01-02T00:00:00Z" }];
    expect(unpackMessages(packMessages(rows))).toEqual(rows);
  });
  it("keys live under the business's own folder and the conversation", async () => {
    const { archiveKey } = await import("../messagearchive");
    expect(archiveKey(T, CONV, "2025-03-04T05:06:07.000Z", "f".repeat(64))).toBe(`a/${T}/${CONV}/20250304-050607-ffffffffffff.jsonl.gz`);
  });
});

describe("switched off by default", () => {
  it("needs MESSAGE_ARCHIVE=on and the archive bucket", async () => {
    const { archiveEnabled, runMessageArchive } = await import("../messagearchive");
    for (const [k, v] of Object.entries(R2)) vi.stubEnv(k, v);
    expect(archiveEnabled()).toBe(false);
    expect(await runMessageArchive()).toMatchObject({ ran: false, reason: "off" });
    vi.stubEnv("MESSAGE_ARCHIVE", "on");
    expect(archiveEnabled()).toBe(true);
    vi.stubEnv("R2_ARCHIVE_BUCKET", "");
    expect(archiveEnabled()).toBe(false);
  });
});

describe("reading the archive", () => {
  it("returns the newest messages oldest-first, de-duplicated, skipping a file that does not match its hash", async () => {
    for (const [k, v] of Object.entries(R2)) vi.stubEnv(k, v);
    const { packMessages, archivedMessages } = await import("../messagearchive");
    const f1 = packMessages([{ id: "1", created_at: "2025-01-01T00:00:00Z" }, { id: "2", created_at: "2025-01-02T00:00:00Z" }]);
    const f2 = packMessages([{ id: "2", created_at: "2025-01-02T00:00:00Z" }, { id: "3", created_at: "2025-01-03T00:00:00Z" }]);
    const bad = packMessages([{ id: "evil", created_at: "2025-01-04T00:00:00Z" }]);
    const files: Record<string, Uint8Array> = { [`a/${T}/${CONV}/2.jsonl.gz`]: f2, [`a/${T}/${CONV}/1.jsonl.gz`]: f1, [`a/${T}/${CONV}/x.jsonl.gz`]: bad };
    indexRows = [
      { object_key: `a/${T}/${CONV}/x.jsonl.gz`, sha256: "0".repeat(64), tenant_id: T, conversation_id: CONV },
      { object_key: `a/${T}/${CONV}/2.jsonl.gz`, sha256: sha(f2), tenant_id: T, conversation_id: CONV },
      { object_key: `a/${T}/${CONV}/1.jsonl.gz`, sha256: sha(f1), tenant_id: T, conversation_id: CONV },
    ];
    vi.stubGlobal("fetch", vi.fn(async (req: Request) => {
      const key = decodeURIComponent(new URL(req.url).pathname.replace("/mindbird-archive/", ""));
      return files[key] ? new Response(files[key].slice().buffer as ArrayBuffer, { status: 200 }) : new Response(null, { status: 404 });
    }));
    const out = await archivedMessages(CONV, 10, { tenantId: T });
    expect(out.map(m => m.id)).toEqual(["1", "2", "3"]);
    const two = await archivedMessages(CONV, 2, { tenantId: T });
    expect(two.map(m => m.id)).toEqual(["2", "3"]);
  });
  it("only ever reads the asked-for business's index rows, and never a file outside its folder", async () => {
    for (const [k, v] of Object.entries(R2)) vi.stubEnv(k, v);
    const { archivedMessages } = await import("../messagearchive");
    indexRows = [{ object_key: `a/${OTHER}/${CONV}/1.jsonl.gz`, sha256: "a".repeat(64), tenant_id: T, conversation_id: CONV }];
    const fetchSpy = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchSpy);
    expect(await archivedMessages(CONV, 10, { tenantId: T })).toEqual([]);
    expect(filters).toContainEqual(["tenant_id", T]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("nothing is lost on the way out", () => {
  const src = read("src/lib/messagearchive.ts");
  const fn = src.slice(src.indexOf("async function archiveBatch"), src.indexOf("export async function runMessageArchive"));
  it("writes and verifies the file, then indexes it, and only then deletes the messages", () => {
    const put = fn.indexOf("await putObject("), head = fn.indexOf("await headObject("), idx = fn.indexOf('from("wa_message_archive").insert'), del = fn.indexOf('from("wa_conv_messages").delete()');
    expect(put).toBeGreaterThan(-1);
    expect(put).toBeLessThan(head);
    expect(head).toBeLessThan(idx);
    expect(idx).toBeLessThan(del);
    expect(fn).toContain("if (idxErr) { await deleteObjects(t, [key])");
    expect(fn).toContain('.eq("tenant_id", tenantId).in("id", ids.slice(i, i + 200))');
  });
  it("never archives the company account, and follows the plan's fast-search months", () => {
    expect(src).toContain("if (tenantId === COMPANY_TENANT_ID) continue;");
    expect(src).toContain("(await limitsFor(tenantId)).fastSearchMonths");
  });
});

describe("wired in", () => {
  it("Live Chat and the CRM thread top up from the archive; the AI reply path does not", () => {
    expect(read("src/app/api/admin/conversations/[id]/route.ts")).toContain("historyWithArchive(id, 200)");
    expect(read("src/app/api/crm/thread/route.ts")).toContain("historyWithArchive(conversation.id, 200)");
    expect(read("src/lib/assistant.ts")).not.toContain("historyWithArchive");
  });
  it("the top-up takes the business from the caller's own scoped view of the conversation", () => {
    const src = read("src/lib/messagearchive.ts");
    const fn = src.slice(src.indexOf("export async function historyWithArchive"), src.indexOf("export async function allArchivedMessages"));
    expect(fn).toContain('await db().from("wa_conversations").select("id, tenant_id").eq("id", conversationId).maybeSingle()');
    expect(fn).toContain("archivedMessages(conversationId, limit - rows.length, { tenantId })");
  });
  it("store.ts, which reaches browser bundles, never imports the archive", () => {
    expect(read("src/lib/store.ts")).not.toMatch(/from "\.\/messagearchive"|import\("\.\/messagearchive"\)/);
  });
  it("merging conversations carries the archive along", () => {
    expect(read("src/lib/store.ts")).toContain('from("wa_message_archive").update({ conversation_id: intoId }).eq("conversation_id", fromId)');
  });
  it("deleting a business deletes its archive before the purge", () => {
    const del = read("src/lib/tenantdelete.ts");
    expect(del.indexOf("await deleteTenantArchive(tenantId)")).toBeGreaterThan(-1);
    expect(del.indexOf("await deleteTenantArchive(tenantId)")).toBeLessThan(del.indexOf('rpc("mindbird_purge_tenant"'));
  });
  it("the data export includes archived messages", () => {
    expect(read("src/lib/tenantexport.ts")).toContain("allArchivedMessages(tenantId)");
  });
  it("runs in the daily housekeeping", () => {
    expect(read("src/lib/retention.ts")).toContain("runMessageArchive({ now, deadlineAt: opts.deadlineAt })");
  });
  it("migration 0128: the index is per business, with row-level security", () => {
    const sql = read("supabase/migrations/0128_message_archive.sql");
    expect(sql).toContain("references wa_conversations(id) on delete cascade");
    expect(sql).toContain("alter table wa_message_archive enable row level security");
    expect(sql).toContain("using (tenant_id = current_tenant())");
  });
});

describe("no cost while the archive is unused", () => {
  it("screens read the archive only when MESSAGE_ARCHIVE is on or read", async () => {
    for (const [k, v] of Object.entries(R2)) vi.stubEnv(k, v);
    const { archiveReadable } = await import("../messagearchive");
    expect(archiveReadable()).toBe(false);
    vi.stubEnv("MESSAGE_ARCHIVE", "read");
    expect(archiveReadable()).toBe(true);
    vi.stubEnv("MESSAGE_ARCHIVE", "on");
    expect(archiveReadable()).toBe(true);
    expect(read("src/lib/messagearchive.ts")).toContain("if (rows.length >= limit || !archiveReadable()) return rows;");
  });
});
