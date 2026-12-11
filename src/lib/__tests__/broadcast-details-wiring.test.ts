// Where "Fill in the blanks → From their details" is wired (11 Dec 2026).
//
// - The send fills each person's details BEFORE queueing them, so the queue
//   keeps what each person was actually sent (the chat thread reads it back)
//   and a send paced over days doesn't change its values halfway.
// - The broadcast screen offers the choice; which details it lists (only the
//   chosen audience's) is pinned in broadcast-list-fields.test.ts.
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

  it("the broadcast screen offers 'From the list' (their saved details) next to name and same-text", () => {
    const s = src("src/app/admin/page.tsx");
    expect(s).toMatch(/<option value="detail"[^>]*>\{audMode === "recipients" \? "From their saved details" : "From the list"\}/);
    expect(s).toMatch(/detailTokenKey\(/);
    expect(s).toMatch(/listReady\?\.fields/);
  });

  it("the chat thread shows a detail it can't fill as …, never the raw token", () => {
    expect(fillNamePlaceholder(["{name}", "{{contact.attr.mc_join_url}}", "{{contact.email}}"], "Asha Verma"))
      .toEqual(["Asha", "…", "…"]);
  });
});
