// A contact must exist before anything is stamped on it.
//
// setContactAttributes resolves the contact and returns SILENTLY when it finds
// none. That is right for a best-effort stamp and lethal when the write runs
// before the contact is created: nothing fails, nothing logs, the data is gone.
//
// It happened on the inbound path. The tracked-link attribution — handle_source,
// gclid, sclx_id — was written inside the ref block, which runs BEFORE
// upsertContacts. On a brand-new number, which is every first-time paid
// visitor and the only person this data is collected for, the write landed
// nowhere.
//
// It read as "the tracked links are broken". They were not: 66 sessions decoded
// and matched between 20 September and 5 October and the source touch counters
// climbed the whole time. Only the copy on the contact was missing — 4 contacts
// carried handle_source out of thousands — so every report built on it read
// empty and the fault looked like it was upstream.
//
// Ordering is not something a unit test can observe from outside the route, so
// it is asserted on the source.
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const ROUTE = join(__dirname, "../../app/api/webhooks/whatsapp/route.ts");
const src = readFileSync(ROUTE, "utf8");

/** Index of the inbound upsertContacts call — the moment the contact exists. */
const upsertAt = (): number => src.indexOf('await upsertContacts([{ phone: from, name: profileName }]');

describe("the inbound webhook stamps attribution after the contact exists", () => {
  it("found the landmarks — the control", () => {
    // Without this a renamed call would make every assertion below vacuous.
    expect(upsertAt()).toBeGreaterThan(0);
    expect(src).toContain("setContactAttributes(from,");
  });

  it("creates the contact before stamping anything on it", () => {
    const upsert = upsertAt();
    const early = [...src.matchAll(/setContactAttributes\(from,/g)]
      .map(m => m.index ?? -1)
      .filter(i => i < upsert);
    expect(early).toEqual([]);
  });

  it("still collects the tracked-link attribution while resolving the ref", () => {
    // The fix must not have quietly dropped the data on the way past.
    expect(src).toContain("refAttrs.handle_source = src.label");
    expect(src).toContain("refAttrs.gclid = sessionRef.gclid");
    expect(src).toContain("refAttrs.sclx_id = sessionRef.sclxId");
  });

  it("writes what it collected, and only when there is something", () => {
    expect(src).toContain("if (Object.keys(refAttrs).length)");
    const write = src.indexOf("setContactAttributes(from, refAttrs)");
    expect(write).toBeGreaterThan(upsertAt());
  });

  it("resolves the ref BEFORE the CRM push, so a new lead gets its source", () => {
    // adSource feeds the lead Source on creation; resolving it after the push
    // would silently downgrade every paid lead to the generic label.
    expect(src.indexOf("const hhRef = parseRef(text)")).toBeLessThan(src.indexOf("pushWaActivity({ phone: from"));
  });
});
