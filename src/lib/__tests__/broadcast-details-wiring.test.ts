// Where "Fill in the blanks → From their details" is wired (11 Dec 2026).
//
// - The send fills each person's details BEFORE queueing them, so the queue
//   keeps what each person was actually sent (the chat thread reads it back)
//   and a send paced over days doesn't change its values halfway.
// - The broadcast screen offers the choice, listing this business's details,
//   including one-per-person ones (links, email) the audience filter leaves out.
// - The chat thread never shows a raw {{contact.…}} token.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fillNamePlaceholder } from "../convbroadcasts";

const src = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

describe("broadcast blanks from each person's details: wiring", () => {
  it("startSend fills details before it queues anyone", () => {
    const s = src("src/lib/campaign.ts");
    const body = s.slice(s.indexOf("export async function startSend"), s.indexOf("export async function fireScheduledCampaign"));
    expect(body).toMatch(/fillRecipients\(campaign\.variables, recipients\)/);
    expect(body.indexOf("fillRecipients(")).toBeLessThan(body.indexOf("enqueue("));
  });

  it("the facets endpoint lists the details a blank can use, on its own request", () => {
    const s = src("src/app/api/admin/contacts/facets/route.ts");
    expect(s).toMatch(/\.get\("blanks"\)\) return NextResponse\.json\(\{ blanks: await blankDetails\(\) \}\)/);
    expect(s).toMatch(/blankDetails\(\)/);
    // Every contact is read, not a recent sample: 39 of AnalytixLabs's 82
    // details (fee amount, payment status…) were missing from the newest 1,000.
    const f = src("src/lib/contactfacets.ts");
    const body = f.slice(f.indexOf("export async function blankDetails"), f.indexOf("export async function detailValues"));
    expect(body).toMatch(/pageAll/);
    expect(body).not.toMatch(/\.limit\(1000\)/);
  });

  it("counts how many people have each detail, and tells same-sounding details apart", async () => {
    const { countBlankDetails } = await import("../contactfacets");
    const out = countBlankDetails([
      { email: "a@x.com", attributes: { city: "Pune", mc_city: "Pune", "Fee amount": "19,080", rnr_drip_log: "x", empty: "", obj: { a: 1 } as unknown as string } },
      { email: null, attributes: { city: "Delhi", "Fee amount": "2,000" } },
      { email: "", attributes: null },
    ]);
    expect(out).toEqual([
      { token: "{{contact.attr.city}}", label: "City (city)", people: 2 },
      { token: "{{contact.attr.mc_city}}", label: "City (mc_city)", people: 1 },
      { token: "{{contact.email}}", label: "Email", people: 1 },
      { token: "{{contact.attr.Fee amount}}", label: "Fee amount", people: 2 },
    ]);
  });

  it("a contact import can update details people already have, off unless ticked", () => {
    const r = src("src/app/api/admin/contacts/route.ts");
    expect(r).toMatch(/overwriteAttributes: body\.updateDetails === true/);
    const p = src("src/app/admin/page.tsx");
    expect(p).toMatch(/Update details people already have/);
    expect(p).toMatch(/updateDetails/);
  });

  it("one-per-person details are offered for blanks but internal ones are not", async () => {
    const { isBlankKey } = await import("../contactfacets");
    for (const k of ["mc_join_url", "city", "Product Name", "full_name"]) expect(isBlankKey(k)).toBe(true);
    for (const k of ["rnr_drip_log", "lsq_profile_sig", "fbclid", "fbc", "wa_status_hash", "api_token", "x{y}"]) expect(isBlankKey(k)).toBe(false);
  });

  it("the broadcast screen offers 'From their saved details' next to name and same-text", () => {
    const s = src("src/app/admin/page.tsx");
    expect(s).toMatch(/<option value="detail"[^>]*>From their saved details/);
    expect(s).toMatch(/detailTokenKey\(/);
    expect(s).toMatch(/facets\.blanks/);
  });

  it("the chat thread shows a detail it can't fill as …, never the raw token", () => {
    expect(fillNamePlaceholder(["{name}", "{{contact.attr.mc_join_url}}", "{{contact.email}}"], "Asha Verma"))
      .toEqual(["Asha", "…", "…"]);
  });
});
