// The MCP endpoint. One route, JSON-RPC 2.0 over POST.
//
// Everything above the tool registry is the same ladder keyScoped() climbs —
// resolve the key, rate-limit it, confine the database client — written out
// here rather than reused wholesale because the SCOPE a call needs is only
// known after the body is parsed, and keyScoped takes one scope up front.
import { NextResponse } from "next/server";
import { resolveApiKey, type ApiScope } from "@/lib/apikeys";
import { rateLimit, apiPerKey } from "@/lib/ratelimit";
import { enforcementEnabled, withTenantIfEnabled } from "@/lib/tenantcontext";
import { COMPANY_TENANT_ID } from "@/lib/tenant";
import { logActivity } from "@/lib/team";
import { parseRpc, rpcResult, rpcError, MCP_PROTOCOL_VERSION } from "@/lib/mcp/protocol";
import { ALL_TOOLS, visibleTools, findTool } from "@/lib/mcp/registry";

export const dynamic = "force-dynamic";

/** Any scope resolves the key; the per-tool scope is checked after parsing. */
const ANY_SCOPE: ApiScope = "contacts";

export async function POST(req: Request) {
  const principal = await resolveApiKey(req, ANY_SCOPE).catch(() => null);
  if (!principal) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // A real tenant must never run unconfined. With the switch off,
  // withTenantIfEnabled is a plain function call and every tool would read on
  // the service client — which is the leak this server exists to prevent, so
  // it refuses rather than degrading. The company runs unconfined by design.
  if (principal.tenantId !== COMPANY_TENANT_ID && !enforcementEnabled()) {
    return NextResponse.json({
      error: "Tenant isolation is not enabled on this deployment, so the MCP server will not serve tenant data. Set MINDBIRD_TENANT_DB=on and SUPABASE_JWT_SECRET.",
    }, { status: 503 });
  }

  const gate = await rateLimit(`mcp:${principal.keyId ?? principal.tenantId}`, apiPerKey());
  if (!gate.allowed) return NextResponse.json({ error: "Rate limit exceeded." }, { status: 429 });

  const parsed = parseRpc(await req.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json(rpcError(null, parsed.code, parsed.message));
  const { id, method, params } = parsed.req;
  const scopes = principal.scopes;

  return withTenantIfEnabled(principal.tenantId, async () => {
    if (method === "initialize") {
      return NextResponse.json(rpcResult(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "mindbird", version: "1.0.0" },
      }));
    }

    if (method === "notifications/initialized") return new Response(null, { status: 202 });

    if (method === "tools/list") {
      return NextResponse.json(rpcResult(id, {
        tools: visibleTools(ALL_TOOLS, scopes).map(t => ({
          name: t.name, description: t.description, inputSchema: t.inputSchema,
        })),
      }));
    }

    if (method === "tools/call") {
      const name = String((params as { name?: unknown }).name ?? "");
      const tool = findTool(ALL_TOOLS, scopes, name);
      // Out of scope and non-existent are the same answer on purpose: a 403
      // tells a caller the tool is there and invites them to find a way in.
      if (!tool) return NextResponse.json(rpcError(id, -32601, `Unknown tool: ${name}`));
      const args = ((params as { arguments?: unknown }).arguments ?? {}) as Record<string, unknown>;
      try {
        const out = await tool.run(args);
        // Audited by tool name only. Arguments can carry a contact's message.
        logActivity({ email: `key:${principal.keyId ?? "env"}` }, "mcp.tool", name);
        return NextResponse.json(rpcResult(id, { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] }));
      } catch (e) {
        return NextResponse.json(rpcResult(id, {
          isError: true,
          content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }],
        }));
      }
    }

    return NextResponse.json(rpcError(id, -32601, `Method not found: ${method}`));
  });
}
