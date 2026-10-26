// The installment ledger: what each workspace is owed, kept in step with its sheet.
//
// The sheet decides WHO is being chased and for HOW MUCH (design, "Decided on
// review"); payments decide what is PAID. So an import adds new rows, corrects
// changed ones, and stops chasing a row the team removed — but never un-pays
// anyone, because a paid student must not be reminded again.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeFeeDb } from "./fees-fakedb";

const fake = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import("./fees-fakedb").makeFeeDb> }));
vi.mock("../supabase", () => ({ db: () => fake.db.client, serviceDb: () => fake.db.client }));
const auth = vi.hoisted(() => ({ admin: true, tenantId: "t-A" }));
vi.mock("@/lib/auth", () => ({
  requireRoleAdmin: async () => auth.admin,
  currentUser: async () => ({ email: "admin@example.com", role: auth.admin ? "admin" : "member", tenantId: auth.tenantId }),
}));
vi.mock("@/lib/routescope", () => ({ scoped: <T,>(h: T) => h }));

fake.db = makeFeeDb({ fee_installments: [["pay_code"], ["tenant_id", "external_id"]], fee_settings: [["tenant_id"], ["webhook_key"]] });

const { statusFor, planImport, applyImport, listInstallments } = await import("../fees/ledger");
const { getFeeSettings } = await import("../fees/settings");
const route = await import("../../app/api/admin/fees/route");
import type { Installment } from "../fees/ledger";
import type { FeeRowInput } from "../fees/rows";

const T = "t-A";
const input = (over: Partial<FeeRowInput> = {}): FeeRowInput => ({
  externalId: "10001", studentName: "Asha Verma", phone: "919876500001", email: "asha.verma@example.com",
  dueDate: "2026-10-12", amountDuePaise: 1908000, sheetRow: 2, ...over,
});
const inst = (over: Partial<Installment> = {}): Installment => ({
  id: "i-1", tenantId: T, externalId: "10001", studentName: "Asha Verma", phone: "919876500001",
  email: "asha.verma@example.com", dueDate: "2026-10-12", amountDuePaise: 1908000, amountPaidPaise: 0,
  status: "unpaid", payCode: "code", flag: null, lastPaidAt: null, lastReminderAt: null, ...over,
});

beforeEach(() => { fake.db.reset(); auth.admin = true; auth.tenantId = T; });

describe("statusFor", () => {
  it("follows what has been paid against what is due", () => {
    expect(statusFor(1908000, 0, false)).toBe("unpaid");
    expect(statusFor(1908000, 500000, false)).toBe("partially_paid");
    expect(statusFor(1908000, 1908000, false)).toBe("paid");
    expect(statusFor(1908000, 2408000, false)).toBe("paid");      // overpaid
  });
  it("stops chasing a removed row, but a paid installment stays paid", () => {
    expect(statusFor(1908000, 0, true)).toBe("removed");
    expect(statusFor(1908000, 500000, true)).toBe("removed");
    expect(statusFor(1908000, 1908000, true)).toBe("paid");
  });
});

describe("planImport", () => {
  it("inserts, keeps, updates and removes by Installment ID", () => {
    const existing = [
      inst({ id: "same", externalId: "1" }),
      inst({ id: "amount", externalId: "2" }),
      inst({ id: "name", externalId: "3" }),
      inst({ id: "gone", externalId: "4" }),
      inst({ id: "gonePaid", externalId: "5", amountPaidPaise: 1908000, status: "paid" }),
      inst({ id: "back", externalId: "6", status: "removed" }),
    ];
    const incoming = [
      input({ externalId: "1" }),
      input({ externalId: "2", amountDuePaise: 1800000 }),
      input({ externalId: "3", studentName: "Asha V." }),
      input({ externalId: "6" }),
      input({ externalId: "7" }),
    ];
    const plan = planImport(existing, incoming);
    expect(plan).toContainEqual({ kind: "keep", id: "same" });
    expect(plan).toContainEqual({ kind: "update", id: "amount", row: incoming[1], amountChanged: true });
    expect(plan).toContainEqual({ kind: "update", id: "name", row: incoming[2], amountChanged: false });
    expect(plan).toContainEqual({ kind: "remove", id: "gone" });
    expect(plan).toContainEqual({ kind: "keep", id: "gonePaid" });
    expect(plan).toContainEqual({ kind: "update", id: "back", row: incoming[3], amountChanged: false });
    expect(plan).toContainEqual({ kind: "insert", row: incoming[4] });
    expect(plan).toHaveLength(7);
  });
});

