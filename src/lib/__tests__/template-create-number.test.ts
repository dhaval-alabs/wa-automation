// Creating a template: the number it is created on must be choosable INSIDE the
// builder. The picker used to sit only on the list behind the panel, so every
// template was silently created on the default number.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
const builder = page.slice(page.indexOf('title={editing ? `Edit ${friendlyTemplateName(editing.name)}` : "New template"}'));

describe("template builder number picker", () => {
  it("is inside the builder, locked while editing", () => {
    const head = builder.slice(0, 2500);
    expect(head).toContain("Create on number");
    expect(head).toMatch(/<ChannelSelect pickPrimary value=\{channelId\} disabled=\{!!editing\}/);
  });
  it("sends the chosen number and says which one it used", () => {
    expect(page).toMatch(/exampleValues: exampleList,\s+channelId,/);
    expect(page).toContain('on ${channelRows0.find(c => c.id === channelId)?.name ?? "the default number"}');
  });
});

describe("copy a template to another number", () => {
  it("is offered on every template, keeps the name and points the builder at the target", () => {
    expect(page).toContain('title="Copy to another number"');
    expect(page).toMatch(/setName\(asEdit \|\| to \? t\.name : `\$\{t\.name\}_copy`\)/);
    expect(page).toContain("if (to) setChannelId(to.id);");
  });
  it("refuses the number it is already on", () => {
    expect(page).toContain("disabled={moveTo === channelId}");
  });
});

describe("the primary number is picked by its id, and listed once", () => {
  const sel = page.slice(page.indexOf("function ChannelSelect("), page.indexOf("function ChannelSelect(") + 3000);
  it("drops the blank 'Default' option and selects the primary where sending is concerned", () => {
    expect(sel).toContain("{!autoPick && <option value=\"\">{defaultLabel}</option>}");
    expect(sel).toMatch(/if \(autoPick && !value && startPick\) onChange\(startPick\)/);
    expect(sel).toContain("startingNumber(channels, DEPLOYMENT_NUMBER)");
    // the hook runs before any early return (rules of hooks)
    expect(sel.indexOf("useEffect(")).toBeLessThan(sel.indexOf("if (!channels.length) return null;"));
  });
  it("is used by broadcast, templates, copy, forms and sequences", () => {
    expect((page.match(/<ChannelSelect pickPrimary /g) ?? []).length).toBe(6);
  });
  it("the template builder cannot push the preview off screen", () => {
    expect(page).toContain("lg:grid-cols-[minmax(0,1fr)_300px]");
  });
});
