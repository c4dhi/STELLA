import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AgentImageService } from '../../agent-image/agent-image.service.js';
import { AgentsService } from '../../agents/agents.service.js';
import { CreateAgentDto } from '../../agents/dto/create-agent.dto.js';
import type { AgentRequirements } from '../../agents/agent-requirements.js';
import { defaultAgentType } from '../../agents/default-agent-type.js';
import { deployEnvVarProblems } from './deploy-env-vars.util.js';
import { ResourceAccessService } from '../../auth/resource-access.service.js';
import { SecretRequestsService } from '../../secret-requests/secret-requests.service.js';
import {
  CREATES,
  DELETES,
  ENDS,
  McpToolProvider,
  READ_ONLY,
  defineTool,
  idArg,
} from '../mcp.types.js';

const agentId = idArg('agent', 'sessions_get (agents)');
const projectId = idArg('project', 'projects_list');
const sessionId = idArg('session', 'sessions_list');
const agentTypeId = idArg('agent type', 'agent_types_list');
const dateRangeFields = {
  from: z
    .string()
    .datetime()
    .optional()
    .describe('ISO date; defaults to 30 days ago'),
  to: z.string().datetime().optional().describe('ISO date; defaults to now'),
};

/**
 * What a client needs to follow an agent. Leaves out the deployment snapshot
 * (agentConfig), Kubernetes object names and the encrypted env vars.
 */
export function agentSummary(agent: Record<string, any>) {
  return {
    id: agent.id,
    sessionId: agent.sessionId,
    name: agent.name,
    icon: agent.icon,
    agentType: agent.agentType,
    status: agent.status,
    healthState: agent.healthState,
    lastError: agent.lastError,
    createdAt: agent.createdAt,
    stoppedAt: agent.stoppedAt,
    pausedAt: agent.pausedAt,
    pauseReason: agent.pauseReason,
    ...(agent.podStatus !== undefined ? { podStatus: agent.podStatus } : {}),
  };
}

/** Agents in sessions: deploy, follow, restart and stop them. */
@Injectable()
export class AgentsTools implements McpToolProvider {
  private readonly logger = new Logger(AgentsTools.name);

  constructor(
    private readonly agents: AgentsService,
    private readonly agentImages: AgentImageService,
    private readonly access: ResourceAccessService,
    private readonly secretRequests: SecretRequestsService,
  ) {}

  /**
   * The agent type a deploy gets (the default when none is named), as the
   * user may see it.
   */
  private async deployedType(
    agentTypeId: string | undefined,
    userId: string,
  ): Promise<{ id: string; requirements?: AgentRequirements }> {
    const types = await this.agentImages.getAgentTypesWithInfo({ userId });
    const type = agentTypeId
      ? types.find((t) => t.id === agentTypeId)
      : types.find((t) => t.slug === defaultAgentType());
    if (!type) {
      throw new NotFoundException(`Agent type ${agentTypeId ?? defaultAgentType()} not found`);
    }
    return type as { id: string; requirements?: AgentRequirements };
  }

  /**
   * agents_deploy's envVars, checked against the env the agent type declares
   * (the default type when none is named): only its everyday settings, never
   * a secret (#231, #230).
   */
  private assertDeployEnvVars(
    type: { requirements?: AgentRequirements },
    envVars: Record<string, string> | undefined,
  ): void {
    if (!envVars || Object.keys(envVars).length === 0) return;
    const env = type.requirements?.env ?? { required: [], optional: [] };
    const problems = deployEnvVarProblems(env, envVars);
    if (problems.length > 0) {
      throw new BadRequestException(problems.join('; '));
    }
  }

  /** The slug AgentsService deploys by, for an agent type id. */
  private async agentTypeSlug(agentTypeId: string): Promise<string> {
    const type = (await this.agentImages.getAgentTypesWithInfo()).find(
      (t) => t.id === agentTypeId,
    );
    if (!type) {
      throw new NotFoundException(`Agent type ${agentTypeId} not found`);
    }
    return type.slug;
  }

