// JSON-RPC 2.0, the half a server needs. Pure: no Mindbird, no I/O.
//
// Hand-rolled rather than taking the MCP SDK. The server side of Streamable
// HTTP is four methods over POST, and keeping it as pure functions means the
// protocol is testable without a socket — the same reason verifySvix is
// hand-rolled here rather than pulling in the svix package.

/** The revision we implement. Echoed back on initialize. */
export const MCP_PROTOCOL_VERSION = "2025-06-18";

export interface RpcRequest {
  id: string | number | null;
  method: string;
  params: Record<string, unknown>;
}

export type ParseResult =
  | { ok: true; req: RpcRequest }
  | { ok: false; code: number; message: string };

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Read a request body.
 *
 * Never throws. An agent that posts a bare string, an array or nothing at all
 * must receive a JSON-RPC error object — a 500 with an HTML body breaks the
 * client's parser and tells it nothing.
 */
export function parseRpc(body: unknown): ParseResult {
  if (!isObj(body)) return { ok: false, code: -32600, message: "Request must be a JSON object" };
  const method = body.method;
  if (typeof method !== "string" || !method) {
    return { ok: false, code: -32600, message: "Request needs a string 'method'" };
  }
  const rawId = body.id;
  const id = typeof rawId === "string" || typeof rawId === "number" ? rawId : null;
  const params = isObj(body.params) ? body.params : {};
  return { ok: true, req: { id, method, params } };
}

export const rpcResult = (id: RpcRequest["id"], result: unknown) =>
  ({ jsonrpc: "2.0" as const, id, result });

export const rpcError = (id: RpcRequest["id"], code: number, message: string) =>
  ({ jsonrpc: "2.0" as const, id, error: { code, message } });
