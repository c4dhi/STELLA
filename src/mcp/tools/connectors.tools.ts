import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ConnectorsService } from '../../connectors/connectors.service.js';
import {
  CallConnectorToolDto,
  CreateConnectorDto,
  SetConnectorSharesDto,
  UpdateConnectorDto,
} from '../../connectors/dto/connector.dto.js';
import {
  CREATES,
  DELETES,
  McpToolProvider,
  READ_ONLY,
  UPDATES,
  defineTool,
  idArg,
} from '../mcp.types.js';
import { SecretRequestsService } from '../../secret-requests/secret-requests.service.js';
import { McpOAuthUrls } from '../../mcp-oauth/mcp-oauth.urls.js';
import { refuseSecrets, secretRequestLink } from '../secret-request-link.js';

// Mirrors CreateConnectorDto / UpdateConnectorDto, which do the real validation.
const connectorFields = {
  name: z
    .string()
    .min(1)
    .max(100)
    .describe(
      'Shown in Settings and the deploy wizard, e.g. "ELIAS interview questions"',
    ),
  icon: z
    .string()
    .max(32)
    .optional()
    .describe(
      'An emoji shown on the connector card, e.g. "🗂️". An empty string clears it.',
    ),
  description: z
    .string()
    .max(500)
    .optional()
    .describe(
      "What the connector is for, in the user's words. An empty string clears it.",
    ),
  handle: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,39}$/)
    .describe(
      'How agents address it: lowercase letters, digits, hyphens, max 40. Unique per user.',
    ),
  url: z
    .string()
    .min(1)
    .max(2048)
    .describe(
      'The MCP endpoint (Streamable HTTP), e.g. https://example.org/mcp',
    ),
  authType: z.enum(['bearer', 'none']).optional().describe('Default bearer'),
  // Kept in the schema only so a client that sends it gets a clear refusal
  // instead of a generic "unknown key" (#1078). It is never stored from here.
  token: z
    .string()
    .optional()
    .describe(
      'Do not send. A token is refused here and nothing is saved: the user enters it in STELLA through ' +
        'the secretRequest link this tool returns for a bearer connector.',
    ),
};

const connectorId = idArg('connector', 'connectors_list');

/** Connectors: outside MCP servers the user's agents call through STELLA. */
@Injectable()
export class ConnectorsTools implements McpToolProvider {
  constructor(
    private readonly connectors: ConnectorsService,
    private readonly secretRequests: SecretRequestsService,
    private readonly urls: McpOAuthUrls,
  ) {}

  /** The link for a bearer connector still waiting for its token. */
  private async tokenLink(connector: { id: string; awaitingToken: boolean }, userId: string) {
    return connector.awaitingToken
      ? secretRequestLink(await this.secretRequests.issueForConnector(userId, connector.id), this.urls)
      : null;
  }

