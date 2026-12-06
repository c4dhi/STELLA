import { BadRequestException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { SecretRequestsService } from '../../secret-requests/secret-requests.service.js';
import { McpOAuthUrls } from '../../mcp-oauth/mcp-oauth.urls.js';
import {
  CREATES,
  McpToolProvider,
  READ_ONLY,
  defineTool,
  idArg,
} from '../mcp.types.js';
import { secretRequestLink } from '../secret-request-link.js';

/**
 * Secret request links (#1078): the only way a secret reaches STELLA from an
 * MCP client. The tool returns a link; the user fills it in STELLA.
 */
@Injectable()
export class SecretRequestsTools implements McpToolProvider {
  constructor(
    private readonly secretRequests: SecretRequestsService,
    private readonly urls: McpOAuthUrls,
  ) {}

  tools() {
    return [
      defineTool({
        name: 'secret_requests_create',
        title: 'Ask the user for secrets',
        description:
          'Get a one-time link where the user enters secrets in STELLA, so they never pass through this chat. ' +
          'Name exactly one target: envVarTemplateId (with keys; without, the required env vars the template ' +
          'lacks), connectorId (its token), or agentTypeId with keys (env var overrides for one agents_deploy, ' +
          'passed there as secretRequestId). Give the user the url; it works once, for them only, within ' +
          '10 minutes. A new link for the same template or connector replaces the open one. Never ask for the ' +
          'values in the chat.',
        scope: 'mcp:write',
        input: {
          envVarTemplateId: idArg('env var template', 'env_var_templates_list').optional(),
          connectorId: idArg('connector', 'connectors_list').optional(),
          agentTypeId: idArg('agent type', 'agent_types_list').optional(),
          keys: z
            .array(z.string().max(128))
            .max(50)
            .optional()
            .describe('Env var names to ask for: optional for a template, required for a deploy override'),
        },
        annotations: CREATES,
        handler: async (args, { auth }) => {
          const userId = auth.user.userId;
          const targets = [args.envVarTemplateId, args.connectorId, args.agentTypeId].filter(Boolean);
          if (targets.length !== 1) {
            throw new BadRequestException('Name exactly one of envVarTemplateId, connectorId or agentTypeId');
          }
          if (args.agentTypeId) {
            return secretRequestLink(
              await this.secretRequests.issueForDeploy(userId, args.agentTypeId, args.keys ?? []),
              this.urls,
            );
          }
          if (args.connectorId) {
            if (args.keys) throw new BadRequestException('A connector link asks for its token; keys is for templates');
            return secretRequestLink(
              await this.secretRequests.issueForConnector(userId, args.connectorId),
              this.urls,
            );
          }
          return secretRequestLink(
            await this.secretRequests.issueForTemplate(userId, args.envVarTemplateId!, args.keys),
            this.urls,
          );
        },
      }),
      defineTool({
        name: 'secret_requests_get',
        title: 'Check a secret request',
        description:
          'Whether the user has filled a secret request link yet. state is pending, filled, used (a deploy ' +
          'took it), expired or cancelled (a newer link replaced it). keysSet names what was entered; values ' +
          'are never returned.',
        scope: 'mcp:read',
        input: { secretRequestId: idArg('secret request', 'secret_requests_create') },
        annotations: READ_ONLY,
        handler: async ({ secretRequestId }, { auth }) => ({
          ...(await this.secretRequests.get(secretRequestId, auth.user.userId)),
        }),
      }),
    ];
  }
}
