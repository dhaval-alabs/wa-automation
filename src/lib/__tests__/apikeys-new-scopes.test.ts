// The scopes the MCP's write half needs.
//
// Existing keys must not gain anything: a scope is stored on the row, so a
// key minted before these existed simply does not hold them and the tools
// they cover stay invisible to it. That is the whole reason the MCP filters
// on scopes rather than on a role.
import { describe, it, expect } from "vitest";
import { API_SCOPES, mintProblem } from "../apikeys";

const keys = () => API_SCOPES.map(s => s.key);

describe("the scope registry", () => {
  it("covers the write half", () => {
    for (const s of ["sequences", "templates", "analytics", "settings"]) {
      expect(keys(), `missing scope: ${s}`).toContain(s);
    }
  });

  it("keeps the five the REST routes already use", () => {
    for (const s of ["broadcast", "contacts", "events", "crm", "otp"]) {
      expect(keys()).toContain(s);
    }
  });

  it("gives every scope a label and a sentence a customer can act on", () => {
    // The registry exists so the portal can render consequences rather than
    // five words somebody has to guess at.
    for (const s of API_SCOPES) {
      expect(s.label.trim(), s.key).toBeTruthy();
      expect(s.detail.trim().length, s.key).toBeGreaterThan(20);
    }
  });

  it("accepts a new scope when minting", () => {
    expect(mintProblem("agent", ["sequences"])).toBe(null);
  });

  it("still rejects a scope that does not exist", () => {
    expect(mintProblem("agent", ["everything"])).toMatch(/everything/);
  });
});