  tools() {
    return [
      defineTool({
        name: 'agents_deploy',
        title: 'Deploy an agent into a session',
        description:
          'Start an agent in an active session. Starting the pod takes a while: poll agents_get until status is ' +
          'RUNNING. Plan mode (the default) follows planId; without one the agent runs with no plan. Companion ' +
          'mode offers availablePlanIds instead and ignores planId. personaId omitted = the default persona. ' +
          'The STELLA V2 agent type (the default) needs an agentConfigurationId for its type. To override env ' +
          'vars for this one deploy, pass secretRequestId: a deploy override from secret_requests_create ' +
          '(with this agentTypeId) that the user has filled; a deploy uses it up. Refused if it is not filled.',
        scope: 'mcp:write',
        input: {
          sessionId: idArg('session', 'sessions_list'),
          name: z.string().min(1).max(255),
          icon: z.string().max(10).optional().describe('One emoji'),
          agentTypeId: idArg('agent type', 'agent_types_list')
            .optional()
            .describe(
              'Id of the agent type, from agent_types_list; default STELLA V2',
            ),
          planId: idArg('plan template', 'plan_templates_list')
            .optional()
            .describe(
              'Id of the plan template to follow in plan mode, from plan_templates_list; ignored in companion mode',
            ),
          personaId: idArg('persona', 'personas_list').optional(),
          agentConfigurationId: idArg(
            'agent configuration',
            'agent_configurations_list',
          ).optional(),
          mode: z.enum(['plan', 'companion']).optional(),
          availablePlanIds: z
            .array(z.string())
            .max(20)
            .optional()
            .describe('Plan template ids from plan_templates_list'),
          envVarTemplateId: idArg(
            'env var template',
            'env_var_templates_list',
          ).optional(),
          connectorBindings: z
            .array(
              z
                .object({
                  connectorId: idArg(
                    'connector',
                    'connectors_list with this projectId',
                  ),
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
              'Outside MCP servers the agent may call. Every required slot of the agent type needs one; ' +
                'the agent never receives their tokens.',
            ),
          envVars: z
            .record(z.string().max(255), z.string().max(2000))
            .optional()
            .describe(
              'Everyday settings for this deploy, on top of envVarTemplateId: only the optional, non-secret env ' +
                "vars the agent type declares (agent_types_get: requirements.env.optional), e.g. TTS_VOICE from " +
                'tts_voices_list or STELLA_LANGUAGE, plus STELLA_CONVERSATION_STARTS (agent or participant: who ' +
                'opens the conversation; agent makes the participant wait for its first message), which every agent ' +
                'takes. Secrets, addresses (format url) and required variables go in an env var template.',
            ),
          secretRequestId: idArg(
            'filled deploy override',
            'secret_requests_create with agentTypeId',
          ).optional(),
        },
        annotations: CREATES,
        handler: async (args, ctx) => {
          await this.access.assertSessionAccess(ctx.auth.user, args.sessionId);
          const userId = ctx.auth.user.userId;
          const needsType = !!args.secretRequestId || Object.keys(args.envVars ?? {}).length > 0;
          const type = needsType ? await this.deployedType(args.agentTypeId, userId) : undefined;
          if (type) this.assertDeployEnvVars(type, args.envVars);
          // Overrides the user entered through a link (#1078), claimed for
          // this deploy only; their values never come in over MCP. They may
          // not name a key the call's envVars also sets: neither would be
          // sure to win, so the call is refused before the claim.
          const overrideId = args.secretRequestId;
          let override: Record<string, string> | undefined;
          if (overrideId) {
            const summary = await this.secretRequests.get(overrideId, userId);
            const both = summary.keys.filter((k) => k in (args.envVars ?? {}));
            if (both.length > 0) {
              throw new BadRequestException(
                `${both.join(', ')} ${both.length === 1 ? 'is' : 'are'} set both in envVars and in deploy override ` +
                  `${overrideId}; set each key in one place`,
              );
            }
            override = await this.secretRequests.claimDeployOverride(overrideId, userId, type!.id);
          }
          // Named one by one: raw config never comes in over MCP, and envVars
          // only as the non-secret settings checked above.
          const fields = {
            name: args.name,
            icon: args.icon,
            agentType: args.agentTypeId
              ? await this.agentTypeSlug(args.agentTypeId)
              : undefined,
            planId: args.planId,
            personaId: args.personaId,
            agentConfigurationId: args.agentConfigurationId,
            mode: args.mode,
            availablePlanIds: args.availablePlanIds,
            envVarTemplateId: args.envVarTemplateId,
            connectorBindings: args.connectorBindings,
          };
          const envVars =
            args.envVars || override ? { ...(args.envVars ?? {}), ...(override ?? {}) } : undefined;
          let agent: Awaited<ReturnType<AgentsService['create']>>;
          try {
            agent = await this.agents.create(
              args.sessionId,
              Object.assign(await ctx.validate(CreateAgentDto, fields), envVars ? { envVars } : {}),
              userId,
            );
          } catch (error) {
            // Refused: the user's override stays available for the next try.
            if (overrideId) await this.secretRequests.releaseDeployOverride(overrideId);
            throw error;
          }
          if (overrideId) {
            // The agent is deployed: a failure to record that must not read as a
            // failed deploy. Its values are dropped later with the stale ones.
            await this.secretRequests.finishDeployOverride(overrideId, agent.id).catch((error: unknown) =>
              this.logger.warn(
                `Deploy override ${overrideId} went to agent ${agent.id}, but recording it failed: ${String(error)}`,
              ),
            );
          }
          return agentSummary(agent);
        },
      }),
      defineTool({
        name: 'agents_get',
        title: 'Get an agent',
        description: 'Status and health of one agent, with its pod status.',
        scope: 'mcp:read',
        input: { agentId },
        annotations: READ_ONLY,
        handler: async ({ agentId }, { auth }) => {
          await this.access.assertAgentAccess(auth.user, agentId);
          return agentSummary(await this.agents.findOne(agentId));
        },
      }),
      defineTool({
        name: 'agent_logs_get',
        title: 'Get agent logs',
        description:
          "The last 100 lines of the agent pod's log. Empty when the pod is gone.",
        scope: 'mcp:read',
        input: { agentId },
        annotations: READ_ONLY,
        handler: async ({ agentId }, { auth }) => {
          await this.access.assertAgentAccess(auth.user, agentId);
          return { logs: await this.agents.getLogs(agentId) };
        },
      }),
      defineTool({
        name: 'agents_restart',
        title: 'Restart an agent',
        description:
          'Restart an agent with the configuration it was deployed with. Its current conversation turn is cut off.',
        scope: 'mcp:write',
        input: { agentId },
        annotations: { ...ENDS, idempotentHint: false },
        handler: async ({ agentId }, { auth }) => {
          await this.access.assertAgentAccess(auth.user, agentId);
          return agentSummary(await this.agents.restart(agentId));
        },
      }),
      defineTool({
        name: 'agents_stop',
        title: 'Stop an agent',
        description:
          'Stop an agent and remove its pod. The agent and its messages stay; agents_restart brings it back.',
        scope: 'mcp:write',
        input: { agentId },
        annotations: ENDS,
        handler: async ({ agentId }, { auth }) => {
          await this.access.assertAgentAccess(auth.user, agentId);
          await this.agents.remove(agentId);
          return agentSummary(await this.agents.findOne(agentId));
        },
      }),
      defineTool({
        name: 'agents_delete',
        title: 'Delete an agent',
        description:
          'Delete any agent for good, as a system admin: stops its pod if it still runs, then removes the agent. ' +
          'Different from agents_stop, which keeps the agent so agents_restart can bring it back.',
        scope: 'mcp:delete',
        systemAdminOnly: true,
        input: { agentId },
        annotations: DELETES,
        handler: async ({ agentId }) => ({
          ...(await this.agents.delete(agentId)),
        }),
      }),
      defineTool({
        name: 'agent_metrics_get',
        title: 'Get agent type metrics',
        description:
          'Per-stage latency stats (mean/p50/p95/min/max) for every session of one agent type in a project over ' +
          'a date range, with outlier sessions (any stage over 2x the global p50) and a summary across stages.',
        scope: 'mcp:read',
        input: { projectId, agentTypeId, ...dateRangeFields },
        annotations: READ_ONLY,
        handler: async ({ projectId, agentTypeId, from, to }, { auth }) => {
          this.access.assertProjectMember(auth.user, projectId);
          const slug = await this.agentTypeSlug(agentTypeId);
          return {
            ...(await this.agents.getAgentMetrics(
              projectId,
              slug,
              from ? new Date(from) : undefined,
              to ? new Date(to) : undefined,
            )),
          };
        },
      }),
      defineTool({
        name: 'agent_metrics_timeline_get',
        title: "Get an agent type's latency timeline",
        description:
          'The raw latency points of one stage for an agent type in a project since a time, oldest first, as ' +
          "the agent metrics page's live chart: { points: [{ timestamp, timing_ms, sessionId }] }. " +
          'agent_metrics_get has the summary.',
        scope: 'mcp:read',
        input: {
          projectId,
          agentTypeId,
          since: z
            .string()
            .datetime()
            .optional()
            .describe('ISO date; defaults to one hour ago'),
          stage: z
            .string()
            .min(1)
            .max(100)
            .optional()
            .describe("Stage name, as in agent_metrics_get; defaults to 'ttfab'"),
        },
        annotations: READ_ONLY,
        handler: async ({ projectId, agentTypeId, since, stage }, { auth }) => {
          this.access.assertProjectMember(auth.user, projectId);
          const slug = await this.agentTypeSlug(agentTypeId);
          return {
            ...(await this.agents.getMetricsTimeline(
              projectId,
              slug,
              since ? new Date(since) : new Date(Date.now() - 3600000),
              stage ?? 'ttfab',
            )),
          };
        },
      }),
      defineTool({
        name: 'agent_metrics_stage_points_get',
        title: "Get one stage's per-session latency",
        description:
          "Each session's average for one stage of an agent type in a project over a date range, as the " +
          "metrics page's drill-down: { points }. Stage names are in agent_metrics_get.",
        scope: 'mcp:read',
        input: {
          projectId,
          agentTypeId,
          stageName: z.string().min(1).max(100).describe('Stage name, as in agent_metrics_get'),
          ...dateRangeFields,
        },
        annotations: READ_ONLY,
        handler: async ({ projectId, agentTypeId, stageName, from, to }, { auth }) => {
          this.access.assertProjectMember(auth.user, projectId);
          const slug = await this.agentTypeSlug(agentTypeId);
          return {
            ...(await this.agents.getStageDataPoints(
              projectId,
              slug,
              stageName,
              from ? new Date(from) : new Date(Date.now() - 30 * 86400000),
              to ? new Date(to) : new Date(),
            )),
          };
        },
      }),
      defineTool({
        name: 'agent_metrics_plan_completion_list',
        title: 'List plan completion per session',
        description:
          "How far each session of an agent type in a project got through its plan over a date range, as the " +
          "metrics page's plan-completion drill-down: { sessions }.",
        scope: 'mcp:read',
        input: { projectId, agentTypeId, ...dateRangeFields },
        annotations: READ_ONLY,
        handler: async ({ projectId, agentTypeId, from, to }, { auth }) => {
          this.access.assertProjectMember(auth.user, projectId);
          const slug = await this.agentTypeSlug(agentTypeId);
          return {
            ...(await this.agents.getPlanCompletionSessions(
              projectId,
              slug,
              from ? new Date(from) : new Date(Date.now() - 30 * 86400000),
              to ? new Date(to) : new Date(),
            )),
          };
        },
      }),
      defineTool({
        name: 'session_analytics_get',
        title: "Get a session's latency analytics",
        description:
          "Per-stage latency for one session's turns, with a summary across stages. Different from " +
          'session_state_get (plan progress) and session_transcript_get (the messages themselves).',
        scope: 'mcp:read',
        input: { sessionId },
        annotations: READ_ONLY,
        handler: async ({ sessionId }, { auth }) => {
          await this.access.assertSessionAccess(auth.user, sessionId);
          return { ...(await this.agents.getSessionAnalytics(sessionId)) };
        },
      }),
    ];
  }
}
