// Blanks from the list (11 Dec 2026): pick the list in step 1, then the field.
//
// The field menu lists only the details people in THAT audience have, most
// common first, each with how many have it and the top person's value as an
// example of its format. Sending to everyone shows no field menu: across all
// contacts no detail is held by even half, so a blank is their first name or
// the same text for everyone. The preview shows each field's top value, with
// phone numbers and emails shown as a format, never in full.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { maskPersonal, previewValues } from "../detailtokens";

const h = vi.hoisted(() => ({
  audience: [] as { phone: string; fullName: string }[],
  details: new Map<string, { email?: string | null; attributes?: Record<string, unknown> | null }>(),
  fail: false,
  reads: 0,
  asked: null as unknown,
}));
vi.mock("../store", () => ({ recipientsForAudience: async (a: unknown) => { h.asked = a; return h.audience; } }));
vi.mock("../contactdetails", () => ({
  detailsByPhone: async () => { h.reads++; if (h.fail) throw new Error("read failed"); return h.details; },
}));

const { countListFields } = await import("../contactfacets");
const { audienceFields, parseFieldsRequest } = await import("../listfields");

beforeEach(() => { h.audience = []; h.details = new Map(); h.fail = false; h.reads = 0; h.asked = null; });

describe("showing the format of personal data, not the data", () => {
  it("hides most digits of a phone number and most of an email", () => {
    expect(maskPersonal("919876543210")).toBe("91XXXXXX3210");
    expect(maskPersonal("+91 98765 43210")).toBe("91XXXXXX3210");
    expect(maskPersonal("asha.rao@gmail.com")).toBe("a•••@gmail.com");
  });
  it("leaves links, dates, amounts and text as they are, and is safe to repeat", () => {
    for (const v of ["https://zoom.example/w/1?tk=a", "Sun, 13 Dec 2026, 8:00 PM", "19,080", "Pune", "12345"]) expect(maskPersonal(v)).toBe(v);
    expect(maskPersonal(maskPersonal("919876543210"))).toBe("91XXXXXX3210");
    expect(maskPersonal(maskPersonal("asha.rao@gmail.com"))).toBe("a•••@gmail.com");
  });
});

describe("the fields people in one list have", () => {
  const people = [
    { email: "asha.rao@gmail.com", attributes: { mc_session_at: "2026-12-13T14:30:00.000Z", alternate_phone: "919812345678", rnr_drip_log: "x" } },
    null,
    { email: null, attributes: { mc_session_at: "2026-12-20T14:30:00.000Z", mc_join_url: "https://zoom.example/w/2", city: "Pune", mc_city: "Delhi" } },
  ];
  it("lists each field once, most common first, with how many have it", () => {
    expect(countListFields(people).map(f => [f.label, f.people])).toEqual([
      ["Session at", 2], ["Alternate phone", 1], ["City (city)", 1], ["City (mc_city)", 1], ["Email", 1], ["Join url", 1],
    ]);
  });
  it("shows the top person's value as the example, written as the send writes it, personal data as a format", () => {
    const byKey = Object.fromEntries(countListFields(people).map(f => [f.key, f]));
    expect(byKey.mc_session_at).toMatchObject({ token: "{{contact.attr.mc_session_at}}", example: "Sun, 13 Dec 2026, 8:00 PM" });
    expect(byKey.mc_join_url.example).toBe("https://zoom.example/w/2");
    expect(byKey.alternate_phone.example).toBe("91XXXXXX5678");
    expect(byKey.email).toMatchObject({ token: "{{contact.email}}", example: "a•••@gmail.com" });
    expect(byKey.rnr_drip_log).toBeUndefined();
  });
});

describe("the preview", () => {
  it("fills each blank with its field's example, the file's top value and a first name", () => {
    expect(previewValues(["{name}", "{{contact.attr.mc_join_url}}", "{{file.Mobile 2}}", "Same"], {
      name: "Asha Rao", details: { attributes: { mc_join_url: "https://zoom.example/w/2" } }, fileRow: { "Mobile 2": "919812345678" },
    })).toEqual(["Asha", "https://zoom.example/w/2", "91XXXXXX5678", "Same"]);
  });
  it("says what goes there when nothing is known yet", () => {
    expect(previewValues(["{name}", "{{contact.attr.mc_join_url}}"], null)).toEqual(["(their first name)", "(their join url)"]);
  });
});

