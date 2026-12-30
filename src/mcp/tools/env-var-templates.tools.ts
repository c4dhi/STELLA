import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { EnvVarTemplatesService } from '../../env-var-templates/env-var-templates.service.js';
import { CreateEnvVarTemplateDto } from '../../env-var-templates/dto/create-env-var-template.dto.js';
import { UpdateEnvVarTemplateDto } from '../../env-var-templates/dto/update-env-var-template.dto.js';
import { SecretRequestsService } from '../../secret-requests/secret-requests.service.js';
import { McpOAuthUrls } from '../../mcp-oauth/mcp-oauth.urls.js';
import { refuseSecrets, secretRequestLink } from '../secret-request-link.js';
import {
  CREATES,
  DELETES,
  McpToolProvider,
  READ_ONLY,
  UPDATES,
  defineTool,
  idArg,
} from '../mcp.types.js';

const envVarTemplateId = idArg('env var template', 'env_var_templates_list');

const variables = z
  .record(z.string(), z.string())
  .describe(
    'Variable name to value, for settings the agent type declares with a non-secret type (string, boolean, ' +
      'integer, number, enum). Secrets, addresses (format url), untyped settings and custom variables are refused here: they are ' +
      'entered by the user through a secret request link, never in this chat.',
  );

/** Env var templates: the API keys and settings an agent type's env declares. */
@Injectable()
export class EnvVarTemplatesTools implements McpToolProvider {
  constructor(
    private readonly envVarTemplates: EnvVarTemplatesService,
    private readonly secretRequests: SecretRequestsService,
    private readonly urls: McpOAuthUrls,
  ) {}

