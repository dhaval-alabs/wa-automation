// Erasing one person (DPDP Act s.12, via the business as Data Fiduciary).
//
// Runs erasePerson against a small in-memory table store that understands the
// handful of query shapes it uses, wrapped in the REAL scopeToBusiness, so the
// "only this business" guarantee is exercised rather than assumed.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { erasePerson, phoneVariants, eraseSummary, ERASE_STEPS, NOT_ERASED, type EraseDeps } from "../personerase";
import { scopeToBusiness, BUSINESS_TABLES, PLATFORM_TABLES } from "../scopedclient";

type Row = Record<string, unknown>;
const T1 = "11111111-1111-1111-1111-111111111111";
const T2 = "22222222-2222-2222-2222-222222222222";

function valueOf(row: Row, col: string): unknown {
  if (col.includes("->>")) {
    const [c, k] = col.split("->>");
    return (row[c] as Row | undefined)?.[k];
  }
  return row[col];
}

/** Just enough of the Supabase builder for erasePerson. */
function memDb(tables: Record<string, Row[]>, opts: { failSelect?: string; failDelete?: string } = {}) {
  const ops: string[] = [];
  function from(table: string) {
    tables[table] ??= [];
    const filters: ((r: Row) => boolean)[] = [];
    let mode: "select" | "delete" | "upsert" = "select";
    let limit = Infinity;
    let upsertRow: Row | null = null;
    const b = {
      select() { mode = mode === "delete" ? "delete" : "select"; return b; },
      delete() { mode = "delete"; return b; },
      upsert(row: Row) { mode = "upsert"; upsertRow = row; return b; },
      eq(c: string, v: unknown) { filters.push(r => valueOf(r, c) === v); return b; },
      in(c: string, vs: unknown[]) { filters.push(r => vs.includes(valueOf(r, c))); return b; },
      like(c: string, p: string) {
        const re = new RegExp("^" + p.split("%").map(s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
        filters.push(r => typeof r[c] === "string" && re.test(r[c] as string)); return b;
      },
      limit(n: number) { limit = n; return b; },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) {
        return Promise.resolve().then(() => {
          if (mode === "select" && opts.failSelect === table) return { data: null, error: { message: "boom" } };
          if (mode === "delete" && opts.failDelete === table) return { data: null, error: { message: "boom" }, count: null };
          const hit = (r: Row) => filters.every(f => f(r));
          if (mode === "select") return { data: tables[table].filter(hit).slice(0, limit), error: null };
          if (mode === "delete") {
            const gone = tables[table].filter(hit);
            tables[table] = tables[table].filter(r => !hit(r));
            ops.push(`delete ${table} ${gone.length}`);
            return { data: null, error: null, count: gone.length };
          }
          const r = upsertRow!;
          tables[table] = tables[table].filter(x => !(x.tenant_id === r.tenant_id && x.phone === r.phone));
          tables[table].push(r);
          return { data: null, error: null };
        }).then(res, rej);
      },
    };
    return b;
  }
  return { client: { from }, ops };
}

function deps(db: unknown, over: Partial<EraseDeps> = {}) {
  const removed: string[] = [];
  const archiveDeleted: string[] = [];
  const d: EraseDeps = {
    db: db as EraseDeps["db"],
    removeFile: async f => { removed.push(f.path); },
    readArchive: async () => [],
    deleteArchive: async keys => { archiveDeleted.push(...keys); return keys.length; },
    pathOf: url => url.startsWith("https://media.example/") ? url.slice("https://media.example/".length) : null,
    ...over,
  };
  return { d, removed, archiveDeleted };
}

/** Two people in T1 and the same number in T2. */
function world(): Record<string, Row[]> {
  return {
    contacts: [
      { id: "c1", tenant_id: T1, phone: "919876543210" },
      { id: "c2", tenant_id: T1, phone: "919000000002" },
      { id: "c9", tenant_id: T2, phone: "919876543210" },
    ],
    wa_conversations: [
      { id: "v1", tenant_id: T1, phone: "919876543210", lead_phone: null },
      { id: "v1ig", tenant_id: T1, phone: "17841400000000001", lead_phone: "919876543210" },
      { id: "v2", tenant_id: T1, phone: "919000000002", lead_phone: null },
      { id: "v9", tenant_id: T2, phone: "919876543210", lead_phone: null },
    ],
    wa_conv_messages: [
      { id: "m1", tenant_id: T1, conversation_id: "v1", body: "hi", media_url: "https://media.example/t/a/selfie.jpg" },
      { id: "m2", tenant_id: T1, conversation_id: "v1", body: "brochure?", media_url: "https://media.example/t/a/brochure.pdf" },
      { id: "m3", tenant_id: T1, conversation_id: "v2", body: "send it", media_url: "https://media.example/t/a/brochure.pdf" },
      { id: "m4", tenant_id: T1, conversation_id: "v1ig", body: "story", media_url: "https://media.example/t/a/shared.jpg" },
      { id: "m5", tenant_id: T1, conversation_id: "v2", body: "same pic", media_url: "https://media.example/t/a/shared.jpg" },
      { id: "m6", tenant_id: T1, conversation_id: "v1", body: "price list", media_url: "https://media.example/t/a/pricelist.pdf" },
      { id: "m9", tenant_id: T2, conversation_id: "v9", body: "other business", media_url: null },
    ],
    wa_media_files: [
      { tenant_id: T1, sha256: "s1", path: "t/a/selfie.jpg", backend: "r2", source: "chat" },
      { tenant_id: T1, sha256: "s2", path: "t/a/brochure.pdf", backend: "r2", source: "chat" },
      { tenant_id: T1, sha256: "s3", path: "t/a/shared.jpg", backend: "r2", source: "chat" },
      { tenant_id: T1, sha256: "s4", path: "t/a/pricelist.pdf", backend: "r2", source: "portal" },
    ],
    wa_send_log: [
      { tenant_id: T1, phone: "919876543210", recipient_name: "Ravi" },
      { tenant_id: T1, phone: "919000000002", recipient_name: "Asha" },
      { tenant_id: T2, phone: "919876543210", recipient_name: "Ravi" },
    ],
    wa_contact_events: [{ tenant_id: T1, phone10: "9876543210", event: "replied" }],
    wa_crm_sync: [{ tenant_id: T1, kind: "wa", payload: { phone: "919876543210", text: "hi" } }],
    wa_ig_follow_gates: [{ tenant_id: T1, igsid: "17841400000000001", rule_id: "r" }],
    wa_batch_members: [{ tenant_id: T1, contact_id: "c1", batch_id: "b" }, { tenant_id: T1, contact_id: "c2", batch_id: "b" }],
    wa_message_archive: [{ tenant_id: T1, conversation_id: "v1", object_key: `a/${T1}/v1/2026-01.gz` }],
    wa_optouts: [{ tenant_id: T1, phone: "9876543210", reason: "inbound STOP" }],
  };
}

describe("phoneVariants", () => {
  it("covers the forms a number is stored in", () => {
    expect(phoneVariants("+91 98765 43210")).toEqual({
      exact: ["919876543210", "9876543210", "+919876543210", "+9876543210"], last10: "9876543210",
    });
    expect(phoneVariants("9876543210")!.exact).toContain("919876543210");
  });
  it("refuses something that is not a number", () => {
    expect(phoneVariants("abc")).toBeNull();
    expect(phoneVariants("12345")).toBeNull();
  });
});

describe("erasePerson", () => {
  it("erases the person in this business and nobody else", async () => {
    const t = world();
    const { client } = memDb(t);
    const { d } = deps(scopeToBusiness(client, T1));
    const r = await erasePerson({ tenantId: T1, phone: "9876543210", keepDoNotContact: true }, d);

    expect(r.failed).toEqual([]);
    expect(r.conversations).toBe(2);              // WhatsApp + the Instagram chat that captured the number
    expect(r.contacts).toBe(1);
    expect(r.messages).toBe(4);
    expect(t.contacts.map(c => c.id).sort()).toEqual(["c2", "c9"]);
    expect(t.wa_conversations.map(c => c.id).sort()).toEqual(["v2", "v9"]);
    expect(t.wa_conv_messages.map(m => m.id).sort()).toEqual(["m3", "m5", "m9"]);
    expect(t.wa_send_log.map(s => `${s.tenant_id === T1 ? "T1" : "T2"}:${s.recipient_name}`).sort()).toEqual(["T1:Asha", "T2:Ravi"]);
    expect(t.wa_contact_events).toEqual([]);
    expect(t.wa_crm_sync).toEqual([]);           // a CRM push not yet made must not carry them out afterwards
    expect(t.wa_ig_follow_gates).toEqual([]);    // keyed by the linked Instagram chat's id
    expect(t.wa_batch_members.map(m => m.contact_id)).toEqual(["c2"]);
    expect(t.wa_message_archive).toEqual([]);
  });

  it("matches a number typed without the country code to rows stored with it", async () => {
    const t = world();
    const { client } = memDb(t);
    await erasePerson({ tenantId: T1, phone: "98765 43210", keepDoNotContact: true }, deps(scopeToBusiness(client, T1)).d);
    expect(t.contacts.some(c => c.id === "c1")).toBe(false);
  });

  it("removes only the files the person sent that nobody else's chat links, never the business's uploads", async () => {
    const t = world();
    const { client } = memDb(t);
    const { d, removed } = deps(scopeToBusiness(client, T1));
    const r = await erasePerson({ tenantId: T1, phone: "919876543210", keepDoNotContact: true }, d);
    expect(removed).toEqual(["t/a/selfie.jpg"]);
    expect(r.files).toBe(1);
    expect(t.wa_media_files.map(f => f.sha256).sort()).toEqual(["s2", "s3", "s4"]);
  });

  it("deletes the archived message files, and finds files linked only from the archive", async () => {
    const t = world();
    t.wa_media_files.push({ tenant_id: T1, sha256: "s5", path: "t/a/old-voice.ogg", backend: "r2", source: "chat" });
    const { client } = memDb(t);
    const { d, removed, archiveDeleted } = deps(scopeToBusiness(client, T1), {
      readArchive: async id => id === "v1" ? [{ id: "old", media_url: "https://media.example/t/a/old-voice.ogg" }] : [],
    });
    const r = await erasePerson({ tenantId: T1, phone: "919876543210", keepDoNotContact: true }, d);
    expect(archiveDeleted).toEqual([`a/${T1}/v1/2026-01.gz`]);
    expect(r.archiveFiles).toBe(1);
    expect(removed).toContain("t/a/old-voice.ogg");
  });

  it("keeps the number on the do-not-contact list by default", async () => {
    const t = world();
    t.wa_optouts = [];
    const { client } = memDb(t);
    const r = await erasePerson({ tenantId: T1, phone: "919876543210", keepDoNotContact: true }, deps(scopeToBusiness(client, T1)).d);
    expect(r.keptOnDoNotContact).toBe(true);
    expect(t.wa_optouts).toEqual([{ tenant_id: T1, phone: "9876543210", reason: "erased on request" }]);
  });

  it("removes the do-not-contact entry too when the admin chooses that", async () => {
    const t = world();
    const { client } = memDb(t);
    await erasePerson({ tenantId: T1, phone: "919876543210", keepDoNotContact: false }, deps(scopeToBusiness(client, T1)).d);
    expect(t.wa_optouts).toEqual([]);
  });

  it("stops before touching any row when a file cannot be removed, and a second run finishes", async () => {
    const t = world();
    const { client, ops } = memDb(t);
    const scoped = scopeToBusiness(client, T1);
    const r = await erasePerson({ tenantId: T1, phone: "919876543210", keepDoNotContact: true },
      deps(scoped, { removeFile: async () => { throw new Error("storage said no"); } }).d);
    expect(r.stoppedBeforeRows).toBe(true);
    expect(r.failed.join(" ")).toMatch(/selfie\.jpg/);
    expect(ops).toEqual([]);
    expect(t.contacts.some(c => c.id === "c1")).toBe(true);

    const again = await erasePerson({ tenantId: T1, phone: "919876543210", keepDoNotContact: true }, deps(scoped).d);
    expect(again.failed).toEqual([]);
    expect(t.contacts.some(c => c.id === "c1")).toBe(false);
  });

  it("stops before touching any row when the archive cannot be deleted", async () => {
    const t = world();
    const { client, ops } = memDb(t);
    const r = await erasePerson({ tenantId: T1, phone: "919876543210", keepDoNotContact: true },
      deps(scopeToBusiness(client, T1), { deleteArchive: async () => { throw new Error("not configured"); } }).d);
    expect(r.stoppedBeforeRows).toBe(true);
    expect(ops.filter(o => !o.startsWith("delete wa_media_files"))).toEqual([]);
    expect(t.wa_message_archive).toHaveLength(1);
  });

  it("deletes nothing when the person cannot be looked up", async () => {
    const t = world();
    const { client, ops } = memDb(t, { failSelect: "wa_conversations" });
    await expect(erasePerson({ tenantId: T1, phone: "919876543210", keepDoNotContact: true }, deps(scopeToBusiness(client, T1)).d))
      .rejects.toThrow(/wa_conversations/);
    expect(ops).toEqual([]);
  });

  it("reports a table that failed and still erases the rest, so a rerun can finish", async () => {
    const t = world();
    const { client } = memDb(t, { failDelete: "wa_send_log" });
    const r = await erasePerson({ tenantId: T1, phone: "919876543210", keepDoNotContact: true }, deps(scopeToBusiness(client, T1)).d);
    expect(r.failed).toEqual(["wa_send_log (boom)"]);
    expect(t.contacts.some(c => c.id === "c1")).toBe(false);
  });

  it("refuses a missing business or a bad number before reading anything", async () => {
    const { client, ops } = memDb(world());
    await expect(erasePerson({ tenantId: "", phone: "919876543210", keepDoNotContact: true }, deps(client).d)).rejects.toThrow();
    await expect(erasePerson({ tenantId: T1, phone: "x", keepDoNotContact: true }, deps(client).d)).rejects.toThrow();
    expect(ops).toEqual([]);
  });
});

describe("eraseSummary", () => {
  it("names only the last four digits", () => {
    const s = eraseSummary("919876543210", { conversations: 2, contacts: 1, messages: 4, files: 1, archiveFiles: 1, removed: {}, failed: [], keptOnDoNotContact: true, stoppedBeforeRows: false });
    expect(s).toBe("erased …3210: 2 chats, 4 messages, 2 files; number kept on the do-not-contact list");
    expect(s).not.toMatch(/98765/);
  });
});

// A new table that stores a person's number, chat or contact must be erased
// here or named in NOT_ERASED with a reason — otherwise "erase" quietly stops
// meaning everything.
describe("every table that can hold a person is accounted for", () => {
  it("matches the migrations", () => {
    const dir = join(process.cwd(), "supabase/migrations");
    const personCols = new Set(["phone", "phone10", "lead_phone", "conversation_id", "contact_id", "igsid", "matched_wa_id", "recipient_name"]);
    const live = new Set([...BUSINESS_TABLES, ...PLATFORM_TABLES]);
    const found = new Map<string, Set<string>>();
    // A table whose only person column is a foreign key to the chat or the
    // contact with ON DELETE CASCADE is erased by the database itself when
    // erase deletes that chat or contact (team notes work this way).
    const cascades = new Map<string, Set<string>>();
    for (const f of readdirSync(dir).filter(n => n.endsWith(".sql"))) {
      const sql = readFileSync(join(dir, f), "utf8");
      for (const m of sql.matchAll(/create table (?:if not exists )?(?:public\.)?(\w+)\s*\(([\s\S]*?)\n\s*\);/gi)) {
        for (const line of m[2].split("\n")) {
          const col = line.trim().split(/\s+/)[0]?.replace(/"/g, "").toLowerCase();
          if (col && personCols.has(col)) (found.get(m[1]) ?? found.set(m[1], new Set()).get(m[1])!).add(col);
          if (col && personCols.has(col) && /references\s+(wa_conversations|contacts)\s*\(id\)\s+on delete cascade/i.test(line)) {
            (cascades.get(m[1]) ?? cascades.set(m[1], new Set()).get(m[1])!).add(col);
          }
        }
      }
      for (const m of sql.matchAll(/alter table (?:if exists )?(?:public\.)?(\w+)\s+add column (?:if not exists )?(\w+)/gi)) {
        if (personCols.has(m[2].toLowerCase())) (found.get(m[1]) ?? found.set(m[1], new Set()).get(m[1])!).add(m[2].toLowerCase());
      }
    }
    const erased = new Set(ERASE_STEPS.map(s => s.table));
    const byCascade = (t: string) => [...found.get(t)!].every(c => cascades.get(t)?.has(c));
    const missing = [...found.keys()].filter(t => live.has(t) && !erased.has(t) && !(t in NOT_ERASED) && !byCascade(t)).sort();
    expect(missing).toEqual([]);
    expect(byCascade("wa_conversation_notes")).toBe(true);
  });
});
