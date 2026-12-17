import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("../supabase", () => ({ serviceDb: () => ({}) }));
vi.mock("../scopedclient", () => ({ scopeToBusiness: (c: unknown) => c }));
vi.mock("../messagearchive", () => ({ archivedMessages: async () => [] }));
vi.mock("../store", () => ({ listConversationNotes: async () => [] }));
vi.mock("../leadsquared", () => ({ lsqConfigured: async () => true }));
vi.mock("../mediastore", () => ({}));
vi.mock("../objectstore", () => ({}));

const { exportPerson, cleanRow } = await import("../personexport");
const { ERASE_STEPS } = await import("../personerase");

type Row = Record<string, unknown>;

/** A fake business database: rows per table; `in` filters by column. Reads are recorded. */
function fakeDb(tables: Record<string, Row[]>, failing: string[] = []) {
  const reads: string[] = [];
  const db = {
    from(table: string) {
      return {
        select() {
          const q = {
            in: async (col: string, vals: string[]) => {
              reads.push(`${table}.${col}`);
              if (failing.includes(table)) return { data: null, error: { message: "boom" } };
              return { data: (tables[table] ?? []).filter(r => vals.includes(String(r[col] ?? ""))), error: null };
            },
            then: (res: (v: unknown) => unknown) => Promise.resolve({ data: tables[table] ?? [], error: null }).then(res),
          };
          return q;
        },
      };
    },
  };
  return { db: db as never, reads };
}

const T = "t-1";
const base = (): Record<string, Row[]> => ({
  contacts: [{ id: "k1", phone: "919876543210", name: "Asha", tenant_id: T }],
  wa_conversations: [{ id: "c1", phone: "919876543210", tenant_id: T }],
  wa_conv_messages: [{ id: "m1", conversation_id: "c1", body: "hello" }, { id: "m2", conversation_id: "zz", body: "someone else" }],
  wa_send_log: [{ id: 1, phone: "919876543210", status: "read" }],
  wa_consent_log: [{ id: 5, phone: "919876543210", contact_id: "k1", event: "granted" }],
  wa_otp_codes: [{ id: 9, phone: "919876543210", code_hash: "abc", code: "123456", created_at: "x" }],
  wa_contact_events: [{ id: 3, phone10: "9876543210", event: "paid" }],
  wa_optouts: [{ phone: "919876543210", reason: "inbound STOP" }],
  wa_integrations: [{ kind: "shopify", status: "connected" }, { kind: "slack", status: "paused" }],
});

describe("download one person's data", () => {
  it("reads every table Erase removes, by the same keys", async () => {
    const { db, reads } = fakeDb(base());
    await exportPerson({ tenantId: T, phone: "+91 98765 43210" }, { db, readArchive: async () => [], readNotes: async () => [] });
    for (const s of ERASE_STEPS) {
      if (s.table === "wa_conversations" || s.table === "contacts") continue;
      expect(reads, `${s.table}.${s.column}`).toContain(`${s.table}.${s.column}`);
    }
  });

  it("returns only this person's rows, without the business id or any secret", async () => {
    const { db } = fakeDb(base());
    const f = await exportPerson({ tenantId: T, phone: "9876543210" }, { db, readArchive: async () => [], readNotes: async () => [{ body: "called them" }] });
    expect(f.data.wa_conv_messages).toEqual([{ id: "m1", conversation_id: "c1", body: "hello" }]);
    expect(f.data.contacts[0]).not.toHaveProperty("tenant_id");
    expect(f.data.wa_otp_codes[0]).toEqual({ id: 9, phone: "919876543210", created_at: "x" });
    expect(f.data.wa_consent_log).toHaveLength(1);           // reached by number AND by contact: kept once
    expect(f.data.wa_contact_events).toHaveLength(1);
    expect(f.doNotContact).toEqual([{ phone: "919876543210", reason: "inbound STOP" }]);
    expect(f.teamNotes).toEqual([{ body: "called them" }]);
    expect(f.summary).toMatchObject({ contacts: 1, wa_conversations: 1, wa_conv_messages: 1, "team notes": 1, "do-not-contact entries": 1 });
    expect(f.about.number).toBe("…3210");
    expect(f.alsoSharedWith.join(" ")).toMatch(/Meta/);
    expect(f.alsoSharedWith.join(" ")).toMatch(/shopify/);
    expect(f.alsoSharedWith.join(" ")).not.toMatch(/slack/);
    expect(f.alsoSharedWith.join(" ")).toMatch(/LeadSquared/);
  });

  it("says which tables it could not read rather than looking complete", async () => {
    const { db } = fakeDb(base(), ["wa_send_log"]);
    const f = await exportPerson({ tenantId: T, phone: "9876543210" }, { db, readArchive: async () => [], readNotes: async () => [] });
    expect(f.unreadable).toEqual(["wa_send_log"]);
  });

  it("refuses without a business or a real number", async () => {
    const { db } = fakeDb(base());
    const deps = { db, readArchive: async () => [], readNotes: async () => [] };
    await expect(exportPerson({ tenantId: "", phone: "9876543210" }, deps)).rejects.toThrow();
    await expect(exportPerson({ tenantId: T, phone: "12" }, deps)).rejects.toThrow();
  });

  it("hides secret-shaped columns only", () => {
    expect(cleanRow({ tenant_id: 1, token: 2, secret_enc: 3, inbound_token_hash: 4, code: 5, object_key: 6, body: 7, coverage_band: 8 }))
      .toEqual({ object_key: 6, body: 7, coverage_band: 8 });
  });

  it("the route is admin-only, takes the business from the session, and logs only the last 4 digits", () => {
    const src = readFileSync(join(process.cwd(), "src/app/api/admin/contacts/export/route.ts"), "utf8");
    expect(src.indexOf("await requireRoleAdmin()")).toBeLessThan(src.indexOf("req.json()"));
    expect(src).toMatch(/const tenantId = callerTenantId\(\)/);
    expect(src).toMatch(/slice\(-4\)/);
    expect(src).not.toMatch(/body\.tenant/);
  });
});
