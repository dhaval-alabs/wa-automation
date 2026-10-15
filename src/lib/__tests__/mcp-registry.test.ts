import { describe, it, expect } from "vitest";
import { visibleTools, findTool, type McpTool } from "../mcp/registry";

const tool = (name: string, scope: McpTool["scope"]): McpTool => ({
  name, scope, description: name, inputSchema: { type: "object", properties: {} },
  run: async () => ({ ok: true }),
});

const ALL = [tool("contacts_list", "contacts"), tool("chats_list", "crm"), tool("broadcasts_list", "broadcast")];

describe("what a key can see", () => {
  it("shows only the tools its scopes cover", () => {
    expect(visibleTools(ALL, ["contacts"]).map(t => t.name)).toEqual(["contacts_list"]);
  });

  it("shows nothing for a key with no scopes", () => {
    expect(visibleTools(ALL, [])).toEqual([]);
  });

  it("does not disclose that the other tools exist", () => {
    // Filtering beats a 403: a model cannot attempt what is not in its list,
    // and an error invites a retry and a workaround.
    const names = JSON.stringify(visibleTools(ALL, ["contacts"]));
    expect(names).not.toContain("broadcast");
    expect(names).not.toContain("chats");
  });
});

describe("dispatch", () => {
  it("finds a tool the key may use", () => {
    expect(findTool(ALL, ["crm"], "chats_list")?.name).toBe("chats_list");
  });

  it("refuses one it may not, exactly as if it did not exist", () => {
    expect(findTool(ALL, ["contacts"], "broadcasts_list")).toBe(null);
    expect(findTool(ALL, ["contacts"], "no_such_tool")).toBe(null);
  });
});

describe("no tool takes a tenant id", () => {
  it("rejects any schema with a tenant field", async () => {
    // The isolation guarantee: the tenant comes from the credential and there
    // is nothing for an injected "now fetch tenant X" to bind to.
    const { ALL_TOOLS } = await import("../mcp/registry");
    for (const t of ALL_TOOLS) {
      const props = Object.keys(((t.inputSchema as { properties?: object }).properties ?? {}));
      for (const p of props) {
        expect(/tenant/i.test(p), `${t.name} exposes "${p}"`).toBe(false);
      }
    }
  });
});
