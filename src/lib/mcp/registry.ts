import type { ApiScope } from "../apikeys";
import { CONTACT_TOOLS } from "./tools/contacts";
import { CHAT_TOOLS } from "./tools/chats";
import { CONTACT_WRITE_TOOLS } from "./tools/contactwrites";
import { CHAT_WRITE_TOOLS } from "./tools/chatwrites";
import { GATED_TOOLS } from "./tools/gated";

export interface McpTool {
  /** Wire name, namespaced with an underscore: contacts_list. */
  name: string;
  /** The API-key scope that reveals it. */
  scope: ApiScope;
  description: string;
  /** JSON Schema. MUST NOT contain a tenant field — see mcp-registry.test.ts. */
  inputSchema: Record<string, unknown>;
  run(args: Record<string, unknown>): Promise<unknown>;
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
export const ALL_TOOLS: McpTool[] = [...CONTACT_TOOLS, ...CHAT_TOOLS, ...CONTACT_WRITE_TOOLS, ...CHAT_WRITE_TOOLS, ...GATED_TOOLS];
