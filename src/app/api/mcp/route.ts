// The MCP endpoint. One route, JSON-RPC 2.0 over POST.
//
// Everything above the tool registry is the same ladder keyScoped() climbs —
// resolve the key, rate-limit it, confine the database client — written out
// here rather than reused wholesale because the SCOPE a call needs is only
// known after the body is parsed, and keyScoped takes one scope up front.
import { featureGate } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { resolveAnyKey } from "@/lib/apikeys";
import { rateLimit, apiPerKey } from "@/lib/ratelimit";
import { enforcementEnabled, withTenantIfEnabled } from "@/lib/tenantcontext";
import { businessBlockedReason } from "@/lib/sendgate";
import { logActivity } from "@/lib/team";
import { parseRpc, rpcResult, rpcError, MCP_PROTOCOL_VERSION } from "@/lib/mcp/protocol";
import { ALL_TOOLS, visibleTools, findTool } from "@/lib/mcp/registry";
import { withIdempotency } from "@/lib/mcp/idempotency";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

/**
 * Tools that only read.
 *
 * Listed rather than inferred from the name: a tool called
 * "sequences_get_and_fix" would read as a read. Anything absent is treated
 * as a write, which is the safe default — the cost of being wrong here is a
 * repeated read, not a repeated send.
 */
const READ_ONLY_TOOLS = new Set([
  "contacts_list", "contacts_get", "chats_list", "chats_thread",
  "templates_list", "sequences_list", "sequences_get", "flows_list",
  "analytics_lead_sources", "settings_health", "channels_list",
]);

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

  // AI-agent access is a Scale feature (entitlements.ts).
  {
    const planGate = await featureGate("mcp", principal.tenantId);
    if (planGate) return planGate;
  }
  // A suspended or cancelled business's key does nothing here either — the
  // same rule keyScoped() applies to every other key route.
  {
    const blocked = await businessBlockedReason(principal.tenantId);
    if (blocked) return NextResponse.json({ error: blocked }, { status: 403 });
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
      // Validated, not coerced.
      //
      // String(["contacts_list"]) is "contacts_list", so an array name used
      // to resolve and RUN the tool. And `arguments` cast from an array gave
      // a tool {"0":"a","1":"b"}, while a string gave it one key per
      // character — neither is what the caller meant, and both reached the
      // tool body as if they were.
      const rawName = (params as { name?: unknown }).name;
      if (typeof rawName !== "string" || !rawName.trim()) {
        return NextResponse.json(rpcError(id, -32602, "params.name must be the tool's name, as a string."));
      }
      const name = rawName.trim();
      const rawArgs = (params as { arguments?: unknown }).arguments;
      if (rawArgs !== undefined && (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs))) {
        return NextResponse.json(rpcError(id, -32602, "params.arguments must be an object."));
      }
      const tool = findTool(ALL_TOOLS, scopes, name);
      // Out of scope and non-existent are the same answer on purpose: a 403
      // tells a caller the tool is there and invites them to find a way in.
      if (!tool) return NextResponse.json(rpcError(id, -32601, `Unknown tool: ${name}`));
      const raw = (rawArgs ?? {}) as Record<string, unknown>;
      // idempotency_key is protocol plumbing, not a tool argument. Stripped
      // here so no tool has to know to ignore it — one of them eventually
      // would not, and would store it as a contact attribute.
      const { idempotency_key: idem, ...args } = raw;
      const ctx = {
        keyPrefix: principal.prefix || principal.keyId || "an API key",
        tenantId: principal.tenantId,
      };
      try {
        // Only WRITES are made idempotent.
        //
        // The wrapper used to cover every method, so an agent reusing one
        // key for a whole turn was pinned to its first contacts_list answer
        // for ever — and every read left a row in a table with no TTL. A
        // read is safe to repeat by definition; that is what makes it a
        // read.
        const isWrite = !READ_ONLY_TOOLS.has(name);
        const idemKey = isWrite && typeof idem === "string" && idem.trim() ? idem.trim() : null;
        const out = await withIdempotency(
          principal.keyId ?? principal.tenantId,
          idemKey,
          name,
          () => tool.run(args, ctx),
        );
        // Audited by tool name only. Arguments can carry a contact's message.
        logActivity({ email: `key:${principal.prefix || principal.keyId || "env"}` }, "mcp.tool", `${name} ok`);
        return NextResponse.json(rpcResult(id, { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] }));
      } catch (e) {
        // Two problems in one line previously.
        //
        // Supabase throws PLAIN OBJECTS, not Errors, so `String(e)` gave the
        // agent the literal text "[object Object]" — "the database is down"
        // was indistinguishable from every other failure.
        //
        // And relaying the real message is its own leak: a Postgres
        // unique-violation DETAIL carries the conflicting row's values, and
        // unique indexes are not RLS-filtered, so it can name a row this
        // caller may not read. A tool's own thrown message is ours and safe;
        // anything carrying a database error code is not.
        const raw = errorMessage(e);
        const fromDb = typeof e === "object" && e !== null && "code" in (e as object);
        logActivity({ email: `key:${principal.prefix || principal.keyId || "env"}` }, "mcp.tool.failed", `${name}: ${raw}`.slice(0, 300));
        return NextResponse.json(rpcResult(id, {
          isError: true,
          content: [{ type: "text", text: fromDb ? "The server could not complete that — a storage error. It has been logged." : raw }],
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
