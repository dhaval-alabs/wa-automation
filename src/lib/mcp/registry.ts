import type { ApiScope } from "../apikeys";
import { CONTACT_TOOLS } from "./tools/contacts";
import { CHAT_TOOLS } from "./tools/chats";
import { CONTACT_WRITE_TOOLS } from "./tools/contactwrites";
import { CHAT_WRITE_TOOLS } from "./tools/chatwrites";
import { GATED_TOOLS } from "./tools/gated";
import { TEMPLATE_TOOLS, SEQUENCE_TOOLS, FLOW_TOOLS, ANALYTICS_TOOLS, SETTINGS_TOOLS } from "./tools/platform";

export interface McpTool {
  /** Wire name, namespaced with an underscore: contacts_list. */
  name: string;
  /** The API-key scope that reveals it. */
  scope: ApiScope;
  description: string;
  /** JSON Schema. MUST NOT contain a tenant field — see mcp-registry.test.ts. */
  inputSchema: Record<string, unknown>;
  run(args: Record<string, unknown>, ctx?: ToolContext): Promise<unknown>;
}

/**
 * Who is calling, handed to each tool rather than stashed in the module.
 *
 * A module-level "current caller" is a race: two tenants' requests overlap
 * in one process and the second overwrites the first, so a proposal gets
 * filed against the wrong key. Passing it down costs one parameter and
 * cannot interleave.
 */
export interface ToolContext {
  /** The key prefix — what a person reviewing a proposal can recognise. */
  keyPrefix: string;
  /**
   * Whose request this is.
   *
   * Most tools never need it: the database client is already confined, so a
   * query returns one tenant's rows whether or not the tool knows which.
   * But a few helpers take a tenant as an ARGUMENT and read "absent" as
   * "the platform operator is asking" — runHealthChecks is one, and calling
   * it without this handed a tenant the platform's own checks, including a
   * count of the other businesses.
   */
  tenantId?: string;
}

/**
 * The tools a key may see.
 *
 * Filtered rather than gated. A key without "broadcast" does not learn that
 * broadcasting exists: a 403 tells a model there is something there and
 * invites it to find another way in, while an absent tool is simply absent.
 */
export function visibleTools(all: McpTool[], scopes: ApiScope[]): McpTool[] {
  const held = new Set(scopes);
  return all.filter(t => held.has(t.scope));
}

/** Resolve a call. A tool out of scope is indistinguishable from a typo. */
export function findTool(all: McpTool[], scopes: ApiScope[], name: string): McpTool | null {
  return visibleTools(all, scopes).find(t => t.name === name) ?? null;
}

/** Every tool the server knows. Scope decides who sees which. */
export const ALL_TOOLS: McpTool[] = [...CONTACT_TOOLS, ...CHAT_TOOLS, ...CONTACT_WRITE_TOOLS, ...CHAT_WRITE_TOOLS, ...GATED_TOOLS,
  ...TEMPLATE_TOOLS, ...SEQUENCE_TOOLS, ...FLOW_TOOLS, ...ANALYTICS_TOOLS, ...SETTINGS_TOOLS,
];