describe("reading the request", () => {
  it("accepts an audience or an uploaded list's numbers", () => {
    expect(parseFieldsRequest({ audience: { mode: "batch", batchIds: ["b1"] } })).toEqual({ audience: { mode: "batch", batchIds: ["b1"] } });
    expect(parseFieldsRequest({ phones: ["919800000001"] })).toEqual({ phones: ["919800000001"] });
  });
  it("refuses anything else", () => {
    for (const bad of [null, {}, { audience: { mode: "everyone" } }, { audience: { mode: "tag", tag: 5 } }, { phones: "9198" },
      { phones: ["x"] }, { phones: Array(20_001).fill("919800000001") }, { audience: { mode: "batch", batchIds: Array(21).fill("b") } }]) {
      expect(parseFieldsRequest(bad)).toBeNull();
    }
  });
});

describe("the fields of the chosen audience", () => {
  it("counts only the people in the chosen list, with the first person's first name", async () => {
    h.audience = [{ phone: "919800000001", fullName: "Asha Rao" }, { phone: "919800000002", fullName: "Ravi K" }];
    h.details = new Map([
      ["9800000001", { attributes: { mc_join_url: "https://zoom.example/w/1" } }],
      ["9800000002", { attributes: { mc_join_url: "https://zoom.example/w/2", fee_amount: "19,080" } }],
    ]);
    const r = await audienceFields({ audience: { mode: "batch", batchIds: ["b1"] } });
    expect(h.asked).toEqual({ mode: "batch", batchIds: ["b1"] });
    expect(r.total).toBe(2);
    expect(r.name).toBe("Asha");
    expect(r.fields.map(f => [f.label, f.people, f.example])).toEqual([["Join url", 2, "https://zoom.example/w/1"], ["Fee amount", 1, "19,080"]]);
  });
  it("reads an uploaded list's people by their numbers", async () => {
    h.details = new Map([["9800000002", { attributes: { city: "Pune" } }]]);
    const r = await audienceFields({ phones: ["919800000001", "919800000002"] });
    expect(r.total).toBe(2);
    expect(r.fields.map(f => [f.label, f.people])).toEqual([["City", 1]]);
  });
  it("offers no fields for everyone, and reads no details for it", async () => {
    h.audience = [{ phone: "919800000001", fullName: "Asha Rao" }];
    expect(await audienceFields({ audience: { mode: "all" } })).toEqual({ total: 1, name: "Asha", fields: [] });
    expect(h.reads).toBe(0);
  });
  it("has nothing for an empty list, and lets a failed read fail", async () => {
    expect(await audienceFields({ audience: { mode: "tag", tag: "none" } })).toEqual({ total: 0, name: "", fields: [] });
    h.audience = [{ phone: "919800000001", fullName: "Asha" }];
    h.fail = true;
    await expect(audienceFields({ audience: { mode: "tag", tag: "vip" } })).rejects.toThrow();
  });
});

describe("wiring", () => {
  const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
  it("the route is for signed-in senders and checks the request", () => {
    const r = read("src/app/api/admin/broadcast/fields/route.ts");
    expect(r).toContain("requireAdmin()");
    expect(r).toContain("parseFieldsRequest(");
    expect(r).toContain("scoped(");
  });
  it("the screen asks for the chosen audience's fields, not every contact's", () => {
    const page = read("src/app/admin/page.tsx");
    expect(page).toContain('fetch("/api/admin/broadcast/fields"');
    expect(page).not.toContain("facets?blanks=1");
    expect(read("src/app/api/admin/contacts/facets/route.ts")).not.toContain("blanks");
    expect(read("src/lib/contactfacets.ts")).not.toContain("blankDetails");
  });
  it("groups the fields and shows no field menu when sending to everyone", () => {
    const page = read("src/app/admin/page.tsx");
    expect(page).toContain("Most of the list has these");
    expect(page).toContain("Fewer people have these");
    expect(page).toContain("Sending to everyone, a blank can be their first name or the same text for everyone");
    expect(page).toMatch(/previewValues\(varsArr, /);
    expect(page).toContain("Example values from your list");
  });
});
