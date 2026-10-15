// The MCP endpoint. One route, JSON-RPC 2.0 over POST.
//
// Everything above the tool registry is the same ladder keyScoped() climbs —
// resolve the key, rate-limit it, confine the database client — written out
// here rather than reused wholesale because the SCOPE a call needs is only
// known after the body is parsed, and keyScoped takes one scope up front.
import { NextResponse } from "next/server";
import { resolveAnyKey } from "@/lib/apikeys";
import { rateLimit, apiPerKey } from "@/lib/ratelimit";
import { enforcementEnabled, withTenantIfEnabled } from "@/lib/tenantcontext";
import { logActivity } from "@/lib/team";
import { parseRpc, rpcResult, rpcError, MCP_PROTOCOL_VERSION } from "@/lib/mcp/protocol";
import { ALL_TOOLS, visibleTools, findTool } from "@/lib/mcp/registry";
import { withIdempotency } from "@/lib/mcp/idempotency";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  // Scope-agnostic on purpose. One route serves every tool, so which tools a
  // caller may SEE is decided after the body is parsed — resolving against a
  // single hardcoded scope locked out every key that lacked it.
  const principal = await resolveAnyKey(req).catch(() => null);
  if (!principal) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // The platform's own environment credential is not an MCP client.
  //
  // It resolves to the company with every scope and runs unconfined, which
  // would make it a single credential that reads every tenant — the
  // cross-tenant owner MCP the design explicitly declined (spec §9).
  // resolveAnyKey already declines to consult it; this is the second lock,
  // so a later change there cannot quietly open this door.
  if (principal.source === "platform-env") {
    return NextResponse.json({
      error: "The platform credential cannot be used with the MCP server. Mint a tenant API key instead.",
    }, { status: 403 });
  }

  // Nobody runs unconfined here, the company included.
  //
  // The exemption that used to sit on this check was the bypass. tenant_id on
  // a new key DEFAULTS to coalesce(current_tenant(), COMPANY) (0093:87), and
  // current_tenant() is NULL on a service connection — so a key minted while
  // the switch was off was born a COMPANY key, and a COMPANY key was exactly
  // what skipped this gate. The condition that produced the bad credential
  // was the condition the gate existed to catch.
  if (!enforcementEnabled()) {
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

  // withTenantIfEnabled THROWS when the signed tenant token cannot reach
  // Postgres — the 18 Sep incident, by design, because serving that request
  // unconfined would hand over every tenant's rows. It throws before any
  // branch below runs, so without this the client gets a 500 with an HTML
  // body and cannot even parse the failure.
  try {
    return await withTenantIfEnabled(principal.tenantId, async () => {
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
      const raw = ((params as { arguments?: unknown }).arguments ?? {}) as Record<string, unknown>;
      // idempotency_key is protocol plumbing, not a tool argument. Stripped
      // here so no tool has to know to ignore it — one of them eventually
      // would not, and would store it as a contact attribute.
      const { idempotency_key: idem, ...args } = raw;
      const ctx = { keyPrefix: principal.prefix || principal.keyId || "an API key" };
      try {
        const out = await withIdempotency(
          principal.keyId ?? principal.tenantId,
          typeof idem === "string" && idem.trim() ? idem.trim() : null,
          name,
          () => tool.run(args, ctx),
        );
        // Audited by tool name only. Arguments can carry a contact's message.
        logActivity({ email: `key:${principal.prefix || principal.keyId || "env"}` }, "mcp.tool", name);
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
  } catch (e) {
    console.error(JSON.stringify({ tag: "mcp_isolation_failed", tenant: principal.tenantId, error: String(e) }));
    return NextResponse.json(rpcError(id, -32603, "The server could not confine this request to your account, so it was refused. This is a server configuration problem, not a problem with your request."));
  }
}
