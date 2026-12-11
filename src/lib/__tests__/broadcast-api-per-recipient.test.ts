// The broadcast API accepts each recipient's own template values.
//
// POST /api/broadcast { mode: "recipients", recipients: [{ phone, name, variables }] }
// — used by the fee-reminder sheet script so one sync is one broadcast in
// History. Values are checked before anything is created: a bad shape is a 400
// the caller can fix, never a half-sent campaign.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ started: [] as { phone: string; fullName: string; variables?: string[] }[] }));

vi.mock("../store", () => ({
  createCampaign: async (c: Record<string, unknown>) => ({ id: "c1", ...c }),
  getCampaign: async () => null,
  recipientsForAudience: async () => [],
}));
vi.mock("../whatsapp", () => ({ checkTemplateSendable: async () => ({ ok: true }) }));
vi.mock("../channels", () => ({ credsFor: async () => null, explicitDefaultChannel: async () => null }));
vi.mock("../campaign", () => ({
  startSend: async (_c: unknown, recipients: { phone: string; fullName: string; variables?: string[] }[]) => {
    h.started.push(...recipients);
    return { enqueued: recipients.length, sentNow: recipients.length, queuedRemaining: 0, status: "sent", failed: 0, skipped: 0, message: "ok" };
  },
}));

const { runBroadcast, BroadcastError } = await import("../broadcast");

beforeEach(() => { h.started = []; });

const base = { mode: "recipients" as const, templateName: "fee_installment_reminder", languageCode: "en", name: "Fee reminders" };

describe("runBroadcast with per-recipient variables", () => {
  it("hands each recipient's own values to the send", async () => {
    const r = await runBroadcast({ ...base, recipients: [
      { phone: "919876500001", name: "Asha Verma", variables: ["Asha", "19,080", "10001", "12 Oct 2026"] },
      { phone: "919876500002", name: "Rahul Mehta" },
    ] });
    expect(r.success).toBe(true);
    expect(h.started).toEqual([
      { phone: "919876500001", fullName: "Asha Verma", variables: ["Asha", "19,080", "10001", "12 Oct 2026"] },
      { phone: "919876500002", fullName: "Rahul Mehta" },
    ]);
  });

  it("refuses values that are not a list of short text, before creating anything", async () => {
    for (const variables of [["ok", 5], "Asha", Array(31).fill("x"), ["x".repeat(1025)]]) {
      await expect(runBroadcast({ ...base, recipients: [{ phone: "919876500001", name: "A", variables: variables as never }] }))
        .rejects.toBeInstanceOf(BroadcastError);
    }
    expect(h.started).toEqual([]);
  });
});

describe("runBroadcast with a blank from an uploaded file", () => {
  const vars = ["{name}", "{{file.Join link}}"];
  it("refuses it for an audience: only an uploaded list has the file's values", async () => {
    await expect(runBroadcast({ mode: "audience", templateName: "t", languageCode: "en", variables: vars, audience: { mode: "all" } }))
      .rejects.toThrow(/column of an uploaded file/);
    expect(h.started).toEqual([]);
  });
  it("refuses it when someone in the list has no values of their own", async () => {
    await expect(runBroadcast({ ...base, variables: vars, recipients: [
      { phone: "919876500001", name: "Asha", variables: ["{name}", "https://zoom.example/w/1"] },
      { phone: "919876500002", name: "Rahul" },
    ] })).rejects.toThrow(/no value from the file/);
    expect(h.started).toEqual([]);
  });
  it("sends when everyone has their own value", async () => {
    const r = await runBroadcast({ ...base, variables: vars, recipients: [{ phone: "919876500001", name: "Asha", variables: ["{name}", "https://zoom.example/w/1"] }] });
    expect(r.success).toBe(true);
    expect(h.started).toEqual([{ phone: "919876500001", fullName: "Asha", variables: ["{name}", "https://zoom.example/w/1"] }]);
  });
});