  tools() {
    return [
      defineTool({
        name: 'connectors_list',
        title: 'List connectors',
        description:
          "The user's own connectors (outside MCP servers their agents can call). With projectId: the ones " +
          'that can be bound to an agent in that project, the own ones plus those other members shared with it ' +
          '(owned: false). Credentials are never returned.',
        scope: 'mcp:read',
        input: {
          projectId: idArg('project', 'projects_list').optional(),
        },
        annotations: READ_ONLY,
        handler: async ({ projectId }, { auth }) => ({
          items: projectId
            ? await this.connectors.listAvailable(auth.user.userId, projectId)
            : await this.connectors.list(auth.user.userId),
        }),
      }),
      defineTool({
        name: 'connectors_get',
        title: 'Get a connector',
        description:
          "One of the user's own connectors: status, last error, tool list from the last test, and the projects " +
          'it is shared with. hasCredential says whether a token is stored; the token itself is never returned.',
        scope: 'mcp:read',
        input: { connectorId },
        annotations: READ_ONLY,
        handler: async ({ connectorId }, { auth }) =>
          this.connectors.get(connectorId, auth.user.userId),
      }),
      defineTool({
        name: 'connectors_create',
        title: 'Add a connector',
        description:
          'Add an outside MCP server. Never send its token: for a bearer connector (the default) the answer ' +
          'carries secretRequest, a link to give the user, where they enter the token in STELLA. Once ' +
          'secret_requests_get says it is filled, run connectors_test to check it and load the tool list. ' +
          'Private and cluster-internal addresses are refused.',
        scope: 'mcp:write',
        input: connectorFields,
        annotations: CREATES,
        handler: async (args, ctx) => {
          if (args.token !== undefined) {
            refuseSecrets(
              ['token'],
              'Add the connector without it; the answer carries a link where the user enters the token in STELLA.',
            );
          }
          const userId = ctx.auth.user.userId;
          const connector = await this.connectors.create(
            userId,
            await ctx.validate(CreateConnectorDto, args),
            { tokenLater: true },
          );
          return { ...connector, secretRequest: await this.tokenLink(connector, userId) };
        },
      }),
      defineTool({
        name: 'connectors_update',
        title: 'Update a connector',
        description:
          'Change fields of a connector the user owns. Omitted fields stay as they are. Never send a token: ' +
          'a call with one is refused, saves nothing, and carries secretRequest, a link where the user enters ' +
          'the new token in STELLA. Changing url or authType resets the status to untested.',
        scope: 'mcp:write',
        input: { connectorId, ...z.object(connectorFields).partial().shape },
        annotations: UPDATES,
        handler: async ({ connectorId, ...changes }, ctx) => {
          const userId = ctx.auth.user.userId;
          if (changes.token !== undefined) {
            // A link needs a bearer connector. One still without auth gets it
            // from the same call without the token, which switches it first.
            const current = await this.connectors.get(connectorId, userId);
            if (current.authType !== 'bearer') {
              refuseSecrets(
                ['token'],
                'Call connectors_update again without token; with authType bearer its answer carries a link ' +
                  'where the user enters the token in STELLA.',
              );
            }
            refuseSecrets(
              ['token'],
              'Give the user the link in secretRequest instead; they enter the token there.',
              secretRequestLink(
                await this.secretRequests.issueForConnector(userId, connectorId),
                this.urls,
              ),
            );
          }
          const connector = await this.connectors.update(
            connectorId,
            userId,
            await ctx.validate(UpdateConnectorDto, changes),
            { tokenLater: true },
          );
          // Only a switch to bearer asks for a token here: issuing on every
          // edit would replace a link the user may be filling right now.
          return {
            ...connector,
            secretRequest:
              changes.authType === 'bearer' ? await this.tokenLink(connector, userId) : null,
          };
        },
      }),
      defineTool({
        name: 'connectors_test',
        title: 'Test a connector',
        description:
          'Connect to the server (MCP initialize + tools/list) with the stored token and store the result. ' +
          'Returns { ok, errorCode?, error?, connector }.',
        scope: 'mcp:write',
        input: { connectorId },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
        handler: async ({ connectorId }, { auth }) =>
          this.connectors.test(
            connectorId,
            auth.user.userId,
          ) as unknown as Promise<Record<string, unknown>>,
      }),
      defineTool({
        name: 'connector_shares_set',
        title: 'Share a connector with projects',
        description:
          'Replace the set of projects a connector the user owns is shared with; [] unshares it everywhere. ' +
          "Only projects the user is a member of. Members' agents can then call it with the owner's token " +
          '(they never see the token), and calls stop at once when it is unshared.',
        scope: 'mcp:write',
        input: {
          connectorId,
          projectIds: z
            .array(z.string())
            .max(100)
            .describe('Project ids from projects_list'),
        },
        annotations: UPDATES,
        handler: async ({ connectorId, projectIds }, ctx) => {
          const dto = await ctx.validate(SetConnectorSharesDto, { projectIds });
          return this.connectors.setShares(
            connectorId,
            ctx.auth.user.userId,
            dto.projectIds,
          );
        },
      }),
      defineTool({
        name: 'connector_tools_call',
        title: "Call one of a connector's tools",
        description:
          "Run one tool of a connector the user owns, with the stored token, as the connector page's \"Try it\" " +
          'does. Tool names and their arguments are in connectors_get (tools, from the last connectors_test). ' +
          'The call can change things on the outside server, and it shows up in connector_calls_list. Returns ' +
          '{ ok, isError, content, structuredContent?, errorCode?, error?, durationMs }.',
        scope: 'mcp:write',
        input: {
          connectorId,
          tool: z
            .string()
            .min(1)
            .max(200)
            .describe("The tool's name, from connectors_get (tools)"),
          arguments: z
            .record(z.string(), z.unknown())
            .optional()
            .describe("The tool's arguments, as its inputSchema in connectors_get describes them"),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: true,
        },
        handler: async ({ connectorId, tool, arguments: args }, ctx) => {
          const dto = await ctx.validate(CallConnectorToolDto, {
            arguments: args,
          });
          return {
            ...(await this.connectors.callTool(
              connectorId,
              ctx.auth.user.userId,
              tool,
              dto.arguments,
            )),
          };
        },
      }),
      defineTool({
        name: 'connector_calls_list',
        title: "List a connector's recent calls",
        description:
          "The latest calls of a connector the user owns, newest first, as on the connector page: tests, " +
          'connector_tools_call and agents\' tool calls. Each has the operation, tool, success, errorCode, ' +
          'durationMs, createdAt and the calling agent\'s name; never the arguments or the token.',
        scope: 'mcp:read',
        input: {
          connectorId,
          limit: z
            .number()
            .int()
            .min(1)
            .max(50)
            .optional()
            .describe('How many, newest first; default 20, at most 50'),
        },
        annotations: READ_ONLY,
        handler: async ({ connectorId, limit }, { auth }) => ({
          items: await this.connectors.recentCalls(
            connectorId,
            auth.user.userId,
            limit,
          ),
        }),
      }),
      defineTool({
        name: 'connectors_delete',
        title: 'Delete a connector',
        description:
          'Delete a connector the user owns, with its token and its shares. Agents already running with it can ' +
          'no longer call it; a deploy that binds it is refused.',
        scope: 'mcp:delete',
        input: { connectorId },
        annotations: DELETES,
        handler: async ({ connectorId }, ctx) => ({
          ...(await this.connectors.remove(connectorId, ctx.auth.user.userId)),
          id: connectorId,
        }),
      }),
    ];
  }
}
