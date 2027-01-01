import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import { ResourceAccessService } from '../../auth/resource-access.service.js';
import { assertCanDeleteProject } from '../../projects/project-delete-access.js';
import { AgentImageService } from '../../agent-image/agent-image.service.js';
import type { AgentRequirements } from '../../agents/agent-requirements.js';
import { ProjectsService } from '../../projects/projects.service.js';
import { ProjectInvitationsService } from '../../project-invitations/project-invitations.service.js';
import { MetricsService } from '../../metrics/metrics.service.js';
import { PlanTemplatesService } from '../../plan-templates/plan-templates.service.js';
import { AgentConfigurationsService } from '../../agent-configurations/agent-configurations.service.js';
import { CreateProjectDto } from '../../projects/dto/create-project.dto.js';
import { UpdateProjectDto } from '../../projects/dto/update-project.dto.js';
import { UpdatePublicConfigDto } from '../../projects/dto/update-public-config.dto.js';
import { InviteCollaboratorDto } from '../../project-invitations/dto/project-invitation.dto.js';
import {
  CREATES,
  DELETES,
  ENDS,
  McpToolProvider,
  READ_ONLY,
  UPDATES,
  defineTool,
  idArg,
} from '../mcp.types.js';
import { publicEnvVarProblems } from './deploy-env-vars.util.js';
import { mergePublicAgentConfig } from './public-agent-config.util.js';

const projectId = idArg('project', 'projects_list');
const userId = idArg('user', 'project_collaborators_list');
const projectInvitationId = idArg(
  'project invitation',
  'project_collaborators_list (pendingInvitations[].invitationId) or user_messages_list (metadata.invitationId)',
);

// Same shape as agents_deploy's connectorBindings: raw config and env var
// values never come in over MCP, only ids.
const connectorBindings = z
  .array(
    z
      .object({
        connectorId: idArg('connector', 'connectors_list with this projectId'),
        slot: z
          .string()
          .optional()
          .describe(
            'A connector slot the agent type declares in agent.yaml (connectors)',
          ),
        handle: z
          .string()
          .optional()
          .describe(
            'Name the agent uses; defaults to the slot, then the connector handle',
          ),
      })
      .strict(),
  )
  .max(20)
  .optional()
  .describe(
    'Outside MCP servers the public agent may call. The agent is deployed as the project owner, so each ' +
      "must be the owner's own connector or shared with the project.",
  );

/** Projects: their settings, public setup and link, and collaborators. */
@Injectable()
export class ProjectsTools implements McpToolProvider {
  constructor(
    private readonly projects: ProjectsService,
    private readonly collaborators: ProjectInvitationsService,
    private readonly access: ResourceAccessService,
    private readonly config: ConfigService,
    private readonly metrics: MetricsService,
    private readonly plans: PlanTemplatesService,
    private readonly configurations: AgentConfigurationsService,
    private readonly agentImages: AgentImageService,
  ) {}

  /**
   * Refuses a public agent env var that may only be entered in STELLA. The
   * public agent runs as the project owner, so the owner's agent types are the
   * ones it can be; a caller may not see all of them.
   */
  private async assertPublicEnvVars(
    envVars: Record<string, string> | undefined,
    projectId: string,
    callerId: string,
  ): Promise<void> {
    const names = Object.keys(envVars ?? {});
    if (names.length === 0) return;
    const userId = (await this.projects.ownerIdOf(projectId)) ?? callerId;
    const types = (await this.agentImages.getAgentTypesWithInfo({ userId, projectId })) as { requirements?: AgentRequirements }[];
    const problems = publicEnvVarProblems(types.map((t) => t.requirements?.env), names);
    if (problems.length > 0) throw new BadRequestException(problems.join('; '));
  }

  private baseUrl(): string {
    return (
      this.config.get<string>('PUBLIC_FRONTEND_URL') || 'http://localhost:8080'
    );
  }

  /**
   * The public agent config without its secrets: envVars' names only, never
   * their values, and plan/pipelineConfig collapsed to whether one is set —
   * the same "no raw config or env var values over MCP" rule projects_public_update's
   * input already follows, applied to what projects_get hands back (#200 review).
   */
  private publicAgentConfigSummary(raw: unknown) {
    if (!raw || typeof raw !== 'object') return null;
    const config = raw as Record<string, unknown>;
    return {
      name: config.name,
      icon: config.icon,
      agentConfigurationId: config.agentConfigurationId,
      personaId: config.personaId,
      envVarTemplateId: config.envVarTemplateId,
      connectorBindings: config.connectorBindings,
      mode: config.mode,
      availablePlanIds: config.availablePlanIds,
      hasPlan: config.plan !== undefined,
      hasPipelineConfig: config.pipelineConfig !== undefined,
      envVarKeys:
        config.envVars && typeof config.envVars === 'object'
          ? Object.keys(config.envVars)
          : [],
    };
  }

