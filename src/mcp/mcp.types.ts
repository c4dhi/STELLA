import { z } from 'zod';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import type { AuthUser } from '../auth/auth-user.loader.js';
import type { PatScope } from '../access-tokens/access-token.util.js';

/** Who is calling /mcp: set on the request by McpBearerGuard. */
export interface McpAuthContext {
  user: AuthUser;
  scopes: PatScope[];
  // Exactly one of these: a personal access token, or an app connected by sign-in.
  tokenId?: string;
  oauthGrantId?: string;
  clientName?: string;
}

export interface McpToolContext {
  auth: McpAuthContext;
  /**
   * Validate tool input with a REST DTO through the same ValidationPipe
   * settings as main.ts, so MCP and REST accept and reject the same input.
   */
  validate<T extends object>(dto: new () => T, value: unknown): Promise<T>;
  /** How many tools this token is listed, after scope and admin filtering. */
  visibleToolCount: number;
}

/**
 * One MCP tool. `input` only advertises the argument shape to the client;
 * the handler validates writes with the REST DTO and calls the domain service,
 * which keeps ownership and business rules where they already live.
 */
export interface McpToolDefinition<
  Shape extends z.ZodRawShape = z.ZodRawShape,
> {
  name: string;
  title: string;
  description: string;
  scope: PatScope;
  /**
   * Only for system admins: not listed to anyone else, and refused (403) if
   * called by name. The same rule as SystemAdminGuard on the REST side.
   */
  systemAdminOnly?: boolean;
  input: Shape;
  annotations: ToolAnnotations;
  // A JSON object: MCP structuredContent must be an object, so lists are wrapped.
  handler(
    args: z.infer<z.ZodObject<Shape>>,
    ctx: McpToolContext,
  ): Promise<Record<string, unknown>>;
}

/** Typed helper so each tool's handler sees its own argument types. */
export function defineTool<Shape extends z.ZodRawShape>(
  def: McpToolDefinition<Shape>,
): McpToolDefinition {
  return def;
}

/** A domain's tools. Each implementation depends only on that domain's services. */
export interface McpToolProvider {
  tools(): McpToolDefinition[];
}

export const MCP_TOOL_PROVIDERS = Symbol('MCP_TOOL_PROVIDERS');

/*
 * Every tool follows the same shape, so a client that learned one knows them all
 * (the server instructions say the same to the client):
 * - An id argument is named after what it points to (sessionId, planId,
 *   agentConfigurationId, ...), the same name in every tool; see idArg.
 * - <things>_list returns { items } with a summary per item; <things>_get returns
 *   the full object. Paged lists add their paging fields next to items.
 * - <things>_update takes the id plus only the fields to change, flat, named as
 *   in <things>_create.
 * - Every write returns the resulting object as the matching _get shows it.
 * - Errors are { error: { status, message } }; 404 also means "not yours".
 */

/** An id argument, saying which tool lists them. */
export function idArg(what: string, from: string) {
  return z.string().describe(`Id of the ${what}, from ${from}`);
}

export const READ_ONLY: ToolAnnotations = {
  readOnlyHint: true,
  openWorldHint: false,
};
export const CREATES: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};
export const UPDATES: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};
// Ends something running: a session, an agent, an invitation link.
export const ENDS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};
// Permanently removes a row. Every delete follows its REST route's access rule
// (#233, #236), with no more reach for a system admin than the app gives one.
// The exception is agents_delete, which is for system admins only (#233).
// Every tool with these annotations needs the mcp:delete scope (#1048).
export const DELETES: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};
