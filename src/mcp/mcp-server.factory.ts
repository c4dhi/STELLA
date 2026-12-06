import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  ValidationPipe,
} from '@nestjs/common';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { McpAuditService } from './mcp-audit.service.js';
import {
  MCP_TOOL_PROVIDERS,
  McpAuthContext,
  McpToolContext,
  McpToolDefinition,
  McpToolProvider,
} from './mcp.types.js';

// The version of the tool surface, not of the backend.
const SERVER_INFO = { name: 'stella', version: '1.0.0' };

const INSTRUCTIONS = [
  'STELLA hosts conversational voice agents. An agent is deployed from three parts the user owns:',
  'an agent configuration (pipeline settings for one agent type), a persona (who the agent is: system prompt, voice, language)',
  'and a plan template (what happens in the conversation: states, tasks, deliverables).',
  'Sessions belong to projects and hold the transcript and plan state of their conversations.',
  'To run one: sessions_create, then agents_deploy with a plan, persona and configuration, then session_invitations_create for the link a participant opens.',
  'Read before you write: fetch an existing item to see its exact structure before creating or updating one.',
  'Every tool works the same way.',
  'Ids are named after what they point to (projectId, sessionId, agentId, invitationId, personaId, planId,',
  'agentConfigurationId, agentTypeId, envVarTemplateId, connectorId), with the same name in every tool.',
  '<things>_list returns { items } with a summary of each; <things>_get returns one in full.',
  '<things>_update takes the id and only the fields to change.',
  'Every write returns the resulting object as the matching _get shows it, so there is no need to fetch it again.',
  'A failed call returns { error: { status, message } }; 404 also means the user has no access to it.',
  'platform_settings_get and platform_settings_update are listed only to system admins.',
  'whoami returns toolCount, how many tools this connection should list. If your own tool list has a different',
  'number, it is out of date (STELLA was updated since you connected): tell the user to reconnect the STELLA',
  'connector in their app, rather than saying a tool or feature does not exist.',
].join(' ');

// The same settings as the global pipe in main.ts.
const validationPipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

function errorResult(
  status: number,
  message: string,
  details?: Record<string, unknown>,
): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({ error: { status, message, ...details } }),
      },
    ],
  };
}

/**
 * Extra fields a refusal hands back next to its message, e.g. the secret
 * request link a refused secret should go through instead (#1078). A tool
 * puts them under `details` in the HttpException's response.
 */
function detailsOf(error: HttpException): Record<string, unknown> | undefined {
  const response = error.getResponse();
  if (typeof response !== 'object' || response === null) return undefined;
  const details = (response as { details?: unknown }).details;
  return details && typeof details === 'object'
    ? (JSON.parse(JSON.stringify(details)) as Record<string, unknown>)
    : undefined;
}

function messageOf(error: HttpException): string {
  const response = error.getResponse();
  if (typeof response === 'string') return response;
  const message = (response as { message?: unknown }).message;
  if (Array.isArray(message)) return message.join('; ');
  return typeof message === 'string' ? message : error.message;
}

// Audit rows written for refused calls to hidden tools in one request (#1048).
export const MAX_AUDITED_HIDDEN_CALLS = 20;

/**
 * Builds one McpServer per request (stateless Streamable HTTP), exposing only
 * the tools the caller's token scopes allow. Every call goes through run():
 * scope check, handler, error mapping, audit row.
 */
@Injectable()
export class McpServerFactory {
  private readonly logger = new Logger(McpServerFactory.name);
  private readonly tools: McpToolDefinition[];

  constructor(
    @Inject(MCP_TOOL_PROVIDERS) providers: McpToolProvider[],
    private readonly audit: McpAuditService,
  ) {
    this.tools = providers.flatMap((p) => p.tools());
    const names = new Set<string>();
    for (const tool of this.tools) {
      if (names.has(tool.name))
        throw new Error(`Duplicate MCP tool name: ${tool.name}`);
      names.add(tool.name);
    }
  }

  /** Tool names this caller can see, for tests and logs. */
  toolNamesFor(auth: Pick<McpAuthContext, 'scopes' | 'user'>): string[] {
    return this.tools.filter((t) => this.visibleTo(t, auth)).map((t) => t.name);
  }

