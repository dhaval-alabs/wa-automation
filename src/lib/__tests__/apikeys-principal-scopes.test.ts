import { describe, it, expect } from "vitest";
import { API_SCOPES, type Principal } from "../apikeys";

describe("Principal carries what the key may do", () => {
  it("declares a scopes array", () => {
    // A compile-level assertion: the MCP route filters its tool list on this.
    const p: Principal = { tenantId: "t1", source: "tenant-key", scopes: ["contacts"] };
    expect(p.scopes).toEqual(["contacts"]);
  });

  it("every scope name in the registry is a legal value", () => {
    const p: Principal = { tenantId: "t1", source: "platform-env", scopes: API_SCOPES.map(s => s.key) };
    expect(p.scopes.length).toBe(API_SCOPES.length);
  });
});
