import { describe, it, expect } from "vitest";
import { parseRpc, rpcError, rpcResult } from "../mcp/protocol";

describe("parseRpc", () => {
  it("reads a well-formed call", () => {
    const r = parseRpc({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    expect(r).toEqual({ ok: true, req: { id: 1, method: "tools/list", params: {} } });
  });

  it("defaults missing params to an empty object", () => {
    const r = parseRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(r.ok && r.req.params).toEqual({});
  });

  it("rejects a body that is not an object", () => {
    // An agent sending a bare string must get a JSON-RPC error, not a crash.
    for (const bad of ["hi", 42, null, [], undefined]) {
      const r = parseRpc(bad);
      expect(r.ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it("rejects a missing or non-string method", () => {
    expect(parseRpc({ jsonrpc: "2.0", id: 1 }).ok).toBe(false);
    expect(parseRpc({ jsonrpc: "2.0", id: 1, method: 7 }).ok).toBe(false);
  });

  it("keeps a null id, which a notification uses", () => {
    const r = parseRpc({ jsonrpc: "2.0", id: null, method: "notifications/initialized" });
    expect(r.ok && r.req.id).toBe(null);
  });
});

describe("responses", () => {
  it("shapes a result", () => {
    expect(rpcResult(1, { a: 2 })).toEqual({ jsonrpc: "2.0", id: 1, result: { a: 2 } });
  });

  it("shapes an error", () => {
    expect(rpcError(1, -32601, "Method not found"))
      .toEqual({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "Method not found" } });
  });
});