describe("applyImport", () => {
  it("gives every new installment its own unguessable pay code", async () => {
    await applyImport(T, [input({ externalId: "1" }), input({ externalId: "2" })]);
    const codes = fake.db.tables("fee_installments").map(r => r.pay_code as string);
    expect(codes).toHaveLength(2);
    for (const c of codes) expect(c).toMatch(/^[A-Za-z0-9_-]{16,}$/);
    expect(new Set(codes).size).toBe(2);
  });

  it("writes the workspace on every row and never touches another workspace's", async () => {
    fake.db.tables("fee_installments").push({ id: "other", tenant_id: "t-B", external_id: "1", amount_due_paise: 100, amount_paid_paise: 0, status: "unpaid", pay_code: "x" });
    const r = await applyImport(T, [input({ externalId: "1" })]);
    expect(r).toMatchObject({ inserted: 1, removed: 0 });
    expect(fake.db.tables("fee_installments").find(x => x.id === "other")).toMatchObject({ status: "unpaid", tenant_id: "t-B" });
    expect(fake.db.tables("fee_installments").filter(x => x.tenant_id === T)).toHaveLength(1);
  });

  it("flags an amount changed after a part-payment, and removes rows the team deleted", async () => {
    await applyImport(T, [input({ externalId: "1" }), input({ externalId: "2" })]);
    const row1 = fake.db.tables("fee_installments").find(x => x.external_id === "1")!;
    row1.amount_paid_paise = 500000; row1.status = "partially_paid";
    const r = await applyImport(T, [input({ externalId: "1", amountDuePaise: 1800000 })]);
    expect(r).toMatchObject({ updated: 1, removed: 1, amountChanged: [row1.id] });
    const list = await listInstallments(T);
    expect(list.find(i => i.externalId === "1")).toMatchObject({ amountDuePaise: 1800000, status: "partially_paid", flag: "amount changed after part-payment" });
    expect(list.find(i => i.externalId === "2")).toMatchObject({ status: "removed" });
  });
});

describe("getFeeSettings", () => {
  it("creates the workspace's settings with defaults on first read", async () => {
    const a = await getFeeSettings("t-A");
    expect(a).toMatchObject({ tenantId: "t-A", minFirstPartialPaise: 100, templateLanguage: "en", sendChannelId: null });
    expect(a.webhookKey).toMatch(/^[0-9a-f]{36}$/);
    expect((await getFeeSettings("t-A")).webhookKey).toBe(a.webhookKey);      // stable
    expect((await getFeeSettings("t-B")).webhookKey).not.toBe(a.webhookKey);  // never shared
  });
});

describe("/api/admin/fees", () => {
  const csv = readFileSync(join(__dirname, "fixtures/fees-sheet.csv"), "utf8");
  const post = (body: unknown) => route.POST(new Request("https://portal.test/api/admin/fees", { method: "POST", body: JSON.stringify(body) }));

  it("imports the sheet's CSV into the caller's workspace", async () => {
    const res = await post({ csv });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ inserted: 26, updated: 0, removed: 0, problems: [] });
    const listed = await (await route.GET()).json();
    expect(listed.installments).toHaveLength(26);
    expect(listed.installments.every((i: Installment) => i.tenantId === T && /^91\d{10}$/.test(i.phone))).toBe(true);
  });

  it("reports the rows it could not read instead of guessing", async () => {
    const res = await post({ csv: csv + 'Bad Row,12345,x@example.com,"1 Jan, 2027",abc,10027\n' });
    const body = await res.json();
    expect(body.inserted).toBe(26);
    expect(body.problems).toEqual([expect.objectContaining({ sheetRow: 28, externalId: "10027" })]);
  });

  it("a row it could not read is reported, not dropped from chasing", async () => {
    await post({ csv });
    const broken = csv.replace("Asha Verma,9876500001,asha.verma@example.com,\"12 Oct, 2026\",19080,10001", "Asha Verma,9876500001,asha.verma@example.com,\"12 Oct, 2026\",abc,10001");
    expect(broken).not.toBe(csv);
    const body = await (await post({ csv: broken })).json();
    expect(body).toMatchObject({ removed: 0, problems: [expect.objectContaining({ externalId: "10001" })] });
    expect((await listInstallments(T)).find(i => i.externalId === "10001")?.status).toBe("unpaid");
  });

  it("a file missing a column changes nothing", async () => {
    await post({ csv });
    const noIds = csv.split("\n").map(l => l.split(",").slice(0, -1).join(",")).join("\n");
    const res = await post({ csv: noIds });
    expect(res.status).toBe(400);
    expect((await listInstallments(T)).filter(i => i.status === "removed")).toHaveLength(0);
  });

  it("is for admins only", async () => {
    auth.admin = false;
    expect((await post({ csv })).status).toBe(403);
    expect((await route.GET()).status).toBe(403);
  });
});
