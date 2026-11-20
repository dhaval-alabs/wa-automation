// Handing a departing customer their data.
//
// The failure that matters is not a missing table. It is a credential in a
// file that gets emailed around and then sits in a downloads folder — a live
// Meta token that can send as the business, or their CRM keys.
//
// 0096's purge deliberately walks information_schema, because missing a table
// there leaves data behind forever. This does the exact opposite and names
// what it includes, so a table added later is absent until somebody decides it
// belongs. These tests are mostly about keeping that inversion true.
import { describe, it, expect, beforeEach, vi } from "vitest";

let rows: Record<string, Record<string, unknown>[]> = {};
let failFor: string | null = null;
let queries: { table: string; column: string; value: unknown }[] = [];

function chain() {
  let table = "";
  const o: Record<string, unknown> = {};
  o.from = (t: string) => { table = t; return o; };
  o.select = () => o;
  o.eq = (column: string, value: unknown) => {
    queries.push({ table, column, value });
    return o;
  };
  // Paged like PostgREST: the export must read past the 1,000-row cap.
  o.range = async (from: number, to: number) => {
    if (failFor === table) return { data: null, error: { message: "permission denied" } };
    return { data: (rows[table] ?? []).slice(from, to + 1), error: null };
  };
  return o;
}
vi.mock("../supabase", () => ({ serviceDb: () => chain(), db: () => chain() }));

const TENANT = "22222222-2222-2222-2222-222222222222";

beforeEach(() => { rows = {}; failFor = null; queries = []; });

describe("what is never in the file", () => {
  it("names no table that holds a credential", async () => {
    // The inversion in one assertion. If somebody adds one of these to the
    // allowlist, this is what stops it.
    const { EXPORTED } = await import("../tenantexport");
    const named = EXPORTED.map(e => e.table);
    for (const forbidden of ["tenant_secrets", "tenant_api_keys", "wa_users", "wa_user_2fa", "wa_user_passkeys", "wa_user_recovery"]) {
      expect(named, `${forbidden} must never be exported`).not.toContain(forbidden);
    }
  });

  it("strips the Meta token from the channels it does export", async () => {
    // The customer needs to know which numbers were theirs. They must not be
    // handed the token that sends as them.
    rows.wa_channels = [{ id: "c1", name: "Organic", phone_id: "123", token: "EAAG-live-token", app_secret: "s3cret" }];
    const { exportTenant } = await import("../tenantexport");
    const dump = await exportTenant(TENANT);

    const channel = dump.data.wa_channels[0] as Record<string, unknown>;
    expect(channel.name).toBe("Organic");
    expect(channel.phone_id).toBe("123");
    expect(channel).not.toHaveProperty("token");
    expect(channel).not.toHaveProperty("app_secret");
    // And not anywhere else in the file either — the strongest form of the check.
    expect(JSON.stringify(dump)).not.toContain("EAAG-live-token");
    expect(JSON.stringify(dump)).not.toContain("s3cret");
  });

  it("says what it left out and why, rather than leaving a silent hole", async () => {
    const { exportTenant } = await import("../tenantexport");
    const dump = await exportTenant(TENANT);
    expect(Object.keys(dump.excluded)).toContain("tenant_secrets");
    expect(dump.excluded.tenant_secrets).toMatch(/credentials/i);
    // The manifest records the redaction on the table it applies to.
    expect(dump.manifest.find(m => m.table === "wa_channels")?.omitted).toContain("token");
  });
});

describe("what is in it", () => {
  it("filters EVERY table by the tenant, with no exceptions", async () => {
    // serviceDb bypasses RLS, so the filter here is the only thing standing
    // between one customer's export and another's data. A table queried
    // without it would be invisible in review and catastrophic in use.
    const { exportTenant, EXPORTED } = await import("../tenantexport");
    await exportTenant(TENANT);
    expect(queries).toHaveLength(EXPORTED.length);
    for (const q of queries) {
      expect(q.column, `${q.table} was not filtered by tenant`).toBe("tenant_id");
      expect(q.value).toBe(TENANT);
    }
  });

  it("carries the conversation history, which is the point of the file", async () => {
    rows.contacts = [{ id: 1, phone: "919999", name: "Priya" }];
    rows.wa_conv_messages = [{ id: 1, body: "hello" }, { id: 2, body: "hi back" }];
    const { exportTenant } = await import("../tenantexport");
    const dump = await exportTenant(TENANT);

    expect(dump.data.contacts).toHaveLength(1);
    expect(dump.data.wa_conv_messages).toHaveLength(2);
    expect(dump.manifest.find(m => m.table === "wa_conv_messages")?.rows).toBe(2);
  });

  it("describes each table for somebody who has never seen the schema", async () => {
    const { EXPORTED } = await import("../tenantexport");
    for (const e of EXPORTED) {
      expect(e.describes.length, `${e.table} has no description`).toBeGreaterThan(10);
    }
  });
});

describe("when a table cannot be read", () => {
  it("names it and exports the rest", async () => {
    // A partial file that says what is missing is far more use to somebody
    // leaving than no file at all — and far better than a file that is quietly
    // short.
    rows.contacts = [{ id: 1 }];
    failFor = "wa_conv_messages";
    const { exportTenant } = await import("../tenantexport");
    const dump = await exportTenant(TENANT);

    expect(dump.errors).toEqual([{ table: "wa_conv_messages", error: "permission denied" }]);
    expect(dump.data.contacts).toHaveLength(1);
    expect(dump.manifest.find(m => m.table === "wa_conv_messages")).toBeUndefined();
  });
});

describe("large businesses", () => {
  it("exports every row past PostgREST's 1,000-row cap, not just the first page", async () => {
    rows = { wa_conv_messages: Array.from({ length: 2500 }, (_, i) => ({ id: `m${i}`, tenant_id: TENANT })) };
    const { exportTenant } = await import("../tenantexport");
    const out = await exportTenant(TENANT);
    expect((out.data.wa_conv_messages as unknown[]).length).toBe(2500);
  });
});
