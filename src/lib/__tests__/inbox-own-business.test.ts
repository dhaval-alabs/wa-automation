// The inbox reads only the asking business's chats (4 Dec). No other business
// had chats yet, so nothing leaked, but two reads were not confined: the inbox
// list (a super admin has no number filter, so it would have listed every
// business's chats) and a team member's numbers (found by team NAME, which
// every business can use).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

describe("the inbox stays inside the business", () => {
  it("the list query is confined to this business", () => {
    const store = read("src/lib/store.ts");
    const fn = store.slice(store.indexOf("export async function listConversations("), store.indexOf("export async function listConversations(") + 2600);
    expect(fn).toContain('let q = ownRows(db().from("wa_conversations").select("*"))');
  });
  it("a team member's numbers are this business's numbers", () => {
    expect(read("src/lib/teams.ts")).toContain('await ownRows(db().from("wa_channels").select("id")).eq("team", team);');
  });
});
