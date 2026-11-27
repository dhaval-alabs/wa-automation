// The choices the simple rule editor offers: events this business has received,
// the events its rules already use, and its connected integrations' events.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { buildChoices, humanize, ruleEventFields } from "../rulechoices";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

describe("building the event list", () => {
  it("merges seen, rule and integration events by key, with kinds where known", () => {
    const out = buildChoices(
      [{ key: "mc_verified", lastSeen: "t", fields: { mc_join_url: "link" } }],
      [{ key: "mc_verified", fields: ["mc_session_title"] }, { key: "mc_no_show", fields: [] }],
      [{ key: "shopify.order_created", label: "A new order", fields: [{ name: "order_name", label: "Order number" }] }],
    );
    expect(out.map(e => [e.key, e.source, e.label])).toEqual([
      ["mc_verified", "seen", "Mc verified"], ["mc_no_show", "rule", "Mc no show"], ["shopify.order_created", "integration", "A new order"]]);
    expect(out[0].fields).toEqual([
      { name: "mc_join_url", kind: "link", label: "Mc join url" },
      { name: "mc_session_title", kind: null, label: "Mc session title" }]);
    expect(out[2].fields).toEqual([{ name: "order_name", kind: null, label: "Order number" }]);
  });
  it("an integration event the business has also received keeps the catalog's names and gains kinds", () => {
    const out = buildChoices(
      [{ key: "shopify.order_created", lastSeen: "t", fields: { order_name: "text", extra_col: "number" } }], [],
      [{ key: "shopify.order_created", label: "A new order", fields: [{ name: "order_name", label: "Order number" }] }],
    );
    expect(out).toEqual([{ key: "shopify.order_created", label: "A new order", source: "seen", fields: [
      { name: "order_name", kind: "text", label: "Order number" }, { name: "extra_col", kind: "number", label: "Extra col" }] }]);
  });
  it("readable names", () => {
    expect(["mc_session_title", "booked", "order.created", "startAt"].map(humanize)).toEqual(["Mc session title", "Booked", "Order created", "StartAt"]);
  });
});

describe("what a rule says about its event's fields", () => {
  it("from its conditions, its values, its timing and its image round", () => {
    expect(ruleEventFields({
      conditions: [{ source: "payload", key: "mc_join_url" }, { source: "contact_attr", key: "city" }],
      variables: ["{{contact.name}}", "{{payload.mc_session_title}}", "Dear {{payload.first}}"],
      anchorField: "mc_session_at", creativeRefField: "mc_session_id",
    })).toEqual(["mc_join_url", "mc_session_title", "first", "mc_session_at", "mc_session_id"]);
  });
});

describe("the endpoint", () => {
  it("is a signed-in read, scoped to the caller's business", () => {
    const route = read("src/app/api/admin/api-rules/choices/route.ts");
    expect(route).toContain("requireAdmin()");
    expect(route).toContain("export const GET = scoped(");
    expect(read("src/lib/rulechoices.ts")).toContain('ownRows(db().from("contacts")');
  });
  it("the rules it reads are the caller's own (the company's client is not confined)", () => {
    const src = read("src/lib/apirules.ts");
    const body = src.slice(src.indexOf("export async function listRules()"), src.indexOf("\n}\n", src.indexOf("export async function listRules()")));
    expect(body).toContain('ownRows(db().from("wa_api_rules")');
  });
});
