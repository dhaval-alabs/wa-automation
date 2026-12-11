// The broadcast preview shows real data (11 Dec 2026): the message as one
// person in the chosen audience would get it, their first name and their own
// saved details or file values in the blanks, instead of "{name}" and
// "{{contact.attr.…}}". The server sends back only the details the blanks use,
// for one person, from this business's own contacts.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { previewValues } from "../detailtokens";

const h = vi.hoisted(() => ({
  audience: [] as { phone: string; fullName: string }[],
  details: new Map<string, { email?: string | null; attributes?: Record<string, unknown> | null }>(),
  fail: false,
  asked: [] as string[][],
}));
vi.mock("../store", () => ({ recipientsForAudience: async () => h.audience }));
vi.mock("../contactdetails", () => ({
  detailsByPhone: async (phones: string[]) => {
    h.asked.push(phones);
    if (h.fail) throw new Error("read failed");
    return h.details;
  },
}));

const { previewPerson, parsePreviewRequest } = await import("../broadcastpreview");

beforeEach(() => {
  h.audience = []; h.details = new Map(); h.fail = false; h.asked = [];
});

describe("the blanks as one person would get them", () => {
  const vars = ["{name}", "{{contact.attr.mc_session_at}}", "{{file.Join link}}", "Same for all"];
  it("fills their first name, their saved details and their row of the file", () => {
    expect(previewValues(vars, {
      name: "Asha",
      details: { attributes: { mc_session_at: "2026-12-13T14:30:00.000Z" } },
      fileRow: { "Join link": "https://zoom.example/w/1" },
    })).toEqual(["Asha", "Sun, 13 Dec 2026, 8:00 PM", "https://zoom.example/w/1", "Same for all"]);
  });
  it("says what goes there when there is no one to show yet, or they lack a value", () => {
    expect(previewValues(vars, null)).toEqual(["(their first name)", "(their session at)", "(their Join link)", "Same for all"]);
    expect(previewValues(["{name}"], { name: "", details: null })).toEqual(["(their first name)"]);
  });
});

describe("reading the preview request", () => {
  it("accepts an audience or a list of numbers, and the details the blanks use", () => {
    expect(parsePreviewRequest({ audience: { mode: "batch", batchIds: ["b1"] }, keys: ["mc_join_url", "email"] }))
      .toEqual({ audience: { mode: "batch", batchIds: ["b1"] }, keys: ["mc_join_url", "email"] });
    expect(parsePreviewRequest({ phones: ["919800000001"], keys: [] })).toEqual({ phones: ["919800000001"], keys: [] });
  });
  it("refuses anything else", () => {
    for (const bad of [null, {}, { audience: { mode: "everyone" }, keys: [] }, { phones: "9198", keys: [] }, { phones: ["x"], keys: [] },
      { audience: { mode: "all" }, keys: ["{{evil}}"] }, { audience: { mode: "all" }, keys: Array(31).fill("k") }, { phones: Array(201).fill("919800000001"), keys: [] }]) {
      expect(parsePreviewRequest(bad)).toBeNull();
    }
  });
});

describe("picking the person to show", () => {
  it("shows the first person in the audience who has every detail the blanks use, and only those details", async () => {
    h.audience = [{ phone: "919800000001", fullName: "Rahul Mehta" }, { phone: "919800000002", fullName: "Asha Verma" }];
    h.details = new Map([
      ["9800000001", { email: "r@example.com", attributes: { mc_city: "Pune" } }],
      ["9800000002", { email: "a@example.com", attributes: { mc_join_url: "https://zoom.example/w/2", mc_city: "Delhi", lsq_lead_id: "x" } }],
    ]);
    expect(await previewPerson({ audience: { mode: "all" }, keys: ["mc_join_url"] }))
      .toEqual({ index: 1, name: "Asha", details: { email: null, attributes: { mc_join_url: "https://zoom.example/w/2" } } });
  });
  it("shows the first person when nobody has them all", async () => {
    h.audience = [{ phone: "919800000001", fullName: "Rahul Mehta" }];
    h.details = new Map([["9800000001", { email: "r@example.com", attributes: {} }]]);
    expect(await previewPerson({ audience: { mode: "all" }, keys: ["mc_join_url", "email"] }))
      .toEqual({ index: 0, name: "Rahul", details: { email: "r@example.com", attributes: {} } });
  });
  it("reads no details when no blank uses one", async () => {
    h.audience = [{ phone: "919800000001", fullName: "Rahul Mehta" }];
    expect(await previewPerson({ audience: { mode: "all" }, keys: [] })).toEqual({ index: 0, name: "Rahul", details: null });
    expect(h.asked).toEqual([]);
  });
  it("picks from an uploaded list by position, and has nobody for an empty audience", async () => {
    h.details = new Map([["9800000002", { attributes: { mc_join_url: "https://zoom.example/w/2" } }]]);
    expect((await previewPerson({ phones: ["919800000001", "919800000002"], keys: ["mc_join_url"] }))?.index).toBe(1);
    expect(await previewPerson({ audience: { mode: "all" }, keys: [] })).toBeNull();
  });
  it("lets a failed read fail, so the screen shows no one rather than wrong data", async () => {
    h.audience = [{ phone: "919800000001", fullName: "Rahul" }];
    h.fail = true;
    await expect(previewPerson({ audience: { mode: "all" }, keys: ["mc_join_url"] })).rejects.toThrow();
  });
});

describe("wiring", () => {
  const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
  it("the route is for signed-in senders and checks the request", () => {
    const r = read("src/app/api/admin/broadcast/preview/route.ts");
    expect(r).toContain("requireAdmin()");
    expect(r).toContain("parsePreviewRequest(");
    expect(r).toContain("scoped(");
  });
  it("the screen's preview shows one real person's values", () => {
    const page = read("src/app/admin/page.tsx");
    expect(page).toContain('fetch("/api/admin/broadcast/preview"');
    expect(page).toMatch(/previewValues\(varsArr, /);
    expect(page).toContain("Shown with the details of");
  });
});