  tools() {
    return [
      defineTool({
        name: 'env_var_templates_list',
        title: 'List env var templates',
        description:
          "The user's env var templates (API keys for agents), with variable names only, never values. " +
          "Pass one as envVarTemplateId to agents_deploy when the agent type's required env vars need it; " +
          'a template only fits agents of its agentTypeId. invalid names the settings whose stored value does ' +
          'not fit their type or range (agents_deploy refuses those until they are fixed in the app); ' +
          'needsCheck is true for a template not saved since settings became typed.',
        scope: 'mcp:read',
        input: {},
        annotations: READ_ONLY,
        handler: async (_args, { auth }) => ({
          items: (
            await this.envVarTemplates.findAllByUser(auth.user.userId)
          ).map(
            ({
              id,
              name,
              description,
              variableKeys,
              agentTypeId,
              invalid,
              needsCheck,
            }) => ({
              id,
              name,
              description,
              variableKeys,
              agentTypeId,
              invalid,
              needsCheck,
            }),
          ),
        }),
      }),
      defineTool({
        name: 'env_var_templates_get',
        title: 'Get an env var template',
        description:
          'One env var template: its declared settings whose type is readable (string, boolean, integer, ' +
          'number, enum) show their stored value; secrets, addresses (format url) and custom variables show as variableKeys only. ' +
          'missingSecrets names the required env vars it does not hold yet; pendingSecretRequest is the open ' +
          'link for them, if any (its url is shown only once: ask secret_requests_create for a new one).',
        scope: 'mcp:read',
        input: { envVarTemplateId },
        annotations: READ_ONLY,
        handler: async ({ envVarTemplateId }, { auth }) => {
          const userId = auth.user.userId;
          const template = await this.envVarTemplates.findOne(
            envVarTemplateId,
            userId,
          );
          const pending =
            await this.secretRequests.pendingForTemplate(envVarTemplateId);
          return {
            ...template,
            missingSecrets: await this.secretRequests.missingTemplateSecrets(
              envVarTemplateId,
              userId,
            ),
            pendingSecretRequest: pending
              ? {
                  secretRequestId: pending.secretRequestId,
                  keys: pending.keys,
                  expiresAt: pending.expiresAt,
                }
              : null,
          };
        },
      }),
      defineTool({
        name: 'env_var_templates_create',
        title: 'Create an env var template',
        description:
          'Create an env var template for exactly one agentTypeId. variables takes only non-secret settings; ' +
          'a call with a secret or an address (format url) in it is refused and saves nothing. When required env vars are still missing, the ' +
          'answer carries secretRequest: a link to give the user, where they enter them in STELLA. Refused, ' +
          "naming each one, when a value doesn't fit what the type declares for it.",
        scope: 'mcp:write',
        input: {
          name: z.string().min(1).max(255),
          description: z.string().max(2000).optional(),
          variables: variables.optional(),
          agentTypeId: idArg('agent type', 'agent_types_list'),
        },
        annotations: CREATES,
        handler: async (args, ctx) => {
          const userId = ctx.auth.user.userId;
          const values = args.variables ?? {};
          const secrets = await this.secretRequests.secretKeysFor(
            args.agentTypeId,
            Object.keys(values),
          );
          if (secrets.length > 0) {
            refuseSecrets(
              secrets,
              'Create the template without them; the answer carries a link where the user enters them in STELLA.',
            );
          }
          const template = await this.envVarTemplates.create(
            userId,
            await ctx.validate(CreateEnvVarTemplateDto, {
              ...args,
              variables: values,
            }),
          );
          const missing = await this.secretRequests.missingTemplateSecrets(
            template.id,
            userId,
          );
          return {
            ...template,
            missingSecrets: missing,
            secretRequest:
              missing.length > 0
                ? secretRequestLink(
                    await this.secretRequests.issueForTemplate(
                      userId,
                      template.id,
                      missing,
                    ),
                    this.urls,
                  )
                : null,
          };
        },
      }),
      defineTool({
        name: 'env_var_templates_duplicate',
        title: 'Duplicate an env var template',
        description:
          'Copy an env var template the user owns into a new one, named "`<name>` (Copy)", for the same ' +
          'agentTypeId. The variables themselves are carried over without being re-entered; env_var_templates_update ' +
          'changes the copy.',
        scope: 'mcp:write',
        input: { envVarTemplateId },
        annotations: CREATES,
        handler: async ({ envVarTemplateId }, ctx) => {
          const copy = await this.envVarTemplates.duplicate(
            envVarTemplateId,
            ctx.auth.user.userId,
          );
          return {
            ...(await this.envVarTemplates.findOne(
              copy.id,
              ctx.auth.user.userId,
            )),
          };
        },
      }),
      defineTool({
        name: 'env_var_templates_update',
        title: 'Update an env var template',
        description:
          "Change a template's name, description or variables. variables adds or overwrites non-secret " +
          'settings by name; removeKeys deletes any key by name. A call with a secret or an address (format url) in variables is refused, ' +
          'saves nothing, and carries secretRequest: a link for the user to enter those keys in STELLA. ' +
          "The template's agentTypeId can't change; duplicate it under the desired type instead.",
        scope: 'mcp:write',
        input: {
          envVarTemplateId,
          name: z.string().min(1).max(255).optional(),
          description: z.string().max(2000).optional(),
          variables: variables.optional(),
          removeKeys: z.array(z.string()).optional(),
        },
        annotations: UPDATES,
        handler: async ({ envVarTemplateId, ...fields }, ctx) => {
          const userId = ctx.auth.user.userId;
          const current = await this.envVarTemplates.findOne(
            envVarTemplateId,
            userId,
          );
          const secrets = await this.secretRequests.secretKeysFor(
            current.agentTypeId,
            Object.keys(fields.variables ?? {}),
          );
          if (secrets.length > 0) {
            refuseSecrets(
              secrets,
              'Give the user the link in secretRequest instead; they enter the values there.',
              secretRequestLink(
                await this.secretRequests.issueForTemplate(
                  userId,
                  envVarTemplateId,
                  secrets,
                ),
                this.urls,
              ),
            );
          }
          return {
            ...(await this.envVarTemplates.update(
              envVarTemplateId,
              userId,
              await ctx.validate(UpdateEnvVarTemplateDto, fields),
            )),
          };
        },
      }),
      defineTool({
        name: 'env_var_templates_delete',
        title: 'Delete an env var template',
        description:
          "Delete one of the user's own env var templates, as in the app. Nobody, a system admin included, " +
          "can delete another user's.",
        scope: 'mcp:delete',
        input: { envVarTemplateId },
        annotations: DELETES,
        handler: async ({ envVarTemplateId }, ctx) => ({
          ...(await this.envVarTemplates.remove(
            envVarTemplateId,
            ctx.auth.user.userId,
          )),
        }),
      }),
    ];
  }
}