  /** The token has the tool's scope, and the user is a system admin if the tool needs one. */
  private visibleTo(tool: McpToolDefinition, auth: Pick<McpAuthContext, 'scopes' | 'user'>): boolean {
    return auth.scopes.includes(tool.scope) && (!tool.systemAdminOnly || auth.user.isSystemAdmin === true);
  }

  /**
   * A tool this caller can't see is never registered, so the SDK answers a
   * call to it by name with "Tool not found" before run() is reached. Record
   * those refusals here, from the JSON-RPC body, so every call is audited (#1048).
   */
  async recordHiddenCalls(body: unknown, auth: McpAuthContext): Promise<void> {
    const messages = Array.isArray(body) ? body : [body];
    const hidden = messages.flatMap((message) => {
      if (message?.method !== 'tools/call') return [];
      const tool = this.tools.find((t) => t.name === message.params?.name);
      return tool && !this.visibleTo(tool, auth) ? [{ tool, message }] : [];
    });
    // A batch could carry any number of these: cap the audit rows one request writes.
    const skipped = hidden.length - MAX_AUDITED_HIDDEN_CALLS;
    if (skipped > 0) {
      this.logger.warn(
        `User ${auth.user.userId} sent ${hidden.length} calls to tools they can't see in one request; ${skipped} not audited`,
      );
    }
    for (const { tool, message } of hidden.slice(0, MAX_AUDITED_HIDDEN_CALLS)) {
      await this.audit.record({
        userId: auth.user.userId,
        tokenId: auth.tokenId,
        oauthGrantId: auth.oauthGrantId,
        tool: tool.name,
        args: message.params?.arguments,
        success: false,
        errorCode: auth.scopes.includes(tool.scope)
          ? 'not_system_admin'
          : 'insufficient_scope',
        durationMs: 0,
      });
    }
  }

  create(auth: McpAuthContext): McpServer {
    const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });
    for (const tool of this.tools) {
      if (!this.visibleTo(tool, auth)) continue;
      server.registerTool(
        tool.name,
        {
          title: tool.title,
          description: tool.description,
          // An unknown key is refused, not dropped: a misspelled or wrongly
          // nested field errors instead of silently saving without it.
          inputSchema: z.object(tool.input).strict(),
          annotations: tool.annotations,
        },
        (args: unknown) => this.run(tool, args, auth),
      );
    }
    return server;
  }

  async run(
    tool: McpToolDefinition,
    args: unknown,
    auth: McpAuthContext,
  ): Promise<CallToolResult> {
    const started = Date.now();
    let success = false;
    let errorCode: string | undefined;
    const ctx: McpToolContext = {
      auth,
      validate: (dto, value) =>
        validationPipe.transform(value ?? {}, { type: 'body', metatype: dto }),
      visibleToolCount: this.toolNamesFor(auth).length,
    };
    try {
      // Tools a token cannot use are not listed, but a client may still call one by name.
      if (!auth.scopes.includes(tool.scope)) {
        errorCode = 'insufficient_scope';
        return errorResult(
          403,
          `This access token does not have the ${tool.scope} scope`,
        );
      }
      if (tool.systemAdminOnly && auth.user.isSystemAdmin !== true) {
        errorCode = 'not_system_admin';
        return errorResult(403, `${tool.name} is for system admins only`);
      }
      const result = await tool.handler((args ?? {}) as never, ctx);
      // Round-trip to plain JSON (Dates become strings) so structuredContent matches the text.
      const json = JSON.parse(JSON.stringify(result)) as Record<
        string,
        unknown
      >;
      success = true;
      return {
        content: [{ type: 'text', text: JSON.stringify(json, null, 2) }],
        structuredContent: json,
      };
    } catch (error) {
      if (error instanceof HttpException) {
        errorCode = String(error.getStatus());
        return errorResult(
          error.getStatus(),
          messageOf(error),
          detailsOf(error),
        );
      }
      errorCode = 'internal';
      this.logger.error(
        `MCP tool ${tool.name} failed: ${error?.message}`,
        error?.stack,
      );
      return errorResult(500, 'The tool failed with an internal error');
    } finally {
      await this.audit.record({
        userId: auth.user.userId,
        tokenId: auth.tokenId,
        oauthGrantId: auth.oauthGrantId,
        tool: tool.name,
        args,
        success,
        errorCode,
        durationMs: Date.now() - started,
      });
    }
  }
}
