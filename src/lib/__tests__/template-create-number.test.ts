// Creating a template: the number it is created on must be choosable INSIDE the
// builder. The picker used to sit only on the list behind the panel, so every
// template was silently created on the default number.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
const builder = page.slice(page.indexOf('title={editing ? `Edit ${editing.name}` : "New template"}'));

describe("template builder number picker", () => {
  it("is inside the builder, locked while editing", () => {
    const head = builder.slice(0, 2500);
    expect(head).toContain("Create on number");
    expect(head).toMatch(/<ChannelSelect value=\{channelId\} disabled=\{!!editing\}/);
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