  /** A project as projects_get shows it; creates and updates return this too. */
  private async detail(projectId: string) {
    const project = await this.projects.findOne(projectId);
    return {
      id: project.id,
      name: project.name,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      agentInactivityTimeoutMinutes: project.agentInactivityTimeoutMinutes,
      closeSessionWhenEmpty: project.closeSessionWhenEmpty,
      showParticipantCodes: project.showParticipantCodes,
      isPublic: project.isPublic,
      publicToken: project.publicToken,
      publicAgentTypeId: project.publicAgentTypeId,
      publicAgentConfig: this.publicAgentConfigSummary(
        project.publicAgentConfig,
      ),
      publicVisualizerType: project.publicVisualizerType,
      publicVisualizerLocked: project.publicVisualizerLocked,
      publicMaxSessionDurationSeconds: project.publicMaxSessionDurationSeconds,
      publicWelcomeMessage: project.publicWelcomeMessage,
      publicExpiresAt: project.publicExpiresAt,
      publicEnabled: project.publicEnabled,
      sessions: project.sessions.map((session) => ({
        id: session.id,
        name: session.name,
        status: session.status,
        createdAt: session.createdAt,
        agentCount: session._count.agents,
        participantCount: session._count.participants,
      })),
    };
  }

  tools() {
    return [
      defineTool({
        name: 'projects_list',
        title: 'List projects',
        description:
          'Projects the user is a member of, with session counts. Sessions live in projects.',
        scope: 'mcp:read',
        input: {},
        annotations: READ_ONLY,
        handler: async (_args, { auth }) => ({
          items: (await this.projects.findAll(auth.user.userId)).map(
            (project) => ({
              id: project.id,
              name: project.name,
              isOwner: project.isOwner,
              isPublic: project.isPublic,
              agentInactivityTimeoutMinutes:
                project.agentInactivityTimeoutMinutes,
              closeSessionWhenEmpty: project.closeSessionWhenEmpty,
              showParticipantCodes: project.showParticipantCodes,
              activeSessions: project.activeSessions,
              activeAgents: project.activeAgents,
              totalSessions: project.totalSessions,
              createdAt: project.createdAt,
            }),
          ),
        }),
      }),
      defineTool({
        name: 'projects_get',
        title: 'Get a project',
        description:
          'One project: its settings, public setup, and its 10 most recent sessions with agent and ' +
          'participant counts. sessions_list has every session.',
        scope: 'mcp:read',
        input: { projectId },
        annotations: READ_ONLY,
        handler: async ({ projectId }, { auth }) => {
          this.access.assertProjectMember(auth.user, projectId);
          return this.detail(projectId);
        },
      }),
      defineTool({
        name: 'projects_stats',
        title: 'Get project stats',
        description:
          'Totals for a project: sessions (and how many are active), agents (and how many are running), ' +
          'messages and participants.',
        scope: 'mcp:read',
        input: { projectId },
        annotations: READ_ONLY,
        handler: async ({ projectId }, { auth }) => {
          this.access.assertProjectMember(auth.user, projectId);
          return { ...(await this.projects.getStats(projectId)) };
        },
      }),
      defineTool({
        name: 'project_metrics_get',
        title: 'Get project metrics',
        description:
          'A fuller metrics snapshot than projects_stats: sessions by status (active/closed too), agents by ' +
          "health state, participants currently online, messages sent today, and the project's agent type, " +
          'plan template and public status.',
        scope: 'mcp:read',
        input: { projectId },
        annotations: READ_ONLY,
        handler: async ({ projectId }, { auth }) => {
          this.access.assertProjectMember(auth.user, projectId);
          return { ...(await this.metrics.getProjectMetrics(projectId)) };
        },
      }),
      defineTool({
        name: 'projects_create',
        title: 'Create a project',
        description:
          'Create a project, owned by the caller. Sessions, collaborators and the public link live under it.',
        scope: 'mcp:write',
        input: {
          name: z.string().min(1).max(255),
          agentInactivityTimeoutMinutes: z
            .number()
            .int()
            .min(1)
            .max(1440)
            .nullable()
            .optional()
            .describe(
              'Auto-stop an idle agent after this many minutes; null disables it',
            ),
          closeSessionWhenEmpty: z
            .boolean()
            .optional()
            .describe(
              'Close a session when everyone has left it; default false',
            ),
          showParticipantCodes: z
            .boolean()
            .optional()
            .describe(
              'Show participants a completion, time limit or error code to copy into a survey; default false',
            ),
        },
        annotations: CREATES,
        handler: async (args, ctx) => {
          const project = await this.projects.create(
            await ctx.validate(CreateProjectDto, args),
            ctx.auth.user.userId,
          );
          return this.detail(project.id);
        },
      }),
      defineTool({
        name: 'projects_update',
        title: 'Update a project',
        description: "Change a project's name or its session settings.",
        scope: 'mcp:write',
        input: {
          projectId,
          name: z.string().min(1).max(255).optional(),
          agentInactivityTimeoutMinutes: z
            .number()
            .int()
            .min(1)
            .max(1440)
            .nullable()
            .optional(),
          closeSessionWhenEmpty: z.boolean().optional(),
          showParticipantCodes: z.boolean().optional(),
        },
        annotations: UPDATES,
        handler: async ({ projectId, ...fields }, ctx) => {
          this.access.assertProjectMember(ctx.auth.user, projectId);
          await this.projects.update(
            projectId,
            await ctx.validate(UpdateProjectDto, fields),
          );
          return this.detail(projectId);
        },
      }),
      defineTool({
        name: 'projects_public_update',
        title: 'Update a project’s public setup',
        description:
          'Turn a project public or private, and configure the agent a visitor gets on the public link: its ' +
          'name, icon, agent configuration, persona, env var template and connector bindings, whether it follows ' +
          'one plan or runs as a companion offering a set of plans as activities, the visualizer ' +
          '(e.g. sphere, face, galaxy, text) and whether it is locked, and the maximum session length (60 to ' +
          '7200 seconds). The public agent runs as the project owner, so only the owner may bind or move ' +
          'connectors; enabled pauses the link without losing its configuration. planTemplateId sets the single plan ' +
          'the agent follows (stored as that template\'s content, as the web setup does); agentConfigurationId also ' +
          'stores that configuration\'s pipeline settings; envVars and removeEnvVarKeys change the agent\'s own env ' +
          'vars by name on top of its template, and are never returned; expiresAt ends the link at that time. ' +
          'surveyTemplateId puts a study survey around every visitor\'s conversation, the same way as ' +
          'session_invitations_create; like the other public-only fields, it is ignored when isPublic is false.',
        scope: 'mcp:write',
        input: {
          projectId,
          isPublic: z.boolean(),
          agentTypeId: idArg('agent type', 'agent_types_list').optional(),
          name: z
            .string()
            .max(255)
            .optional()
            .describe(
              "The public agent's display name; required the first time any of the fields below is set",
            ),
          icon: z.string().max(10).optional().describe('One emoji'),
          agentConfigurationId: idArg(
            'agent configuration',
            'agent_configurations_list',
          ).optional(),
          personaId: idArg('persona', 'personas_list').optional(),
          envVarTemplateId: idArg(
            'env var template',
            'env_var_templates_list',
          ).optional(),
          connectorBindings,
          mode: z
            .enum(['plan', 'companion'])
            .optional()
            .describe(
              'Absent = follow a single plan (set it elsewhere, e.g. the create-agent flow). ' +
                '"companion" talks freely and offers availablePlanIds as activities.',
            ),
          availablePlanIds: z
            .array(idArg('plan template', 'plan_templates_list'))
            .max(20)
            .optional()
            .describe('Plans a companion may offer; requires mode "companion".'),
          planTemplateId: idArg('plan template', 'plan_templates_list')
            .nullable()
            .optional()
            .describe(
              'Id of the plan template, from plan_templates_list: the single plan the agent follows, stored as a ' +
                'copy of the template as it is now; null removes it. Not with mode "companion".',
            ),
          envVars: z
            .record(z.string().max(255), z.string().max(10000))
            .optional()
            .describe(
              "The public agent's own env vars, added or overwritten by name on top of its env var template. " +
                'Values pass through this chat, are stored, and are never returned by any tool; projects_get lists ' +
                'only the names. The address of a server (format url in agent_types_get, e.g. CUSTOM_LLM_BASE_URL) is ' +
                'refused: it goes in an env var template.',
            ),
          removeEnvVarKeys: z
            .array(z.string().max(255))
            .max(100)
            .optional()
            .describe("Env var names to remove from the public agent's own env vars"),
          visualizerType: z.string().max(50).optional(),
          visualizerLocked: z.boolean().optional(),
          maxSessionDurationSeconds: z
            .number()
            .int()
            .min(60)
            .max(7200)
            .nullable()
            .optional(),
          welcomeMessage: z
            .string()
            .max(500)
            .nullable()
            .optional()
            .describe(
              'Text every participant sees on screen before their session starts (the agent does not say it); null or empty removes it',
            ),
          expiresAt: z
            .string()
            .datetime({ offset: true })
            .nullable()
            .optional()
            .describe(
              'When the public link stops working, as an ISO 8601 time; null keeps it open indefinitely',
            ),
          enabled: z
            .boolean()
            .optional()
            .describe(
              'Pause or resume the public link without reconfiguring it',
            ),
          surveyTemplateId: z
            .string()
            .optional()
            .describe(
              'A survey template (one the caller can use, from survey_templates_list) to put around every ' +
                "visitor's conversation, replacing any survey the project already had. The project gets its own " +
                'copy; later template edits never reach it. Refused once the project already has survey runs.',
            ),
        },
        annotations: UPDATES,
        handler: async (
          {
            projectId,
            isPublic,
            agentTypeId,
            name,
            icon,
            agentConfigurationId,
            personaId,
            envVarTemplateId,
            connectorBindings,
            mode,
            availablePlanIds,
            visualizerType,
            visualizerLocked,
            maxSessionDurationSeconds,
            welcomeMessage,
            planTemplateId,
            envVars,
            removeEnvVarKeys,
            expiresAt,
            enabled,
            surveyTemplateId,
          },
          ctx,
        ) => {
          this.access.assertProjectMember(ctx.auth.user, projectId);
          const suppliedAgentConfig = Object.fromEntries(
            Object.entries({
              name,
              icon,
              agentConfigurationId,
              personaId,
              envVarTemplateId,
              connectorBindings,
              mode,
              availablePlanIds,
            }).filter(([, value]) => value !== undefined),
          );
          if (planTemplateId && mode === 'companion') {
            throw new BadRequestException(
              'planTemplateId sets the single plan a non-companion agent follows; a companion offers availablePlanIds instead',
            );
          }
          const userId = ctx.auth.user.userId;
          await this.assertPublicEnvVars(envVars, projectId, userId);
          // Ids only over MCP: the plan and pipeline settings are resolved here,
          // with the same access check as plan_templates_get and
          // agent_configurations_get, and stored as the web setup stores them.
          const plan =
            planTemplateId === undefined
              ? undefined
              : planTemplateId === null
                ? null
                : ((await this.plans.findOne(planTemplateId, userId)).content as Record<string, unknown>);
          const pipelineConfig =
            agentConfigurationId === undefined
              ? undefined
              : ((await this.configurations.findOne(agentConfigurationId, userId))
                  .configuration as Record<string, unknown>);
          // The REST route replaces the stored config whole; MCP sends only what
          // changes and never gets stored values back, so merge onto what is
          // stored (#200 review, #229).
          let agentConfig: Record<string, unknown> | undefined;
          const changesAgentConfig =
            Object.keys(suppliedAgentConfig).length > 0 ||
            plan !== undefined ||
            envVars !== undefined ||
            removeEnvVarKeys !== undefined;
          if (changesAgentConfig) {
            const current = await this.projects.findOne(projectId);
            agentConfig = mergePublicAgentConfig(
              current.publicAgentConfig as Record<string, unknown> | null,
              { fields: suppliedAgentConfig, plan, pipelineConfig, envVars, removeEnvVarKeys },
            );
          }
          const dto = await ctx.validate(UpdatePublicConfigDto, {
            isPublic,
            agentTypeId,
            visualizerType,
            visualizerLocked,
            maxSessionDurationSeconds,
            welcomeMessage,
            expiresAt,
            enabled,
            surveyTemplateId,
            ...(agentConfig !== undefined ? { agentConfig } : {}),
          });
          await this.projects.updatePublicConfig(
            projectId,
            dto,
            ctx.auth.user.userId,
          );
          return this.detail(projectId);
        },
      }),
      defineTool({
        name: 'projects_public_link_get',
        title: "Get a project's public link",
        description:
          'The link anyone can open to join a public project, and whether it is currently enabled. ' +
          'null when the project is not public.',
        scope: 'mcp:read',
        input: { projectId },
        annotations: READ_ONLY,
        handler: async ({ projectId }, { auth }) => {
          this.access.assertProjectMember(auth.user, projectId);
          return this.projects.getPublicLink(projectId, this.baseUrl());
        },
      }),
      defineTool({
        name: 'project_collaborators_list',
        title: 'List a project’s collaborators',
        description:
          'Members of a project (the owner and collaborators) and anyone invited but not yet responded.',
        scope: 'mcp:read',
        input: { projectId },
        annotations: READ_ONLY,
        handler: async ({ projectId }, { auth }) => ({
          ...(await this.collaborators.getCollaborators(
            projectId,
            auth.user.userId,
          )),
        }),
      }),
      defineTool({
        name: 'project_collaborators_invite',
        title: 'Invite a collaborator',
        description:
          'Invite a registered user to a project by email. Only the project owner can invite. The invitee gets ' +
          'an inbox message and becomes a member once they accept.',
        scope: 'mcp:write',
        input: {
          projectId,
          email: z.string().email(),
        },
        annotations: CREATES,
        handler: async ({ projectId, email }, ctx) => ({
          ...(await this.collaborators.inviteCollaborator(
            projectId,
            ctx.auth.user.userId,
            await ctx.validate(InviteCollaboratorDto, { email }),
          )),
        }),
      }),
      defineTool({
        name: 'project_collaborators_remove',
        title: 'Remove a collaborator',
        description:
          'Remove a collaborator from a project, and any invitation still pending for them. Only the project ' +
          "owner can remove, and the owner can't remove themself. Returns the project's collaborators afterward.",
        scope: 'mcp:write',
        input: { projectId, userId },
        annotations: ENDS,
        handler: async ({ projectId, userId }, ctx) => {
          await this.collaborators.removeCollaborator(
            projectId,
            ctx.auth.user.userId,
            userId,
          );
          return {
            ...(await this.collaborators.getCollaborators(
              projectId,
              ctx.auth.user.userId,
            )),
          };
        },
      }),
      defineTool({
        name: 'project_invitations_cancel',
        title: 'Cancel a project invitation',
        description:
          "Withdraw a pending invitation to collaborate on a project, and the invitee's inbox message about it. " +
          'Only the project owner can cancel.',
        scope: 'mcp:write',
        input: { invitationId: projectInvitationId },
        annotations: DELETES,
        handler: async ({ invitationId }, ctx) => {
          await this.collaborators.cancelInvitation(
            invitationId,
            ctx.auth.user.userId,
          );
          return { cancelled: true, id: invitationId };
        },
      }),
      defineTool({
        name: 'project_invitations_accept',
        title: 'Accept a project invitation',
        description:
          'Accept a pending invitation sent to the caller and become a collaborator on the project; it shows ' +
          'up in projects_list at once.',
        scope: 'mcp:write',
        input: { invitationId: projectInvitationId },
        annotations: { ...UPDATES, destructiveHint: false, idempotentHint: false },
        handler: async ({ invitationId }, ctx) => ({
          ...(await this.collaborators.acceptInvitation(
            invitationId,
            ctx.auth.user.userId,
          )),
        }),
      }),
      defineTool({
        name: 'project_invitations_decline',
        title: 'Decline a project invitation',
        description: 'Decline a pending invitation sent to the caller.',
        scope: 'mcp:write',
        input: { invitationId: projectInvitationId },
        annotations: ENDS,
        handler: async ({ invitationId }, ctx) => {
          await this.collaborators.declineInvitation(
            invitationId,
            ctx.auth.user.userId,
          );
          return { declined: true, id: invitationId };
        },
      }),
      defineTool({
        name: 'projects_delete',
        title: 'Delete a project',
        description:
          "Delete a project the user owns; a system admin can delete any. Other members can't, as in the app. " +
          'Closes its live sessions and stops every running agent in it first, ' +
          'then removes it and everything under it: sessions, invitations, collaborators.',
        scope: 'mcp:delete',
        input: { projectId },
        annotations: DELETES,
        handler: async ({ projectId }, { auth }) => {
          // The owner, or a system admin: the same rule as REST (#267).
          assertCanDeleteProject(auth.user, projectId);
          return { ...(await this.projects.remove(projectId)) };
        },
      }),
    ];
  }
}
