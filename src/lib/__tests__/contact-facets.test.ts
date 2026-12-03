// Pick, don't type (3 Dec): the broadcast screen offered a text box for a tag,
// a contact detail and its value, so a sender had to know "webinar-june" or
// "mc_city" = "Pune" exactly, and one typo sent to nobody. Now each is a
// dropdown of what is actually in this business's contacts, with how many people
// each choice reaches.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { countTags, countValues, isPickableKey } from "../contactfacets";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

describe("the tag dropdown", () => {
  it("every tag in use, most people first, with how many have it", () => {
    expect(countTags([{ tags: ["masterclass", "mc-W014"] }, { tags: ["masterclass"] }, { tags: null }, { tags: [" "] }]))
      .toEqual([{ value: "masterclass", count: 2 }, { value: "mc-W014", count: 1 }]);
  });
});

describe("the contact detail dropdowns", () => {
  it("values in use, most people first; blanks left out", () => {
    expect(countValues(["Pune", "Delhi", "Pune", "", null, " "]))
      .toEqual({ values: [{ value: "Pune", count: 2 }, { value: "Delhi", count: 1 }], tooMany: false });
  });
  it("a detail with too many different values (names, phone numbers) says so instead of a 10,000-line list", () => {
    const r = countValues(Array.from({ length: 400 }, (_, i) => `v${i}`), 300);
    expect(r.tooMany).toBe(true);
    expect(r.values).toHaveLength(300);
  });
  it("offers the details people pick by, not timestamps, ids or links", () => {
    for (const k of ["mc_city", "mc_session", "mc_verified", "Product Name".replace(" ", "_"), "mc_utm_source"]) expect(isPickableKey(k), k).toBe(true);
    for (const k of ["mc_registered_at", "mc_session_id", "mc_join_url", "rnr_drip_log", "rnr_nudge_a_at", "bad key!", "email", "alternate_phone", "full_name", "gclid", "lsq_owner_email", "lsq_profile_sig"]) expect(isPickableKey(k), k).toBe(false);
  });
});

describe("wiring", () => {
  it("the facets route reads only this business's contacts, signed in", () => {
    const r = read("src/app/api/admin/contacts/facets/route.ts");
    expect(r).toContain("if (!(await currentUser()))");
    expect(read("src/lib/contactfacets.ts")).toContain('ownRows(db().from("contacts")');
  });
  it("the broadcast screen picks tags and details from dropdowns", () => {
    const page = read("src/app/admin/page.tsx");
    expect(page).toContain("<DetailPicker");
    expect(page).toContain("Pick a tag…");
    expect(page).not.toContain('placeholder="Type the tag, e.g. webinar-june"');
    expect(page).not.toContain('placeholder="Detail, e.g. city"');
  });
});
