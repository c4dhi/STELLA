import { jest } from '@jest/globals';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ResourceAccessService } from '../auth/resource-access.service.js';
import {
  MAX_AUDITED_HIDDEN_CALLS,
  McpServerFactory,
} from './mcp-server.factory.js';
import { McpAuthContext } from './mcp.types.js';
import { summarizeToolArgs } from './mcp-audit.util.js';
import { McpBearerGuard } from './guards/mcp-bearer.guard.js';
import { McpOriginGuard } from './guards/mcp-origin.guard.js';
import { CatalogTools } from './tools/catalog.tools.js';
import { PersonasTools } from './tools/personas.tools.js';
import { PlanTemplatesTools } from './tools/plan-templates.tools.js';
import { AgentConfigurationsTools } from './tools/agent-configurations.tools.js';
import { ProjectsTools } from './tools/projects.tools.js';
import { SessionsTools } from './tools/sessions.tools.js';
import { AgentsTools } from './tools/agents.tools.js';
import { EnvVarTemplatesTools } from './tools/env-var-templates.tools.js';
import { PlatformSettingsTools } from './tools/platform-settings.tools.js';
import { ConnectorsTools } from './tools/connectors.tools.js';
import { SecretRequestsTools } from './tools/secret-requests.tools.js';
import { AgentUploadsTools } from './tools/agent-uploads.tools.js';
import { UserMessagesTools } from './tools/user-messages.tools.js';
import { AgentReviewsTools } from './tools/agent-reviews.tools.js';
import { AdminTools } from './tools/admin.tools.js';
import {
  CreateConnectorDto,
  UpdateConnectorDto,
} from '../connectors/dto/connector.dto.js';
import { CreatePersonaDto } from '../personas/dto/create-persona.dto.js';
import { CreateAgentDto } from '../agents/dto/create-agent.dto.js';
import { CreateSessionDto } from '../sessions/dto/create-session.dto.js';
import { CreateProjectDto } from '../projects/dto/create-project.dto.js';
import { UpdateProjectDto } from '../projects/dto/update-project.dto.js';
import { UpdatePublicConfigDto } from '../projects/dto/update-public-config.dto.js';
import { InviteCollaboratorDto } from '../project-invitations/dto/project-invitation.dto.js';
import { CreateEnvVarTemplateDto } from '../env-var-templates/dto/create-env-var-template.dto.js';
import { UpdateEnvVarTemplateDto } from '../env-var-templates/dto/update-env-var-template.dto.js';
import { GeneratePlanTemplateDto } from '../plan-templates/dto/generate-plan-template.dto.js';
import { QueryMessagesDto } from '../user-messages/dto/user-message.dto.js';
import { SurveysTools } from './tools/surveys.tools.js';

const USER = {
  userId: 'u1',
  email: 'u@x.test',
  name: 'U',
  isSystemAdmin: false,
  projectIds: ['p1'],
  projectRoles: { p1: 'OWNER' as const },
};
const READ: McpAuthContext = {
  user: USER,
  tokenId: 't1',
  scopes: ['mcp:read'],
};
const READ_WRITE: McpAuthContext = {
  user: USER,
  tokenId: 't1',
  scopes: ['mcp:read', 'mcp:write'],
};
// The *_delete tools need mcp:delete on top (#1048).
const READ_WRITE_DELETE: McpAuthContext = {
  ...READ_WRITE,
  scopes: ['mcp:read', 'mcp:write', 'mcp:delete'],
};

function setup() {
  const settingsView = (agentReviewRequired: boolean) => ({
    ttsPlayback: null,
    updatedAt: null,
    updatedBy: null,
    pinnedDeployments: [{ agentId: 'other-project-agent' }],
    mcpEnabled: true,
    agentReviewRequired,
    hardwareFit: {},
  });
  const platformSettings = {
    getView: jest.fn(async () => settingsView(true)),
    setAgentReviewRequired: jest.fn(async (raw: boolean, _userId: string) =>
      settingsView(raw),
    ),
    setTtsPlayback: jest.fn(async (raw: string | null, _userId: string) => ({
      ...settingsView(true),
      ttsPlayback: raw,
    })),
  };
  const reviewed = (validationStatus: string) => ({
    id: 'up1',
    slug: 'my-agent',
    validationStatus,
  });
  const agentReview = {
    list: jest.fn(async (_state: string) => [reviewed('PENDING')]),
    get: jest.fn(async (_id: string) => ({
      ...reviewed('APPROVED'),
      buildLogs: [],
    })),
    approve: jest.fn(async (_id: string, _adminId: string, _notes?: string) =>
      reviewed('APPROVED'),
    ),
    reject: jest.fn(async (_id: string, _adminId: string, _reason: string) =>
      reviewed('REJECTED'),
    ),
  };
  const personas = {
    findAllForUser: jest.fn(async () => [
      {
        id: 'pe1',
        userId: 'u1',
        name: 'Grace',
        description: null,
        icon: '🌿',
        systemPrompt: 'secret sauce',
        voice: null,
        language: 'de',
        variables: { mood: 'calm' },
        isSystemDefault: false,
        createdAt: new Date('2026-10-01T00:00:00Z'),
        updatedAt: new Date('2026-10-01T00:00:00Z'),
      },
    ]),
    findOne: jest.fn(async (id: string) => {
      if (id === 'missing')
        throw new NotFoundException('Persona missing not found');
      if (id === 'boom')
        throw new Error('connection reset by peer at 10.0.0.3');
      return { id, name: 'Grace', createdAt: new Date('2026-10-01T00:00:00Z') };
    }),
    create: jest.fn(async (_userId: string, dto: unknown) => ({
      id: 'pe2',
      ...(dto as object),
    })),
    update: jest.fn(async (id: string, _userId: string, dto: unknown) => ({
      id,
      ...(dto as object),
    })),
    duplicate: jest.fn(async (id: string, _userId: string) => {
      if (id === 'missing')
        throw new NotFoundException('Persona missing not found');
      return { id: `${id}-copy`, name: 'Grace (Copy)' };
    }),
    remove: jest.fn(async (id: string, _userId: string) => {
      if (id === 'missing')
        throw new NotFoundException('Persona missing not found');
      return { message: 'Persona deleted successfully' };
    }),
  };
  // Writes return a bare row; the tools must answer with what findOne gives.
  const plans = {
    findAllByUser: jest.fn(async () => [
      {
        id: 'pl1',
        userId: 'u1',
        name: 'Walk',
        description: null,
        content: { states: [{ id: 'whole-plan-content' }] },
        defaultPersonaId: null,
        createdAt: new Date('2026-10-01T00:00:00Z'),
        updatedAt: new Date('2026-10-01T00:00:00Z'),
      },
    ]),
    findOne: jest.fn(async (id: string) => ({
      id,
      name: 'Walk',
      content: { states: [] },
      from: 'findOne',
    })),
    create: jest.fn(async () => ({ id: 'pl2', from: 'create' })),
    update: jest.fn(async (id: string) => ({ id, from: 'update' })),
    duplicate: jest.fn(async (id: string) => ({
      id: `${id}-copy`,
      from: 'duplicate',
    })),
    remove: jest.fn(async () => ({
      message: 'Plan template deleted successfully',
    })),
  };
  const planGenerator = {
    generate: jest.fn(async () => ({
      content: { states: [{ id: 'generated-state' }] },
      suggestedName: 'Walk check-in',
      suggestedDescription: 'A short daily walk check-in.',
    })),
  };
  const configurations = {
    findAllByUser: jest.fn(async () => [
      {
        id: 'c1',
        userId: 'u1',
        name: 'Default',
        description: null,
        agentTypeId: 'at1',
        configuration: { nodes: { prompt: 'whole-override' } },
        compatibility: 'CURRENT',
        updatedAt: new Date('2026-10-01T00:00:00Z'),
      },
    ]),
    findOne: jest.fn(async (id: string) => ({
      id,
      name: 'Default',
      configuration: {},
      agentType: {
        id: 'at1',
        slug: 'stella-v2-agent',
        name: 'STELLA V2',
        icon: null,
        pipelineSchema: { huge: 'pipeline-schema' },
      },
      from: 'findOne',
    })),
    create: jest.fn(async () => ({ id: 'c2', from: 'create' })),
    update: jest.fn(async (id: string) => ({ id, from: 'update' })),
    duplicate: jest.fn(async (id: string) => ({
      id: `${id}-copy`,
      from: 'duplicate',
    })),
    remove: jest.fn(async () => ({
      message: 'Agent configuration deleted successfully',
    })),
  };
  const projects = {
    findAll: jest.fn(async () => [
      {
        id: 'p1',
        name: 'Testing',
        ownerId: 'u1',
        isOwner: true,
        isPublic: true,
        publicToken: 'public-join-secret',
        publicEnabled: true,
        agentInactivityTimeoutMinutes: 5,
        activeSessions: 1,
        activeAgents: 0,
        totalSessions: 2,
        createdAt: new Date('2026-10-01T00:00:00Z'),
        updatedAt: new Date('2026-10-01T00:00:00Z'),
      },
    ]),
    findOne: jest.fn(async (id: string) => ({
      id,
      name: 'Testing',
      createdAt: new Date('2026-10-01T00:00:00Z'),
      updatedAt: new Date('2026-10-01T00:00:00Z'),
      agentInactivityTimeoutMinutes: 5,
      closeSessionWhenEmpty: false,
      showParticipantCodes: false,
      isPublic: true,
      publicToken: 'public-join-secret',
      publicAgentTypeId: 'at1',
      // Secrets the web UI can set but MCP must never read back (#200 review).
      publicAgentConfig: {
        name: 'Public agent',
        icon: '🌍',
        plan: { states: [{ id: 'whole-plan-content' }] },
        pipelineConfig: { nodes: { prompt: 'whole-pipeline-override' } },
        agentConfigurationId: 'a1e7b8e6-6c1a-4e4f-9d37-0e6f3c1b2a44',
        personaId: 'b2e7b8e6-6c1a-4e4f-9d37-0e6f3c1b2a55',
        envVarTemplateId: 'e1e7b8e6-6c1a-4e4f-9d37-0e6f3c1b2a66',
        envVars: { OPENAI_API_KEY: 'sk-super-secret' },
        connectorBindings: [
          {
            connectorId: 'c1e7b8e6-6c1a-4e4f-9d37-0e6f3c1b2a77',
            slot: 'elias',
          },
        ],
      },
      publicVisualizerType: 'sphere',
      publicVisualizerLocked: false,
      publicMaxSessionDurationSeconds: null,
      publicExpiresAt: null,
      publicEnabled: true,
      sessions: [],
    })),
    getStats: jest.fn(async () => ({
      totalSessions: 2,
      activeSessions: 1,
      totalAgents: 1,
      activeAgents: 0,
      totalMessages: 10,
      totalParticipants: 3,
    })),
    create: jest.fn(async (dto: any, ownerId: string) => ({
      id: 'p2',
      ...dto,
      memberships: [{ userId: ownerId, role: 'OWNER' }],
    })),
    update: jest.fn(async (id: string, dto: any) => ({
      id,
      name: dto.name ?? 'Testing',
    })),
    updatePublicConfig: jest.fn(
      async (id: string, dto: any, callerId: string) => ({
        id,
        isPublic: dto.isPublic,
        publicAgentConfig: dto.agentConfig ?? null,
        callerId,
      }),
    ),
    ownerIdOf: jest.fn(async (_id: string) => 'owner1'),
    getPublicLink: jest.fn(async (id: string, baseUrl: string) => ({
      publicLink: `${baseUrl}/p/public-join-secret`,
      isEnabled: true,
    })),
    remove: jest.fn(async () => ({ message: 'Project deleted successfully' })),
  };
  const projectInvitations = {
    cancelInvitation: jest.fn(async () => undefined),
    acceptInvitation: jest.fn(async (id: string) => ({
      id,
      projectId: 'p3',
      status: 'ACCEPTED',
    })),
    declineInvitation: jest.fn(async () => undefined),
    getCollaborators: jest.fn(async (projectId: string) => {
      if (projectId === 'p2')
        throw new ForbiddenException('You do not have access to this project');
      return {
        collaborators: [
          {
            userId: 'u1',
            email: 'u@x.test',
            name: 'U',
            role: 'OWNER' as const,
            joinedAt: new Date('2026-10-01T00:00:00Z'),
          },
        ],
        pendingInvitations: [],
      };
    }),
    inviteCollaborator: jest.fn(
      async (projectId: string, inviterId: string, dto: any) => {
        if (projectId === 'p3')
          throw new ForbiddenException(
            'Only the project owner can perform this action',
          );
        return {
          id: 'inv1',
          projectId,
          projectName: 'Testing',
          inviterId,
          inviterName: 'U',
          inviterEmail: 'u@x.test',
          inviteeId: 'u2',
          inviteeName: 'Collaborator',
          inviteeEmail: dto.email,
          status: 'PENDING',
          createdAt: new Date('2026-10-01T00:00:00Z'),
          respondedAt: null,
        };
      },
    ),
    removeCollaborator: jest.fn(async (projectId: string) => {
      if (projectId === 'p3')
        throw new ForbiddenException(
          'Only the project owner can perform this action',
        );
    }),
  };
  const config = {
    get: jest.fn((key: string) =>
      key === 'PUBLIC_FRONTEND_URL' ? 'https://stella.test' : undefined,
    ),
  };
  const metrics = {
    getProjectMetrics: jest.fn(async (projectId: string) => ({
      projectId,
      timestamp: new Date('2026-10-01T00:00:00Z'),
      sessions: { total: 3, active: 1, closed: 2 },
      agents: { total: 2, running: 1, starting: 0, failed: 0, stopped: 1 },
      participants: { total: 4, online: 1 },
      messages: { total: 50, todayCount: 5 },
      project: {
        name: 'Testing',
        agentType: 'stella-v2-agent',
        agentTypeName: 'STELLA V2',
        planTemplateName: 'Onboarding',
        isPublic: false,
        createdAt: new Date('2026-09-01T00:00:00Z'),
      },
    })),
  };
  const sessions = {
    getMonitoringLogs: jest.fn(async (sessionId?: string) => ({
      logs: [{ timestamp: new Date(0), level: 'log', message: 'joined', sessionId }],
      total: 1,
      sessionId: sessionId ?? null,
    })),
    getMonitoringStatus: jest.fn(async () => ({ activeSessions: 0, sessions: [] })),
    findAll: jest.fn(async () => ({ data: [], total: 0, skip: 0, take: 20 })),
    getMessages: jest.fn(async () => ({
      messages: [
        {
          id: 'm1',
          timestamp: new Date('2026-10-01T00:00:00Z'),
          role: 'user',
          messageType: 'user_text',
          content: 'hi',
          metadata: { x: 1 },
        },
      ],
      hasMore: false,
      nextCursor: null,
    })),
    create: jest.fn(async (projectId: string, dto: any) => ({
      id: 's3',
      projectId,
      name: dto.name ?? null,
      status: 'ACTIVE',
      createdAt: new Date('2026-10-01T00:00:00Z'),
      room: { livekitRoomName: 'room-s3' },
    })),
    close: jest.fn(async () => ({ message: 'Session closed' })),
    getTranscriptMessageTypes: jest.fn(async (sessionId: string) => ({
      sessionId,
      types: [{ messageType: 'transcript', count: 3 }],
    })),
    findOne: jest.fn(async (id: string) => ({
      id,
      projectId: 'p1',
      name: 'Morning',
      status: 'ACTIVE',
      createdAt: new Date('2026-10-01T00:00:00Z'),
      closedAt: null,
      agentSpawnMode: 'immediate',
      hasHumanParticipant: false,
      maxSessionDurationSeconds: null,
      lastAgentConfig: { manualEnvVarsEncrypted: 'ciphertext' },
      agents: [],
      participants: [],
      _count: { messages: 0 },
    })),
    getTimeline: jest.fn(async () => ({
      timeline: [
        {
          type: 'message',
          data: {
            id: 'm1',
            timestamp: new Date('2026-10-01T00:00:00Z'),
            role: 'user',
            messageType: 'user_text',
            content: 'hi',
          },
        },
        {
          type: 'event',
          data: {
            id: 'e1',
            timestamp: new Date('2026-10-01T00:00:01Z'),
            eventType: 'participant_joined',
            data: { participantId: 'p1' },
          },
        },
      ],
      total: 2,
    })),
    removeParticipant: jest.fn(async () => ({
      message: 'Participant removed successfully',
    })),
    listParticipants: jest.fn(async () => [
      {
        id: 'p1',
        name: 'Alice',
        identity: 'human',
        joinedAt: new Date('2026-10-01T00:00:00Z'),
        leftAt: null,
        lastSeenAt: new Date('2026-10-01T00:05:00Z'),
      },
    ]),
    delete: jest.fn(async () => ({ message: 'Session deleted successfully' })),
  };
  const agentRow = {
    id: 'a1',
    sessionId: 's1',
    name: 'Grace',
    status: 'STARTING',
    agentConfig: { persona: { system_prompt: 'secret sauce' } },
    podName: 'agent-a1',
    secretName: 'agent-a1-env',
    manualEnvVarsEncrypted: 'ciphertext',
  };
  const agents = {
    getMetricsTimeline: jest.fn(async () => ({
      points: [{ timestamp: '2026-12-03T00:00:00Z', timing_ms: 800, sessionId: 's1' }],
    })),
    getStageDataPoints: jest.fn(async () => ({ points: [] })),
    getPlanCompletionSessions: jest.fn(async () => ({ sessions: [] })),
    create: jest.fn(async () => agentRow),
    findOne: jest.fn(async () => ({ ...agentRow, podStatus: 'Running' })),
    getLogs: jest.fn(async () => 'line 1\nline 2'),
    restart: jest.fn(async () => agentRow),
    remove: jest.fn(async () => ({ message: 'Agent stopped successfully' })),
    delete: jest.fn(async () => ({ message: 'Agent deleted successfully' })),
    getAgentMetrics: jest.fn(async () => ({
      stages: [
        {
          stage: 'ttfab',
          count: 5,
          mean_ms: 100,
          p50_ms: 90,
          p95_ms: 150,
          min_ms: 50,
          max_ms: 200,
        },
      ],
      outlierSessions: [],
      summary: { totalSessions: 5 },
    })),
    getSessionAnalytics: jest.fn(async () => ({
      stages: [{ stage: 'ttfab', count: 1, mean_ms: 100 }],
      summary: { totalTurns: 1 },
    })),
  };
  const invitations = {
    create: jest.fn(async () => ({
      invitation: { id: 'i1', token: 'tok', status: 'PENDING' },
      joinUrl: 'https://stella.test/join/tok',
    })),
    joinUrl: (token: string) => `https://stella.test/join/${token}`,
    findBySession: jest.fn(async () => [
      { id: 'i1', token: 'tok', status: 'PENDING' },
    ]),
    revoke: jest.fn(async () => ({
      message: 'Invitation revoked successfully',
    })),
    delete: jest.fn(async () => ({
      message: 'Invitation deleted successfully',
    })),
    findOne: jest.fn(async (id: string) => ({
      id,
      token: 'tok',
      status: 'REVOKED',
    })),
  };
  const byId = (rows: Record<string, unknown>) => async (args: any) =>
    rows[args.where.id] ?? null;
  const prisma = {
    session: {
      findUnique: jest.fn(
        byId({ s1: { projectId: 'p1' }, s2: { projectId: 'p2' } }),
      ),
    },
    agentInstance: {
      findUnique: jest.fn(
        byId({
          a1: { session: { projectId: 'p1' } },
          a2: { session: { projectId: 'p2' } },
        }),
      ),
    },
    invitation: {
      findUnique: jest.fn(
        byId({
          i1: { session: { projectId: 'p1' } },
          i2: { session: { projectId: 'p2' } },
        }),
      ),
    },
    participant: {
      findUnique: jest.fn(
        byId({
          p1: { session: { projectId: 'p1' } },
          p2: { session: { projectId: 'p2' } },
        }),
      ),
    },
  };
  const audit = { record: jest.fn(async () => undefined) };
  const access = new ResourceAccessService(prisma as any);
  const agentImages = {
    getAgentTypesWithInfo: jest.fn(async () => [
      {
        id: 'at1',
        slug: 'stella-v2-agent',
        name: 'STELLA V2',
        description: 'Pipeline',
        icon: null,
        version: '1.1.0',
        isBuiltIn: true,
        capabilities: ['voice'],
        defaultConfig: {},
        configSchema: { type: 'object' },
        requirements: {
          env: {
            required: ['OPENAI_API_KEY'],
            optional: [
              { name: 'TTS_VOICE', type: 'string' },
              { name: 'STELLA_LANGUAGE' },
              { name: 'WEBHOOK_TOKEN', type: 'secret' },
              { name: 'CUSTOM_LLM_BASE_URL', type: 'string', format: 'url' },
            ],
          },
        },
      },
    ]),
  };
  const tts = {
    getCapabilities: jest.fn(async () => ({
      provider: 'qwen3',
      voices: [
        { id: 'alba', displayName: 'Alba', languages: ['de', 'en'], defaultLanguage: 'de' },
      ],
      languages: ['de', 'en'],
      defaultVoice: 'alba',
      supportsVoiceSelection: true,
    })),
  };
  const connectorRow = {
    id: 'c1',
    name: 'ELIAS',
    handle: 'elias',
    kind: 'mcp',
    url: 'https://elias.example/mcp',
    authType: 'bearer',
    hasCredential: true,
    status: 'untested',
    sharedWith: [],
  };
  const envVarTemplateRow = {
    id: 'e1',
    userId: 'u1',
    name: 'Keys',
    description: null,
    variableKeys: ['OPENAI_API_KEY', 'TTS_SPEED'],
    agentTypeId: 'at1',
    settings: { TTS_SPEED: '3' },
    // What does not fit, and why, but never a value — not even a setting's.
    invalid: { TTS_SPEED: 'must be between 0.5 and 2' },
    needsCheck: true,
    createdAt: new Date('2026-10-01T00:00:00Z'),
    updatedAt: new Date('2026-10-01T00:00:00Z'),
  };
  const envVarTemplates = {
    findAllByUser: jest.fn(async () => [envVarTemplateRow]),
    findOne: jest.fn(async (id: string, userId: string) => {
      if ((id !== 'e1' && id !== 'e1-copy') || userId !== 'u1') {
        throw new NotFoundException(`Env var template with ID ${id} not found`);
      }
      return { ...envVarTemplateRow, id };
    }),
    create: jest.fn(async (userId: string, dto: any) => ({
      ...envVarTemplateRow,
      id: 'e2',
      userId,
      name: dto.name,
      description: dto.description ?? null,
      variableKeys: Object.keys(dto.variables),
      agentTypeId: dto.agentTypeId,
      settings: {},
      invalid: {},
      needsCheck: false,
    })),
    update: jest.fn(async (id: string, userId: string, dto: any) => {
      if (id !== 'e1' || userId !== 'u1') {
        throw new NotFoundException(`Env var template with ID ${id} not found`);
      }
      return {
        ...envVarTemplateRow,
        name: dto.name ?? envVarTemplateRow.name,
        description: dto.description ?? envVarTemplateRow.description,
      };
    }),
    duplicate: jest.fn(async (id: string, userId: string) => {
      if (id !== 'e1' || userId !== 'u1') {
        throw new NotFoundException(`Env var template with ID ${id} not found`);
      }
      return { ...envVarTemplateRow, id: `${id}-copy`, name: 'Keys (Copy)' };
    }),
    remove: jest.fn(async (id: string, userId: string) => {
      if (id !== 'e1' || (userId !== 'u1' && userId !== 'admin-1')) {
        throw new NotFoundException(`Env var template with ID ${id} not found`);
      }
      return { message: 'Environment variable template deleted successfully' };
    }),
  };
  const connectors = {
    list: jest.fn(async () => [connectorRow]),
    listAvailable: jest.fn(async () => [{ ...connectorRow, owned: true }]),
    get: jest.fn(async () => connectorRow),
    create: jest.fn(async () => connectorRow),
    update: jest.fn(async () => connectorRow),
    test: jest.fn(async () => ({ ok: true, connector: connectorRow })),
    setShares: jest.fn(async () => connectorRow),
    remove: jest.fn(async () => ({ deleted: true as const })),
    callTool: jest.fn(async (id: string) => {
      if (id === 'c-other') throw new NotFoundException('Connector not found');
      return {
        ok: true,
        isError: false,
        content: [{ type: 'text', text: 'hello' }],
        durationMs: 12,
      };
    }),
    recentCalls: jest.fn(async () => [
      {
        id: 'call1',
        operation: 'tools/call',
        tool: 'echo',
        success: true,
        errorCode: null,
        durationMs: 12,
        createdAt: new Date('2026-12-03T00:00:00Z'),
        agentName: null,
      },
    ]),
  };
  // Settings the fake agent type declares with a non-secret type; every other
  // key is a secret, as secretKeys in env-var-settings.ts decides.
  const INLINE_KEYS = new Set(['TTS_SPEED', 'LANGUAGE']);
  const issued = (kind: string, keys: string[], target: Record<string, string>) => ({
    secretRequestId: 'sr1',
    token: 'tok-one-time',
    kind,
    ...target,
    keys,
    state: 'pending',
    expiresAt: new Date('2026-12-06T12:10:00Z'),
    keysSet: [],
  });
  const secretRequests = {
    secretKeysFor: jest.fn(async (_agentTypeId: string, keys: string[]) =>
      keys.filter((k) => !INLINE_KEYS.has(k)),
    ),
    missingTemplateSecrets: jest.fn(async () => ['OPENAI_API_KEY']),
    pendingForTemplate: jest.fn(async () => null),
    issueForTemplate: jest.fn(
      async (_userId: string, envVarTemplateId: string, keys?: string[]) =>
        issued('template', keys ?? ['OPENAI_API_KEY'], { envVarTemplateId }),
    ),
    issueForConnector: jest.fn(async (_userId: string, connectorId: string) =>
      issued('connector', ['token'], { connectorId }),
    ),
    issueForDeploy: jest.fn(async (_userId: string, agentTypeId: string, keys: string[]) =>
      issued('deploy', keys, { agentTypeId }),
    ),
    claimDeployOverride: jest.fn(async (id: string): Promise<Record<string, string>> => {
      if (id !== 'sr-deploy') throw new BadRequestException(`Deploy override ${id} has not been filled in (pending)`);
      return { DEEPGRAM_API_KEY: 'dg-override' };
    }),
    releaseDeployOverride: jest.fn(async () => undefined),
    finishDeployOverride: jest.fn(async () => undefined),
    get: jest.fn(async (id: string, userId: string) => {
      if ((id === 'sr-deploy' || id === 'sr-pending') && userId === 'u1') {
        const { token: _token, ...summary } = issued('deploy', ['DEEPGRAM_API_KEY', 'TTS_VOICE'], {
          agentTypeId: 'at1',
        });
        return { ...summary, secretRequestId: id, state: id === 'sr-deploy' ? 'filled' : 'pending' };
      }
      if (id !== 'sr1' || userId !== 'u1') {
        throw new NotFoundException(`Secret request ${id} not found`);
      }
      const { token: _token, ...summary } = issued('template', ['OPENAI_API_KEY'], {
        envVarTemplateId: 'e1',
      });
      return { ...summary, state: 'filled', keysSet: ['OPENAI_API_KEY'] };
    }),
  };
  const urls = {
    frontendUrl: (path: string) => `https://app.stella.example/${path}`,
    apiUrl: (path: string) => `https://backend.stella.example/${path}`,
  };
  const agentUploadService = {
    createFromPackage: jest.fn(async (buffer: Buffer, userId: string) => ({
      id: 'at-new',
      slug: 'new-agent',
      name: 'New Agent',
      version: '1.0.0',
      validationStatus: 'PENDING',
      replacedVersion: null,
      warnings: [],
    })),
    getMyAgents: jest.fn(async () => [
      {
        id: 'at-mine',
        slug: 'my-agent',
        name: 'My Agent',
        sharedProjectIds: ['p1'],
        built: false,
      },
    ]),
    triggerBuild: jest.fn(
      async (id: string, userId: string, isSystemAdmin?: boolean) => {
        if (id === 'at-other' && !isSystemAdmin)
          throw new ForbiddenException('You do not own this agent');
        return { buildLogId: 'build-new', message: 'Build started' };
      },
    ),
    getBuildStatus: jest.fn(async () => ({
      id: 'build-1',
      status: 'success' as const,
      buildOutput: 'built ok',
    })),
    getBuildHistory: jest.fn(async (id: string) => {
      if (id === 'at-other')
        throw new ForbiddenException("You cannot see this agent's builds");
      return [{ id: 'build-1', status: 'success' }];
    }),
    getShares: jest.fn(async (id: string) => {
      if (id === 'at-other' || id === 'at-builtin') {
        throw new ForbiddenException('Only its owner can share this agent');
      }
      return {
        projectIds: ['p1'],
        projects: [{ id: 'p1', name: 'Playground' }],
      };
    }),
    updateShares: jest.fn(
      async (id: string, userId: string, projectIds: string[]) => ({
        projectIds,
      }),
    ),
    deleteAgent: jest.fn(
      async (id: string, _userId: string, _isSystemAdmin?: boolean) => ({
        success: true,
        stoppedAgents: 0,
      }),
    ),
  };
  const userMessages = {
    getMessages: jest.fn(async (userId: string, query: any) => ({
      messages: [
        {
          id: 'msg1',
          type: 'PROJECT_INVITATION',
          title: 'You were invited',
          body: null,
          read: false,
          createdAt: new Date('2026-10-01T00:00:00Z'),
          relatedEntityId: 'inv1',
          relatedEntityType: 'invitation',
        },
      ],
      total: 1,
      page: query.page ?? 1,
      limit: query.limit ?? 20,
      totalPages: 1,
    })),
    getUnreadCount: jest.fn(async () => ({ count: 1 })),
    deleteMessage: jest.fn(async (_userId: string, messageId: string) => {
      if (messageId === 'msg-other') {
        throw new ForbiddenException('You do not have access to this message');
      }
    }),
    markAsRead: jest.fn(async (userId: string, messageId: string) => {
      if (messageId === 'msg-other') {
        throw new ForbiddenException('You do not have access to this message');
      }
      if (messageId === 'missing') {
        throw new NotFoundException(`Message with ID ${messageId} not found`);
      }
      return {
        id: messageId,
        type: 'PROJECT_INVITATION',
        title: 'You were invited',
        body: null,
        read: true,
        createdAt: new Date('2026-10-01T00:00:00Z'),
        relatedEntityId: 'inv1',
        relatedEntityType: 'invitation',
      };
    }),
  };
  const admin = {
    getAllSessions: jest.fn(async () => [{ id: 's9', status: 'ACTIVE' }]),
    getSessionActivity: jest.fn(async () => [{ date: '2026-12-03', count: 2 }]),
    getServerMetrics: jest.fn(async () => ({ cpu: { usage: 10 } })),
    getUsageHistory: jest.fn(async () => []),
    getDashboardMetrics: jest.fn(async () => ({
      timestamp: '2026-10-01T00:00:00Z',
      activeParticipants: 2,
      totalParticipants: 10,
      activeSessions: 1,
      totalSessions: 5,
      runningAgents: 1,
      startingAgents: 0,
      failedAgents: 0,
      pausedAgents: 0,
      stoppedAgents: 1,
      totalAgents: 2,
      totalMessages: 50,
      messagesToday: 5,
      sessionsWithTimeout: 3,
    })),
    listUsers: jest.fn(async (page = 1, limit = 50) => ({
      users: [
        {
          id: 'u1',
          email: 'u@x.test',
          name: 'U',
          verified: true,
          isSystemAdmin: false,
          createdAt: new Date('2026-10-01T00:00:00Z'),
          projectCount: 1,
        },
      ],
      total: 1,
      page,
      totalPages: 1,
    })),
    verifyUser: jest.fn(async (userId: string) => {
      if (userId === 'missing') throw new NotFoundException('User not found');
      return {
        id: userId,
        email: 'u@x.test',
        name: 'U',
        verified: true,
        isSystemAdmin: false,
        createdAt: new Date('2026-10-01T00:00:00Z'),
        projectCount: 1,
      };
    }),
    toggleAdminStatus: jest.fn(async (userId: string, isAdmin: boolean) => {
      if (userId === 'missing') throw new NotFoundException('User not found');
      return {
        id: userId,
        email: 'u@x.test',
        name: 'U',
        verified: true,
        isSystemAdmin: isAdmin,
        createdAt: new Date('2026-10-01T00:00:00Z'),
        projectCount: 1,
      };
    }),
  };
  const capacityRow = {
    id: 'cap1',
    measuredAt: '2026-11-01T00:00:00Z',
    gpuName: 'H100',
    gpuMemoryMb: 81920,
    environment: 'production',
    sttProvider: 'deepgram',
    ttsProvider: 'cartesia',
    gitRevision: 'abc123',
    maxSessions: 40,
    limitedBy: [],
    reachedTopLevel: true,
    durationSeconds: 600,
    criteria: { maxLatencyMs: 800 },
    levels: [{ sessions: 40, passed: true }],
  };
  const capacity = {
    latest: jest.fn(async () => [capacityRow]),
    record: jest.fn(async (dto: any) => ({
      ...capacityRow,
      ...dto,
      id: 'cap2',
    })),
  };
  const surveyTemplate = { id: 'st1', name: 'Survey', description: null, version: 2, myRole: 'owner', owner: { id: 'u1' }, updatedAt: 'now', content: {}, shares: [] };
  const surveyTemplates = {
    list: jest.fn(async (_u: string) => [surveyTemplate]),
    get: jest.fn(async (_id: string, _u: string) => surveyTemplate),
    create: jest.fn(async (_u: string, dto: any) => ({ ...surveyTemplate, ...dto })),
    importLss: jest.fn(async (_u: string, _lss: string) => ({ template: { ...surveyTemplate, id: 'st9' }, report: { imported: 3, skipped: [], notes: [] } })),
    update: jest.fn(async (_id: string, _u: string, dto: any) => ({ ...surveyTemplate, ...dto })),
    duplicate: jest.fn(async () => ({ ...surveyTemplate, id: 'st2' })),
    remove: jest.fn(async () => ({ message: 'Survey template deleted' })),
    share: jest.fn(async () => surveyTemplate),
    unshare: jest.fn(async () => ({ message: 'Access removed' })),
  };
  const projectSurveys = {
    get: jest.fn(async (_p: string) => ({ id: 'ps1', version: 1 })),
    useTemplate: jest.fn(async () => ({ id: 'ps1' })),
    update: jest.fn(async () => ({ id: 'ps1' })),
    pullTemplate: jest.fn(async () => ({ id: 'ps1', notCarriedOver: [] })),
    saveAsTemplate: jest.fn(async () => ({ ...surveyTemplate, id: 'st3' })),
    remove: jest.fn(async () => ({ message: 'Survey removed from this project' })),
  };
  const surveyResults = {
    surveys: jest.fn(async (_p: string) => [{ id: 'ps1', scope: 'PROJECT', label: 'Public link', runs: 2 }]),
    results: jest.fn(async (_p: string, _f: any) => ({ surveyId: 'ps1', overview: { opened: 2 }, participants: [] })),
    participant: jest.fn(async (_p: string, id: string) => ({ id, journey: [] })),
  };
  const surveyData = {
    deleteParticipant: jest.fn(async (_p: string, _id: string) => ({ deleted: true, sessionDeleted: true })),
  };
  const surveyImages = {
    upload: jest.fn(async (_u: string, buf: Buffer) => ({ id: 'img1', sizeBytes: buf.length, path: '/survey-images/img1' })),
  };
  const surveyExports = {
    build: jest.fn(async () => ({ csv: 'a,b\r\n1,2\r\n', rowCount: 1 })),
    codebook: jest.fn(async () => ({ codebookCsv: 'column,values\r\na,\r\n' })),
  };
  const providers = [
    new CatalogTools(agentImages as any, tts as any),
    new PersonasTools(personas as any),
    new PlanTemplatesTools(plans as any, planGenerator as any),
    new AgentConfigurationsTools(configurations as any),
    new ProjectsTools(
      projects as any,
      projectInvitations as any,
      access,
      config as any,
      metrics as any,
      plans as any,
      configurations as any,
      agentImages as any,
    ),
    new SessionsTools(
      sessions as any,
      { getFullState: jest.fn(async () => null) } as any,
      invitations as any,
      access,
    ),
    new AgentsTools(agents as any, agentImages as any, access, secretRequests as any),
    new EnvVarTemplatesTools(
      envVarTemplates as any,
      secretRequests as any,
      urls as any,
    ),
    new PlatformSettingsTools(platformSettings as any),
    new AgentReviewsTools(agentReview as any),
    new ConnectorsTools(connectors as any, secretRequests as any, urls as any),
    new SecretRequestsTools(secretRequests as any, urls as any),
    new AgentUploadsTools(agentUploadService as any),
    new UserMessagesTools(userMessages as any),
    new SurveysTools(
      surveyTemplates as any,
      projectSurveys as any,
      surveyImages as any,
      surveyExports as any,
      access,
      surveyResults as any,
      surveyData as any,
    ),
    new AdminTools(admin as any, capacity as any),
  ];
  const factory = new McpServerFactory(providers, audit as any);
  const tool = (name: string) =>
    (factory as any).tools.find((t: any) => t.name === name);
  return {
    tts,
    agentImages,
    factory,
    platformSettings,
    agentReview,
    personas,
    plans,
    planGenerator,
    configurations,
    projects,
    projectInvitations,
    sessions,
    agents,
    metrics,
    invitations,
    envVarTemplates,
    connectors,
    secretRequests,
    agentUploadService,
    userMessages,
    admin,
    capacity,
    surveyTemplates,
    projectSurveys,
    surveyImages,
    surveyExports,
    surveyResults,
    surveyData,
    audit,
    tool,
  };
}

async function connect(factory: McpServerFactory, auth: McpAuthContext) {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await factory.create(auth).connect(serverTransport);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(clientTransport);
  return client;
}

const parse = (result: any) => JSON.parse(result.content[0].text);

describe('MCP server over the SDK client', () => {
  it('lists read tools to a read-only token, write tools to read/write, and deletes only with mcp:delete', async () => {
    const { factory } = setup();
    const readNames = (
      await (await connect(factory, READ)).listTools()
    ).tools.map((t) => t.name);
    const allNames = (
      await (await connect(factory, READ_WRITE)).listTools()
    ).tools.map((t) => t.name);
    expect(readNames).toContain('personas_list');
    expect(readNames).not.toContain('personas_create');
    expect(allNames).toEqual(
      expect.arrayContaining([
        'personas_create',
        'plan_templates_update',
        'agent_configurations_create',
      ]),
    );
    // Deletes need mcp:delete (#1048): only that token sees them.
    const deleteNames = (
      await (await connect(factory, READ_WRITE_DELETE)).listTools()
    ).tools.map((t) => t.name);
    expect(allNames.some((n) => n.endsWith('_delete'))).toBe(false);
    expect(readNames.some((n) => n.endsWith('_delete'))).toBe(false);
    expect(deleteNames.filter((n) => n.endsWith('_delete')).sort()).toEqual([
      'agent_configurations_delete',
      'agent_uploads_delete',
      'connectors_delete',
      'env_var_templates_delete',
      'personas_delete',
      'plan_templates_delete',
      'project_survey_delete',
      'projects_delete',
      'session_invitations_delete',
      'sessions_delete',
      'survey_participant_delete',
      'survey_template_shares_delete',
      'survey_templates_delete',
      'user_messages_delete',
    ]);
  });

  it('gives every *_delete tool, and only those, the mcp:delete scope (#1048)', () => {
    const { factory } = setup();
    for (const t of (factory as any).tools) {
      expect([t.name, t.scope === 'mcp:delete']).toEqual([
        t.name,
        t.name.endsWith('_delete'),
      ]);
    }
  });

  it('audits a call to a tool the token cannot see, which the SDK answers "not found" (#1048)', async () => {
    const { factory, personas, audit } = setup();
    const client = await connect(factory, READ_WRITE);
    const body = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'personas_delete', arguments: { personaId: 'pe1' } },
    };
    await factory.recordHiddenCalls(body, READ_WRITE);
    const result: any = await client.callTool(body.params);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('not found');
    expect(personas.remove).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u1',
        tokenId: 't1',
        tool: 'personas_delete',
        args: { personaId: 'pe1' },
        success: false,
        errorCode: 'insufficient_scope',
      }),
    );
  });

  it('audits at most MAX_AUDITED_HIDDEN_CALLS hidden calls from one request', async () => {
    const { factory, audit } = setup();
    const call = { method: 'tools/call', params: { name: 'personas_delete', arguments: {} } };
    await factory.recordHiddenCalls(
      Array.from({ length: MAX_AUDITED_HIDDEN_CALLS + 5 }, () => call),
      READ_WRITE,
    );
    expect(audit.record).toHaveBeenCalledTimes(MAX_AUDITED_HIDDEN_CALLS);
  });

  it('audits hidden calls in a batch too: admin-only and scope refusals, not visible or unknown tools', async () => {
    const { factory, audit } = setup();
    await factory.recordHiddenCalls(
      [
        { method: 'tools/call', params: { name: 'agents_delete', arguments: { agentId: 'a1' } } },
        { method: 'tools/call', params: { name: 'personas_get', arguments: {} } },
        { method: 'tools/call', params: { name: 'no_such_tool' } },
        { method: 'tools/list' },
      ],
      READ_WRITE_DELETE,
    );
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: 'agents_delete',
        errorCode: 'not_system_admin',
      }),
    );
  });

  it('marks read tools read-only for the client', async () => {
    const { factory } = setup();
    const tools = (await (await connect(factory, READ_WRITE)).listTools())
      .tools;
    expect(
      tools.find((t) => t.name === 'personas_get')?.annotations?.readOnlyHint,
    ).toBe(true);
    expect(
      tools.find((t) => t.name === 'personas_update')?.annotations
        ?.readOnlyHint,
    ).toBe(false);
  });

  it('calls the domain service as the token owner and returns JSON', async () => {
    const { factory, personas } = setup();
    const client = await connect(factory, READ);
    const result: any = await client.callTool({
      name: 'personas_get',
      arguments: { personaId: 'pe1' },
    });
    expect(personas.findOne).toHaveBeenCalledWith('pe1', 'u1');
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      id: 'pe1',
      name: 'Grace',
      createdAt: '2026-10-01T00:00:00.000Z',
    });
    expect(parse(result)).toEqual(result.structuredContent);
  });

  it('turns a Nest HttpException into a tool error with its status', async () => {
    const { factory } = setup();
    const result: any = await (
      await connect(factory, READ)
    ).callTool({ name: 'personas_get', arguments: { personaId: 'missing' } });
    expect(result.isError).toBe(true);
    expect(parse(result)).toEqual({
      error: { status: 404, message: 'Persona missing not found' },
    });
  });

  it('hides internal error details from the client', async () => {
    const { factory } = setup();
    const result: any = await (
      await connect(factory, READ)
    ).callTool({ name: 'personas_get', arguments: { personaId: 'boom' } });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).not.toContain('10.0.0.3');
    expect(parse(result).error.status).toBe(500);
  });

  it('refuses an unknown top-level key instead of dropping it', async () => {
    const { factory, personas } = setup();
    const result: any = await (
      await connect(factory, READ)
    ).callTool({
      name: 'personas_get',
      arguments: { personaId: 'pe1', bogus: 'x' },
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Unrecognized key');
    expect(result.content[0].text).toContain('bogus');
    expect(personas.findOne).not.toHaveBeenCalled();
  });

  it('refuses an unknown key nested inside an array item too', async () => {
    const { factory, projects } = setup();
    const result: any = await (
      await connect(factory, READ_WRITE)
    ).callTool({
      name: 'projects_public_update',
      arguments: {
        projectId: 'p1',
        isPublic: true,
        connectorBindings: [{ connectorId: 'c1', bogus: 'x' }],
      },
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Unrecognized key');
    expect(projects.updatePublicConfig).not.toHaveBeenCalled();
  });
});

describe('MCP tool runner', () => {
  it('validates writes with the REST DTO, so MCP and REST reject the same input', async () => {
    const { factory, personas, tool } = setup();
    const noPrompt: any = await factory.run(
      tool('personas_create'),
      { name: 'X' },
      READ_WRITE,
    );
    expect(noPrompt.isError).toBe(true);
    expect(parse(noPrompt).error).toEqual({
      status: 400,
      message: expect.stringContaining('systemPrompt'),
    });

    const extra: any = await factory.run(
      tool('personas_create'),
      { name: 'X', systemPrompt: 'Y', owner: 'someone' },
      READ_WRITE,
    );
    expect(parse(extra).error.message).toContain(
      'property owner should not exist',
    );
    expect(personas.create).not.toHaveBeenCalled();

    const ok: any = await factory.run(
      tool('personas_create'),
      { name: 'X', systemPrompt: 'Y' },
      READ_WRITE,
    );
    expect(ok.isError).toBeFalsy();
    expect(personas.create.mock.calls[0][1]).toBeInstanceOf(CreatePersonaDto);
  });

  it('refuses a write tool called by name with a read-only token', async () => {
    const { factory, personas, audit, tool } = setup();
    const result: any = await factory.run(
      tool('personas_create'),
      { name: 'X', systemPrompt: 'Y' },
      READ,
    );
    expect(parse(result).error.status).toBe(403);
    expect(personas.create).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        errorCode: 'insufficient_scope',
      }),
    );
  });

  it('records an audit entry for every call', async () => {
    const { factory, audit, tool } = setup();
    await factory.run(tool('personas_get'), { personaId: 'pe1' }, READ);
    await factory.run(tool('personas_get'), { personaId: 'missing' }, READ);
    expect(audit.record).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        userId: 'u1',
        tokenId: 't1',
        tool: 'personas_get',
        success: true,
      }),
    );
    expect(audit.record).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ success: false, errorCode: '404' }),
    );
  });

  it('only shows sessions and projects the user is a member of', async () => {
    const { factory, sessions, tool } = setup();
    const otherProject: any = await factory.run(
      tool('sessions_list'),
      { projectId: 'p2' },
      READ,
    );
    expect(parse(otherProject).error.status).toBe(404);
    expect(sessions.findAll).not.toHaveBeenCalled();

    const otherSession: any = await factory.run(
      tool('session_transcript_get'),
      { sessionId: 's2' },
      READ,
    );
    expect(parse(otherSession).error.status).toBe(404);
    const unknown: any = await factory.run(
      tool('session_state_get'),
      { sessionId: 'nope' },
      READ,
    );
    expect(parse(unknown).error.status).toBe(404);
    expect(sessions.getMessages).not.toHaveBeenCalled();
  });

  it('returns a compact transcript, with metadata only when asked for it', async () => {
    const { factory, tool } = setup();
    const plain: any = await factory.run(
      tool('session_transcript_get'),
      { sessionId: 's1' },
      READ,
    );
    expect(plain.structuredContent.items[0]).toEqual({
      id: 'm1',
      timestamp: '2026-10-01T00:00:00.000Z',
      role: 'user',
      messageType: 'user_text',
      content: 'hi',
    });
    // includeDebug alone widens the message types fetched; it no longer implies metadata.
    const debug: any = await factory.run(
      tool('session_transcript_get'),
      { sessionId: 's1', includeDebug: true },
      READ,
    );
    expect(debug.structuredContent.items[0].metadata).toBeUndefined();

    const withMetadata: any = await factory.run(
      tool('session_transcript_get'),
      { sessionId: 's1', includeMetadata: true },
      READ,
    );
    expect(withMetadata.structuredContent.items[0].metadata).toEqual({ x: 1 });
  });

  it('passes mode/types/includeDeliverables through to getMessages, defaulting includeDeliverables to true', async () => {
    const { factory, sessions, tool } = setup();
    await factory.run(
      tool('session_transcript_get'),
      { sessionId: 's1', mode: 'full' },
      READ,
    );
    expect(sessions.getMessages).toHaveBeenLastCalledWith('s1', {
      cursor: undefined,
      limit: 50,
      includeDebug: undefined,
      includeDeliverables: true,
      mode: 'full',
      types: undefined,
    });

    await factory.run(
      tool('session_transcript_get'),
      { sessionId: 's1', types: ['debug'], includeDeliverables: false },
      READ,
    );
    expect(sessions.getMessages).toHaveBeenLastCalledWith('s1', {
      cursor: undefined,
      limit: 50,
      includeDebug: undefined,
      includeDeliverables: false,
      mode: undefined,
      types: ['debug'],
    });
  });

  it('lists a session transcript message types', async () => {
    const { factory, tool } = setup();
    const result: any = await factory.run(
      tool('session_transcript_types_get'),
      { sessionId: 's1' },
      READ,
    );
    expect(result.structuredContent.items).toEqual([
      { messageType: 'transcript', count: 3 },
    ]);
  });
});

describe('MCP session and agent tools', () => {
  it('shows following tools to a read-only token, and running tools only with write', () => {
    const { factory } = setup();
    const read = factory.toolNamesFor(READ);
    expect(read).toEqual(
      expect.arrayContaining([
        'sessions_get',
        'session_invitations_list',
        'session_timeline_get',
        'session_participants_list',
        'agents_get',
        'agent_logs_get',
        'agent_metrics_get',
        'session_analytics_get',
        'env_var_templates_list',
      ]),
    );
    for (const write of [
      'sessions_create',
      'sessions_close',
      'session_invitations_create',
      'agents_deploy',
      'agents_restart',
      'agents_stop',
    ]) {
      expect(read).not.toContain(write);
      expect(factory.toolNamesFor(READ_WRITE)).toContain(write);
    }
  });

  it('creates sessions only in projects the user is a member of', async () => {
    const { factory, sessions, tool } = setup();
    const other: any = await factory.run(
      tool('sessions_create'),
      { projectId: 'p2', name: 'X' },
      READ_WRITE,
    );
    expect(parse(other).error.status).toBe(404);
    expect(sessions.create).not.toHaveBeenCalled();

    const ok: any = await factory.run(
      tool('sessions_create'),
      { projectId: 'p1', name: 'Morning' },
      READ_WRITE,
    );
    expect(sessions.create.mock.calls[0][0]).toBe('p1');
    expect(sessions.create.mock.calls[0][1]).toBeInstanceOf(CreateSessionDto);
    // The session as sessions_get shows it, without its deploy snapshot.
    expect(ok.structuredContent).toMatchObject({
      id: 's3',
      projectId: 'p1',
      name: 'Morning',
      status: 'ACTIVE',
      agents: [],
      messageCount: 0,
    });
    expect(ok.content[0].text).not.toContain('ciphertext');
  });

  it('acts on sessions, agents and invitations only inside the user projects', async () => {
    const { factory, sessions, agents, invitations, tool } = setup();
    const calls: Array<[string, Record<string, unknown>]> = [
      ['sessions_close', { sessionId: 's2' }],
      ['session_invitations_create', { sessionId: 's2' }],
      ['session_invitations_revoke', { invitationId: 'i2' }],
      ['agents_deploy', { sessionId: 's2', name: 'A' }],
      ['agents_get', { agentId: 'a2' }],
      ['agent_logs_get', { agentId: 'a2' }],
      ['agents_restart', { agentId: 'a2' }],
      ['agents_stop', { agentId: 'missing' }],
    ];
    for (const [name, args] of calls) {
      const result: any = await factory.run(tool(name), args, READ_WRITE);
      expect(parse(result).error.status).toBe(404);
    }
    expect(sessions.close).not.toHaveBeenCalled();
    expect(invitations.create).not.toHaveBeenCalled();
    expect(invitations.revoke).not.toHaveBeenCalled();
    for (const fn of Object.values(agents)) expect(fn).not.toHaveBeenCalled();
  });

  it('gets a session timeline, newest first, with messages and events told apart', async () => {
    const { factory, sessions, tool } = setup();
    const other: any = await factory.run(
      tool('session_timeline_get'),
      { sessionId: 's2' },
      READ,
    );
    expect(parse(other).error.status).toBe(404);
    expect(sessions.getTimeline).not.toHaveBeenCalled();

    const ok: any = await factory.run(
      tool('session_timeline_get'),
      { sessionId: 's1', skip: 0, take: 50 },
      READ,
    );
    expect(sessions.getTimeline.mock.calls[0]).toEqual(['s1', 0, 50]);
    expect(ok.structuredContent.total).toBe(2);
    expect(ok.structuredContent.items[0]).toEqual({
      type: 'message',
      id: 'm1',
      timestamp: '2026-10-01T00:00:00.000Z',
      role: 'user',
      messageType: 'user_text',
      content: 'hi',
    });
    expect(ok.structuredContent.items[1]).toEqual({
      type: 'event',
      id: 'e1',
      timestamp: '2026-10-01T00:00:01.000Z',
      eventType: 'participant_joined',
      data: { participantId: 'p1' },
    });
  });

  it('lists every participant of a session, including ones who left', async () => {
    const { factory, sessions, tool } = setup();
    const other: any = await factory.run(
      tool('session_participants_list'),
      { sessionId: 's2' },
      READ,
    );
    expect(parse(other).error.status).toBe(404);
    expect(sessions.listParticipants).not.toHaveBeenCalled();

    const ok: any = await factory.run(
      tool('session_participants_list'),
      { sessionId: 's1' },
      READ,
    );
    expect(sessions.listParticipants).toHaveBeenCalledWith('s1');
    expect(ok.structuredContent.items[0]).toEqual({
      id: 'p1',
      name: 'Alice',
      identity: 'human',
      joinedAt: '2026-10-01T00:00:00.000Z',
      leftAt: null,
      lastSeenAt: '2026-10-01T00:05:00.000Z',
    });
  });

  it('gets agent type metrics by resolving the agent type id to its slug', async () => {
    const { factory, agents, tool } = setup();
    const other: any = await factory.run(
      tool('agent_metrics_get'),
      { projectId: 'p2', agentTypeId: 'at1' },
      READ,
    );
    expect(parse(other).error.status).toBe(404);
    expect(agents.getAgentMetrics).not.toHaveBeenCalled();

    const unknownType: any = await factory.run(
      tool('agent_metrics_get'),
      { projectId: 'p1', agentTypeId: 'nope' },
      READ,
    );
    expect(parse(unknownType).error.status).toBe(404);

    const ok: any = await factory.run(
      tool('agent_metrics_get'),
      { projectId: 'p1', agentTypeId: 'at1' },
      READ,
    );
    expect(agents.getAgentMetrics.mock.calls[0][0]).toBe('p1');
    expect(agents.getAgentMetrics.mock.calls[0][1]).toBe('stella-v2-agent');
    expect(ok.structuredContent.stages[0].stage).toBe('ttfab');
  });

  it("gets a session's latency analytics only inside the user projects", async () => {
    const { factory, agents, tool } = setup();
    const other: any = await factory.run(
      tool('session_analytics_get'),
      { sessionId: 's2' },
      READ,
    );
    expect(parse(other).error.status).toBe(404);
    expect(agents.getSessionAnalytics).not.toHaveBeenCalled();

    const ok: any = await factory.run(
      tool('session_analytics_get'),
      { sessionId: 's1' },
      READ,
    );
    expect(agents.getSessionAnalytics).toHaveBeenCalledWith('s1');
    expect(ok.structuredContent.summary).toEqual({ totalTurns: 1 });
  });

  it('deploys an agent as the token owner, without raw config or env var values', async () => {
    const { factory, agents, tool } = setup();
    const result: any = await factory.run(
      tool('agents_deploy'),
      {
        sessionId: 's1',
        name: 'Grace',
        planId: '7b0e7b8e-6c1a-4e4f-9d37-0e6f3c1b2a11',
        config: { plan: { id: 'smuggled' } },
      },
      READ_WRITE,
    );
    expect(result.isError).toBeFalsy();
    const [sessionId, dto, userId] = agents.create.mock.calls[0] as any[];
    expect(sessionId).toBe('s1');
    expect(userId).toBe('u1');
    expect(dto).toBeInstanceOf(CreateAgentDto);
    expect(dto.planId).toBe('7b0e7b8e-6c1a-4e4f-9d37-0e6f3c1b2a11');
    expect(dto.config).toBeUndefined();
    expect(dto.envVars).toBeUndefined();
  });

  it('rejects an agent the REST DTO would reject', async () => {
    const { factory, agents, tool } = setup();
    const result: any = await factory.run(
      tool('agents_deploy'),
      { sessionId: 's1', name: 'Grace', planId: 'not-a-uuid' },
      READ_WRITE,
    );
    expect(parse(result).error).toEqual({
      status: 400,
      message: expect.stringContaining('planId'),
    });
    expect(agents.create).not.toHaveBeenCalled();
  });

  it('returns agents without their deployment snapshot or secrets', async () => {
    const { factory, tool } = setup();
    const result: any = await factory.run(
      tool('agents_get'),
      { agentId: 'a1' },
      READ,
    );
    expect(result.structuredContent).toMatchObject({
      id: 'a1',
      status: 'STARTING',
      podStatus: 'Running',
    });
    expect(result.content[0].text).not.toContain('secret sauce');
    expect(result.content[0].text).not.toContain('ciphertext');
    expect(result.content[0].text).not.toContain('agent-a1-env');
  });

  it('lists sessions with counts, not their deploy snapshot', async () => {
    const { factory, sessions, tool } = setup();
    sessions.findAll.mockResolvedValueOnce({
      data: [
        {
          id: 's1',
          name: 'Morning',
          status: 'ACTIVE',
          lastAgentConfig: {
            agentConfig: { persona: { system_prompt: 'secret sauce' } },
            manualEnvVarsEncrypted: 'ciphertext',
          },
          room: { livekitRoomName: 'session-1' },
          _count: { agents: 1, participants: 2, messages: 7 },
        },
      ],
      total: 1,
      skip: 0,
      take: 20,
    } as any);
    const result: any = await factory.run(
      tool('sessions_list'),
      { projectId: 'p1' },
      READ,
    );
    expect(result.structuredContent).toMatchObject({
      items: [
        {
          id: 's1',
          name: 'Morning',
          agentCount: 1,
          participantCount: 2,
          messageCount: 7,
        },
      ],
      total: 1,
    });
    expect(result.content[0].text).not.toContain('ciphertext');
    expect(result.content[0].text).not.toContain('secret sauce');
  });

  it('hands back the join link of an invitation, and never env var values', async () => {
    const { factory, tool } = setup();
    const created: any = await factory.run(
      tool('session_invitations_create'),
      { sessionId: 's1', participantName: 'Anna' },
      READ_WRITE,
    );
    expect(created.structuredContent).toMatchObject({
      id: 'i1',
      status: 'PENDING',
      joinUrl: 'https://stella.test/join/tok',
    });
    const listed: any = await factory.run(
      tool('session_invitations_list'),
      { sessionId: 's1' },
      READ,
    );
    expect(listed.structuredContent.items[0].joinUrl).toBe(
      'https://stella.test/join/tok',
    );
    const templates: any = await factory.run(
      tool('env_var_templates_list'),
      {},
      READ,
    );
    expect(templates.structuredContent.items).toEqual([
      {
        id: 'e1',
        name: 'Keys',
        description: null,
        variableKeys: ['OPENAI_API_KEY', 'TTS_SPEED'],
        agentTypeId: 'at1',
        // What does not fit, and why, but never a value — not even a setting's.
        invalid: { TTS_SPEED: 'must be between 0.5 and 2' },
        needsCheck: true,
      },
    ]);
  });
});

describe('MCP agent review tools (system admins only)', () => {
  const ADMIN = { ...USER, userId: 'admin-1', isSystemAdmin: true };
  const ADMIN_READ: McpAuthContext = {
    user: ADMIN,
    tokenId: 't2',
    scopes: ['mcp:read'],
  };
  const ADMIN_RW: McpAuthContext = {
    user: ADMIN,
    tokenId: 't2',
    scopes: ['mcp:read', 'mcp:write'],
  };
  const REVIEW_TOOLS = [
    'agent_reviews_list',
    'agent_reviews_get',
    'agent_reviews_approve',
    'agent_reviews_reject',
  ];

  it('lists them only to a system admin, writes only with mcp:write', () => {
    const { factory } = setup();
    expect(
      factory.toolNamesFor(READ_WRITE).filter((n) => REVIEW_TOOLS.includes(n)),
    ).toEqual([]);
    expect(
      factory.toolNamesFor(ADMIN_READ).filter((n) => REVIEW_TOOLS.includes(n)),
    ).toEqual(['agent_reviews_list', 'agent_reviews_get']);
    expect(factory.toolNamesFor(ADMIN_RW)).toEqual(
      expect.arrayContaining(REVIEW_TOOLS),
    );
  });

  it('refuses a user approving their own upload by name, and records it', async () => {
    const { factory, tool, agentReview, audit } = setup();
    const result: any = await factory.run(
      tool('agent_reviews_approve'),
      { agentTypeId: 'up1' },
      READ_WRITE,
    );
    expect(parse(result).error.status).toBe(403);
    expect(agentReview.approve).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: 'agent_reviews_approve',
        success: false,
        errorCode: 'not_system_admin',
      }),
    );
  });

  it('lists pending uploads unless another state is asked for', async () => {
    const { factory, tool, agentReview } = setup();
    const result: any = await factory.run(
      tool('agent_reviews_list'),
      {},
      ADMIN_READ,
    );
    expect(agentReview.list).toHaveBeenCalledWith('pending');
    expect(result.structuredContent).toEqual({
      items: [{ id: 'up1', slug: 'my-agent', validationStatus: 'PENDING' }],
    });
    await factory.run(
      tool('agent_reviews_list'),
      { status: 'rejected' },
      ADMIN_READ,
    );
    expect(agentReview.list).toHaveBeenLastCalledWith('rejected');
  });

  it('approves and rejects as the admin, returning what _get shows', async () => {
    const { factory, tool, agentReview } = setup();
    const approved: any = await factory.run(
      tool('agent_reviews_approve'),
      { agentTypeId: 'up1', notes: 'fine' },
      ADMIN_RW,
    );
    expect(agentReview.approve).toHaveBeenCalledWith('up1', 'admin-1', 'fine');
    expect(approved.structuredContent).toEqual({
      id: 'up1',
      slug: 'my-agent',
      validationStatus: 'APPROVED',
      buildLogs: [],
    });
    await factory.run(
      tool('agent_reviews_reject'),
      { agentTypeId: 'up1', reason: 'opens a shell' },
      ADMIN_RW,
    );
    expect(agentReview.reject).toHaveBeenCalledWith(
      'up1',
      'admin-1',
      'opens a shell',
    );
    expect(agentReview.get).toHaveBeenCalledTimes(2);
  });
});

describe('MCP platform settings tools (system admins only)', () => {
  const ADMIN = { ...USER, userId: 'admin-1', isSystemAdmin: true };
  const ADMIN_READ: McpAuthContext = {
    user: ADMIN,
    tokenId: 't2',
    scopes: ['mcp:read'],
  };
  const ADMIN_RW: McpAuthContext = {
    user: ADMIN,
    tokenId: 't2',
    scopes: ['mcp:read', 'mcp:write'],
  };
  const SETTINGS_TOOLS = ['platform_settings_get', 'platform_settings_update'];

  it('lists them only to a system admin, each with its scope', async () => {
    const { factory } = setup();
    expect(factory.toolNamesFor(READ_WRITE)).toEqual(
      expect.not.arrayContaining(['platform_settings_get']),
    );
    expect(factory.toolNamesFor(READ_WRITE)).toEqual(
      expect.not.arrayContaining(['platform_settings_update']),
    );
    expect(factory.toolNamesFor(ADMIN_READ)).toContain('platform_settings_get');
    expect(factory.toolNamesFor(ADMIN_READ)).not.toContain(
      'platform_settings_update',
    );
    expect(factory.toolNamesFor(ADMIN_RW)).toEqual(
      expect.arrayContaining(SETTINGS_TOOLS),
    );
    const listed = (
      await (await connect(factory, READ_WRITE)).listTools()
    ).tools.map((t) => t.name);
    expect(listed.filter((n) => SETTINGS_TOOLS.includes(n))).toEqual([]);
  });

  it('refuses a non-admin who calls them by name, and records it', async () => {
    const { factory, tool, platformSettings, audit } = setup();
    for (const name of SETTINGS_TOOLS) {
      const result: any = await factory.run(
        tool(name),
        { agentReviewRequired: false },
        READ_WRITE,
      );
      expect(result.isError).toBe(true);
      expect(parse(result).error.status).toBe(403);
    }
    expect(platformSettings.getView).not.toHaveBeenCalled();
    expect(platformSettings.setAgentReviewRequired).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: 'platform_settings_update',
        success: false,
        errorCode: 'not_system_admin',
      }),
    );
  });

  it('reads the switches without the cross-project deployment list', async () => {
    const { factory, tool } = setup();
    const result: any = await factory.run(
      tool('platform_settings_get'),
      {},
      ADMIN_READ,
    );
    expect(result.structuredContent).toEqual({
      agentReviewRequired: true,
      mcpEnabled: true,
      ttsPlayback: null,
    });
  });

  it('turns review off as the admin and returns what _get shows', async () => {
    const { factory, tool, platformSettings } = setup();
    const result: any = await factory.run(
      tool('platform_settings_update'),
      { agentReviewRequired: false },
      ADMIN_RW,
    );
    expect(platformSettings.setAgentReviewRequired).toHaveBeenCalledWith(
      false,
      'admin-1',
    );
    expect(result.structuredContent).toEqual({
      agentReviewRequired: false,
      mcpEnabled: true,
      ttsPlayback: null,
    });
  });

  it('sets and clears the default TTS playback mode (#238)', async () => {
    const { factory, tool, platformSettings } = setup();
    const set: any = await factory.run(
      tool('platform_settings_update'),
      { ttsPlayback: 'sentence' },
      ADMIN_RW,
    );
    expect(platformSettings.setTtsPlayback).toHaveBeenCalledWith('sentence', 'admin-1');
    expect(platformSettings.setAgentReviewRequired).not.toHaveBeenCalled();
    expect(set.structuredContent.ttsPlayback).toBe('sentence');
    const cleared: any = await factory.run(
      tool('platform_settings_update'),
      { ttsPlayback: null },
      ADMIN_RW,
    );
    expect(platformSettings.setTtsPlayback).toHaveBeenLastCalledWith(null, 'admin-1');
    expect(cleared.structuredContent.ttsPlayback).toBeNull();
  });

  it('refuses an unknown mode, and an empty update, changing nothing', async () => {
    const { factory, tool, platformSettings } = setup();
    // The SDK applies the input schema, so this goes through a client.
    const client = await connect(factory, ADMIN_RW);
    const bad: any = await client.callTool({
      name: 'platform_settings_update',
      arguments: { ttsPlayback: 'loud' },
    });
    expect(bad.isError).toBe(true);
    const empty: any = await factory.run(tool('platform_settings_update'), {}, ADMIN_RW);
    expect(parse(empty).error.status).toBe(400);
    expect(platformSettings.setTtsPlayback).not.toHaveBeenCalled();
    expect(platformSettings.setAgentReviewRequired).not.toHaveBeenCalled();
  });

  it('still keeps mcpEnabled out of the tool', async () => {
    const { factory, platformSettings } = setup();
    const client = await connect(factory, ADMIN_RW);
    const result: any = await client.callTool({
      name: 'platform_settings_update',
      arguments: { mcpEnabled: false },
    });
    expect(result.isError).toBe(true);
    expect(platformSettings.getView).not.toHaveBeenCalled();
  });
});

describe('One shape for every tool', () => {
  async function schemas() {
    const { factory } = setup();
    const client = await connect(factory, READ_WRITE);
    return (await client.listTools()).tools;
  }

  it('refuses an unknown key on every tool, not just the ones with their own test', async () => {
    const offenders: string[] = [];
    for (const t of await schemas()) {
      if ((t.inputSchema as any).additionalProperties !== false) {
        offenders.push(t.name);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('names every id after what it points to, and says where to get one', async () => {
    const offenders: string[] = [];
    let ids = 0;
    for (const t of await schemas()) {
      const properties = (t.inputSchema.properties ?? {}) as Record<
        string,
        any
      >;
      for (const [key, schema] of Object.entries(properties)) {
        if (key === 'id') offenders.push(`${t.name}: bare id`);
        if (!key.endsWith('Id')) continue;
        ids++;
        if (!/from \w+/.test(schema.description ?? '')) {
          offenders.push(`${t.name}.${key}: no "from <tool>"`);
        }
      }
    }
    expect(offenders).toEqual([]);
    expect(ids).toBeGreaterThan(20);
  });

  it('takes updates as flat fields next to the id', async () => {
    const updates = (await schemas()).filter((t) => t.name.endsWith('_update'));
    expect(updates.map((t) => t.name).sort()).toEqual([
      'agent_configurations_update',
      'agent_uploads_shares_update',
      'connectors_update',
      'env_var_templates_update',
      'personas_update',
      'plan_templates_update',
      'project_survey_update',
      'projects_public_update',
      'projects_update',
      'sessions_update',
      'survey_templates_update',
    ]);
    for (const t of updates) {
      const keys = Object.keys(t.inputSchema.properties ?? {});
      // projects_public_update is a public-setup write, not a plain field
      // update: like agents_deploy, it carries several reference ids
      // (agent type, configuration, persona, env var template, plan
      // template, survey template) besides the project id itself.
      const expectedIds = t.name === 'projects_public_update' ? 7 : 1;
      expect({
        tool: t.name,
        changes: keys.includes('changes'),
        ids: keys.filter((k) => k.endsWith('Id')).length,
      }).toEqual({ tool: t.name, changes: false, ids: expectedIds });
    }
  });

  it('returns the resulting object from writes that end something', async () => {
    const { factory, tool } = setup();
    const stopped: any = await factory.run(
      tool('agents_stop'),
      { agentId: 'a1' },
      READ_WRITE,
    );
    expect(stopped.structuredContent).toMatchObject({
      id: 'a1',
      sessionId: 's1',
    });
    const closed: any = await factory.run(
      tool('sessions_close'),
      { sessionId: 's1' },
      READ_WRITE,
    );
    expect(closed.structuredContent).toMatchObject({ id: 's1', agents: [] });
    const revoked: any = await factory.run(
      tool('session_invitations_revoke'),
      { invitationId: 'i1' },
      READ_WRITE,
    );
    expect(revoked.structuredContent).toMatchObject({
      id: 'i1',
      status: 'REVOKED',
      joinUrl: 'https://stella.test/join/tok',
    });
  });

  it('lists summaries, never prompts, plan content, overrides or join tokens', async () => {
    const { factory, tool } = setup();
    const list = async (name: string) =>
      ((await factory.run(tool(name), {}, READ)) as any).structuredContent
        .items[0];

    const persona = await list('personas_list');
    expect(persona).toMatchObject({ id: 'pe1', name: 'Grace', language: 'de' });
    for (const field of ['systemPrompt', 'variables', 'userId'])
      expect(persona[field]).toBeUndefined();

    const plan = await list('plan_templates_list');
    expect(plan).toMatchObject({ id: 'pl1', name: 'Walk' });
    for (const field of ['content', 'userId'])
      expect(plan[field]).toBeUndefined();

    const configuration = await list('agent_configurations_list');
    expect(configuration).toMatchObject({ id: 'c1', agentTypeId: 'at1' });
    for (const field of ['configuration', 'userId'])
      expect(configuration[field]).toBeUndefined();

    const project = await list('projects_list');
    expect(project).toMatchObject({
      id: 'p1',
      name: 'Testing',
      totalSessions: 2,
    });
    for (const field of ['publicToken', 'publicEnabled', 'ownerId'])
      expect(project[field]).toBeUndefined();
  });

  it('answers creates and updates with exactly what _get shows', async () => {
    const { factory, tool } = setup();
    const run = async (name: string, args: Record<string, unknown>) =>
      ((await factory.run(tool(name), args, READ_WRITE)) as any)
        .structuredContent;
    const cases = [
      ['personas', 'personaId', { name: 'Ada', systemPrompt: 'You are Ada.' }],
      ['plan_templates', 'planId', { name: 'Walk', content: { states: [] } }],
      [
        'agent_configurations',
        'agentConfigurationId',
        { name: 'D', agentTypeId: 'at1', configuration: {} },
      ],
    ] as const;
    for (const [things, idKey, fields] of cases) {
      const created = await run(`${things}_create`, fields);
      expect(created).toEqual(
        await run(`${things}_get`, { [idKey]: created.id }),
      );
      const updated = await run(`${things}_update`, {
        [idKey]: created.id,
        name: 'New',
      });
      expect(updated).toEqual(
        await run(`${things}_get`, { [idKey]: created.id }),
      );
      expect(updated.from).toBe(things === 'personas' ? undefined : 'findOne');
    }
  });

  it('gives a configuration its agent type by summary, not the pipeline schema', async () => {
    const { factory, tool } = setup();
    const result: any = await factory.run(
      tool('agent_configurations_get'),
      { agentConfigurationId: 'c1' },
      READ,
    );
    expect(result.structuredContent.agentType).toEqual({
      id: 'at1',
      slug: 'stella-v2-agent',
      name: 'STELLA V2',
      icon: null,
    });
    expect(result.content[0].text).not.toContain('pipeline-schema');
  });

  it('lists agent types briefly and gets one in full', async () => {
    const { factory, tool } = setup();
    const listed: any = await factory.run(tool('agent_types_list'), {}, READ);
    expect(listed.structuredContent.items).toEqual([
      expect.objectContaining({ id: 'at1', slug: 'stella-v2-agent' }),
    ]);
    expect(listed.structuredContent.items[0].configSchema).toBeUndefined();
    const one: any = await factory.run(
      tool('agent_types_get'),
      { agentTypeId: 'at1' },
      READ,
    );
    expect(one.structuredContent.configSchema).toEqual({ type: 'object' });
    const missing: any = await factory.run(
      tool('agent_types_get'),
      { agentTypeId: 'nope' },
      READ,
    );
    expect(parse(missing).error.status).toBe(404);
  });

  it('never sends clients to agent_types_list for the pipeline schema (#820)', async () => {
    const offenders: string[] = [];
    for (const t of await schemas()) {
      const texts = [
        t.description,
        ...Object.values(t.inputSchema.properties ?? {}).map(
          (s: any) => s.description,
        ),
      ];
      for (const text of texts) {
        if (!text) continue;
        if (
          /pipeline ?schema|configSchema/i.test(text) &&
          /agent_types_list/.test(text)
        ) {
          offenders.push(t.name);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('deploys by agent type id', async () => {
    const { factory, agents, tool } = setup();
    await factory.run(
      tool('agents_deploy'),
      { sessionId: 's1', name: 'Grace', agentTypeId: 'at1' },
      READ_WRITE,
    );
    expect((agents.create.mock.calls[0] as any[])[1].agentType).toBe(
      'stella-v2-agent',
    );
    const unknown: any = await factory.run(
      tool('agents_deploy'),
      { sessionId: 's1', name: 'Grace', agentTypeId: 'nope' },
      READ_WRITE,
    );
    expect(parse(unknown).error.status).toBe(404);
  });
});

describe('summarizeToolArgs', () => {
  it('redacts secret-looking keys and shortens long values', () => {
    const summary = summarizeToolArgs({
      apiKey: 'sk-123',
      nested: { password: 'p' },
      systemPrompt: 'x'.repeat(500),
      list: Array(30).fill(1),
    });
    expect(summary.apiKey).toBe('[redacted]');
    expect((summary.nested as any).password).toBe('[redacted]');
    expect(summary.systemPrompt).toMatch(/… \(500 chars\)$/);
    expect((summary.list as unknown[]).length).toBe(21);
  });

  it('keeps only the keys when the summary would still be too large', () => {
    const big = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`k${i}`, 'v'.repeat(150)]),
    );
    expect(summarizeToolArgs(big)).toEqual({
      truncated: true,
      keys: Object.keys(big),
    });
  });

  it('redacts a variables object whole, even when its own keys look innocuous', () => {
    const summary = summarizeToolArgs({
      name: 'Keys',
      variables: { DATABASE_URL: 'postgres://u:p@host/db', FEATURE_FLAG: 'on' },
    });
    expect(summary.name).toBe('Keys');
    expect(summary.variables).toBe('[redacted]');
  });

  it("redacts connector_tools_call's arguments whole, whatever their keys (#234)", () => {
    const summary = summarizeToolArgs({
      connectorId: 'c1',
      tool: 'search',
      arguments: { query: 'patient Jane Doe, born 1950', url: 'https://x.test/?k=v' },
    });
    expect(summary.connectorId).toBe('c1');
    expect(summary.tool).toBe('search');
    expect(summary.arguments).toBe('[redacted]');
  });

  it('redacts an envVars object whole, as projects_public_update sends it (#229)', () => {
    const summary = summarizeToolArgs({
      projectId: 'p1',
      envVars: { DATABASE_URL: 'postgres://u:p@host/db', TTS_VOICE: 'alba' },
      removeEnvVarKeys: ['OLD'],
    });
    expect(summary.envVars).toBe('[redacted]');
    expect(summary.removeEnvVarKeys).toEqual(['OLD']);
  });
});

describe('McpBearerGuard', () => {
  const urls = {
    resourceMetadataUrl:
      'https://backend.example.org/.well-known/oauth-protected-resource/mcp',
  } as any;
  function ctx(req: any) {
    const headers: Record<string, string> = {};
    const res = { setHeader: (k: string, v: string) => (headers[k] = v) };
    return {
      context: {
        switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
      } as any,
      headers,
    };
  }
  const guard = (pat: unknown, grant: unknown = null) =>
    new McpBearerGuard(
      { authenticate: jest.fn(async () => pat) } as any,
      { authenticateAccessToken: jest.fn(async () => grant) } as any,
      urls,
    );

  it('never accepts a token in the URL', async () => {
    const { context } = ctx({ query: { token: 'stella_pat_x' }, headers: {} });
    await expect(guard(READ).canActivate(context)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('answers 401 pointing at the sign-in metadata, so Claude and ChatGPT can start sign-in', async () => {
    const missing = ctx({ query: {}, headers: {} });
    await expect(guard(READ).canActivate(missing.context)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(missing.headers['WWW-Authenticate']).toBe(
      `Bearer resource_metadata="${urls.resourceMetadataUrl}"`,
    );

    const bad = ctx({
      query: {},
      headers: { authorization: 'Bearer stella_pat_nope' },
    });
    await expect(guard(null).canActivate(bad.context)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(bad.headers['WWW-Authenticate']).toContain('error="invalid_token"');
    expect(bad.headers['WWW-Authenticate']).toContain('resource_metadata=');
  });

  it('puts a personal token owner on the request', async () => {
    const req: any = {
      query: {},
      headers: { authorization: 'Bearer stella_pat_ok' },
    };
    await expect(
      guard({ user: USER, tokenId: 't1', scopes: ['mcp:read'] }).canActivate(
        ctx(req).context,
      ),
    ).resolves.toBe(true);
    expect(req.user).toBe(USER);
    expect(req.mcpAuth).toEqual({
      user: USER,
      tokenId: 't1',
      scopes: ['mcp:read'],
    });
  });

  it('puts the user behind a signed-in app on the request, with the app', async () => {
    const req: any = {
      query: {},
      headers: { authorization: 'Bearer stella_oat_ok' },
    };
    const grant = {
      user: USER,
      grantId: 'g1',
      clientName: 'Claude',
      scopes: ['mcp:read', 'mcp:write'],
    };
    await expect(
      guard(null, grant).canActivate(ctx(req).context),
    ).resolves.toBe(true);
    expect(req.mcpAuth).toEqual({
      user: USER,
      oauthGrantId: 'g1',
      clientName: 'Claude',
      scopes: ['mcp:read', 'mcp:write'],
    });
  });
});

describe('McpOriginGuard', () => {
  const guard = (env: Record<string, string>) =>
    new McpOriginGuard({ get: (k: string) => env[k] } as any);
  const ctx = (origin?: string) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ headers: origin ? { origin } : {} }),
      }),
    }) as any;

  it('lets clients without an Origin through, and the STELLA frontend', () => {
    const g = guard({
      NODE_ENV: 'production',
      PUBLIC_FRONTEND_URL: 'https://stella.example.org/',
    });
    expect(g.canActivate(ctx())).toBe(true);
    expect(g.canActivate(ctx('https://stella.example.org'))).toBe(true);
  });

  it('turns away other web pages, and localhost outside development', () => {
    const g = guard({
      NODE_ENV: 'production',
      CORS_ORIGIN: 'https://stella.example.org',
    });
    expect(() => g.canActivate(ctx('https://evil.example.com'))).toThrow();
    expect(() => g.canActivate(ctx('http://localhost:5173'))).toThrow();
    expect(
      guard({ NODE_ENV: 'development' }).canActivate(
        ctx('http://localhost:5173'),
      ),
    ).toBe(true);
  });
});

describe('MCP connector tools', () => {
  it('lists and tests with read/write, and deletes only with mcp:delete', () => {
    const { factory } = setup();
    const read = factory.toolNamesFor(READ);
    expect(read).toEqual(
      expect.arrayContaining(['connectors_list', 'connectors_get']),
    );
    for (const write of [
      'connectors_create',
      'connectors_update',
      'connectors_test',
      'connector_shares_set',
    ]) {
      expect(read).not.toContain(write);
      expect(factory.toolNamesFor(READ_WRITE)).toContain(write);
    }
    expect(read).not.toContain('connectors_delete');
    expect(factory.toolNamesFor(READ_WRITE)).not.toContain('connectors_delete');
    expect(factory.toolNamesFor(READ_WRITE_DELETE)).toContain(
      'connectors_delete',
    );
  });

  it('refuses a token in the call, saves nothing, and keeps it out of the audit log (#1078)', async () => {
    const { factory, connectors, audit, tool } = setup();
    const result: any = await factory.run(
      tool('connectors_create'),
      {
        name: 'ELIAS',
        handle: 'elias',
        url: 'https://elias.example/mcp',
        token: 'elias_secret',
      },
      READ_WRITE,
    );
    expect(parse(result).error.status).toBe(400);
    expect(parse(result).error.message).toContain('token is a secret');
    expect(connectors.create).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('elias_secret');
    const entry = (audit.record.mock.calls[0] as any[])[0];
    expect(JSON.stringify(summarizeToolArgs(entry.args))).not.toContain(
      'elias_secret',
    );
  });

  it('creates a bearer connector without its token and hands back a link for it (#1078)', async () => {
    const { factory, connectors, secretRequests, tool } = setup();
    const connectorRow = await connectors.get();
    connectors.create.mockResolvedValueOnce({
      ...connectorRow,
      hasCredential: false,
      awaitingToken: true,
    } as any);
    const result: any = await factory.run(
      tool('connectors_create'),
      { name: 'ELIAS', handle: 'elias', url: 'https://elias.example/mcp' },
      READ_WRITE,
    );
    expect(result.isError).toBeFalsy();
    const [userId, dto, opts] = connectors.create.mock.calls[0] as any[];
    expect(userId).toBe('u1');
    expect(dto).toBeInstanceOf(CreateConnectorDto);
    expect(opts).toEqual({ tokenLater: true });
    expect(secretRequests.issueForConnector).toHaveBeenCalledWith('u1', connectorRow.id);
    expect(result.structuredContent.secretRequest).toMatchObject({
      secretRequestId: 'sr1',
      url: 'https://app.stella.example/secrets/tok-one-time',
      keys: ['token'],
    });
    // The same link for a .env upload, runnable as given: a file holding
    // only the token, or a `token=` line, needs no ?key=.
    expect(result.structuredContent.secretRequest.uploadCommand).toBe(
      "curl --fail-with-body -H 'Content-Type: text/plain' --data-binary @.env " +
        "'https://backend.stella.example/secret-requests/upload/tok-one-time'",
    );
    expect(result.structuredContent.secretRequest.howTo).toContain('?key=NAME');
  });

  it('refuses a new token on update with a link to enter it instead (#1078)', async () => {
    const { factory, connectors, secretRequests, tool } = setup();
    const result: any = await factory.run(
      tool('connectors_update'),
      { connectorId: 'c1', token: 'rotated_secret' },
      READ_WRITE,
    );
    const { error } = parse(result);
    expect(error.status).toBe(400);
    expect(error.secretRequest.url).toBe('https://app.stella.example/secrets/tok-one-time');
    expect(secretRequests.issueForConnector).toHaveBeenCalledWith('u1', 'c1');
    expect(connectors.update).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('rotated_secret');
  });

  it('refuses a token for a connector without auth, pointing at the update that switches it (#1078)', async () => {
    const { factory, connectors, secretRequests, tool } = setup();
    connectors.get.mockResolvedValueOnce({ ...(await connectors.get()), authType: 'none' } as never);
    const result: any = await factory.run(
      tool('connectors_update'),
      { connectorId: 'c1', authType: 'bearer', token: 'new_secret' },
      READ_WRITE,
    );
    const { error } = parse(result);
    expect(error.status).toBe(400);
    expect(error.message).toContain('token is a secret');
    expect(error.message).toContain('without token');
    expect(secretRequests.issueForConnector).not.toHaveBeenCalled();
    expect(connectors.update).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('new_secret');
  });

  it('rejects input the REST DTO would reject', async () => {
    const { factory, connectors, tool } = setup();
    const bad: any = await factory.run(
      tool('connectors_create'),
      { name: 'X', handle: 'Bad Handle', url: 'https://x.example/mcp' },
      READ_WRITE,
    );
    expect(parse(bad).error.status).toBe(400);
    expect(connectors.create).not.toHaveBeenCalled();
  });

  it('updates only the given fields, shares, tests, and lists per project', async () => {
    const { factory, connectors, tool } = setup();
    await factory.run(
      tool('connectors_update'),
      { connectorId: 'c1', name: 'New' },
      READ_WRITE,
    );
    const [id, userId, dto] = connectors.update.mock.calls[0] as any[];
    expect([id, userId]).toEqual(['c1', 'u1']);
    expect(dto).toBeInstanceOf(UpdateConnectorDto);
    expect(dto.token).toBeUndefined();

    await factory.run(
      tool('connector_shares_set'),
      {
        connectorId: 'c1',
        projectIds: ['7b0e7b8e-6c1a-4e4f-9d37-0e6f3c1b2a11'],
      },
      READ_WRITE,
    );
    expect(connectors.setShares).toHaveBeenCalledWith('c1', 'u1', [
      '7b0e7b8e-6c1a-4e4f-9d37-0e6f3c1b2a11',
    ]);
    const badShare: any = await factory.run(
      tool('connector_shares_set'),
      { connectorId: 'c1', projectIds: ['p1'] },
      READ_WRITE,
    );
    expect(parse(badShare).error.status).toBe(400);

    const tested: any = await factory.run(
      tool('connectors_test'),
      { connectorId: 'c1' },
      READ_WRITE,
    );
    expect(tested.structuredContent.ok).toBe(true);

    const available: any = await factory.run(
      tool('connectors_list'),
      { projectId: 'p1' },
      READ,
    );
    expect(connectors.listAvailable).toHaveBeenCalledWith('u1', 'p1');
    expect(available.structuredContent.items[0].owned).toBe(true);
  });

  it('deploys with the everyday env vars the agent type declares (#231)', async () => {
    const { factory, agents, tool } = setup();
    const result: any = await factory.run(
      tool('agents_deploy'),
      { sessionId: 's1', name: 'Grace', envVars: { TTS_VOICE: 'alba', STELLA_LANGUAGE: 'de' } },
      READ_WRITE,
    );
    expect(result.isError).toBeFalsy();
    const dto = (agents.create.mock.calls[0] as any[])[1];
    expect(dto).toBeInstanceOf(CreateAgentDto);
    expect(dto.envVars).toEqual({ TTS_VOICE: 'alba', STELLA_LANGUAGE: 'de' });
  });

  it('refuses secrets, required variables and undeclared names in envVars, without echoing a value (#231)', async () => {
    const { factory, agents, tool } = setup();
    for (const envVars of [
      { OPENAI_API_KEY: 'sk-never-shown' },
      { WEBHOOK_TOKEN: 'never-shown' },
      { NOT_DECLARED: 'never-shown' },
      { CUSTOM_LLM_BASE_URL: 'https://never-shown.example' },
    ]) {
      const result: any = await factory.run(
        tool('agents_deploy'),
        { sessionId: 's1', name: 'Grace', envVars },
        READ_WRITE,
      );
      expect(parse(result).error.status).toBe(400);
      expect(parse(result).error.message).toContain(Object.keys(envVars)[0]);
      expect(result.content[0].text).not.toContain('never-shown');
    }
    expect(agents.create).not.toHaveBeenCalled();
  });

  it('checks envVars against the agent type it deploys, by id', async () => {
    const { factory, agents, agentImages, tool } = setup();
    agentImages.getAgentTypesWithInfo.mockResolvedValue([
      {
        id: 'at2',
        slug: 'other-agent',
        requirements: { env: { required: [], optional: [{ name: 'OTHER_SETTING' }] } },
      },
    ] as any);
    const refused: any = await factory.run(
      tool('agents_deploy'),
      { sessionId: 's1', name: 'Other', agentTypeId: 'at2', envVars: { TTS_VOICE: 'alba' } },
      READ_WRITE,
    );
    expect(parse(refused).error.status).toBe(400);
    const ok: any = await factory.run(
      tool('agents_deploy'),
      { sessionId: 's1', name: 'Other', agentTypeId: 'at2', envVars: { OTHER_SETTING: 'x' } },
      READ_WRITE,
    );
    expect(ok.isError).toBeFalsy();
    expect((agents.create.mock.calls[0] as any[])[1].agentType).toBe('other-agent');
  });

  it('lists the voices and languages of the active TTS provider (#231)', async () => {
    const { factory, tts, tool } = setup();
    const result: any = await factory.run(tool('tts_voices_list'), {}, READ);
    expect(result.isError).toBeFalsy();
    expect(tts.getCapabilities).toHaveBeenCalled();
    expect(result.structuredContent).toMatchObject({
      provider: 'qwen3',
      defaultVoice: 'alba',
      supportsVoiceSelection: true,
      languages: ['de', 'en'],
      voices: [{ id: 'alba', displayName: 'Alba', languages: ['de', 'en'], defaultLanguage: 'de' }],
    });
  });

  it('passes connector bindings to agents_deploy', async () => {
    const { factory, agents, tool } = setup();
    const result: any = await factory.run(
      tool('agents_deploy'),
      {
        sessionId: 's1',
        name: 'ELIAS interviewer',
        connectorBindings: [
          {
            connectorId: '7b0e7b8e-6c1a-4e4f-9d37-0e6f3c1b2a11',
            slot: 'elias',
          },
        ],
      },
      READ_WRITE,
    );
    expect(result.isError).toBeFalsy();
    const dto = (agents.create.mock.calls[0] as any[])[1];
    expect(dto.connectorBindings).toEqual([
      expect.objectContaining({
        connectorId: '7b0e7b8e-6c1a-4e4f-9d37-0e6f3c1b2a11',
        slot: 'elias',
      }),
    ]);
  });
});

describe('MCP project tools', () => {
  it('lists read tools to a read-only token, write tools only to read/write, delete only with mcp:delete', () => {
    const { factory } = setup();
    const read = factory.toolNamesFor(READ);
    expect(read).toEqual(
      expect.arrayContaining([
        'projects_list',
        'projects_get',
        'projects_stats',
        'project_metrics_get',
        'projects_public_link_get',
        'project_collaborators_list',
      ]),
    );
    for (const write of [
      'projects_create',
      'projects_update',
      'projects_public_update',
      'project_collaborators_invite',
      'project_collaborators_remove',
    ]) {
      expect(read).not.toContain(write);
      expect(factory.toolNamesFor(READ_WRITE)).toContain(write);
    }
    expect(factory.toolNamesFor(READ_WRITE)).not.toContain('projects_delete');
    expect(factory.toolNamesFor(READ_WRITE_DELETE)).toContain(
      'projects_delete',
    );
  });

  it('only shows a project the user is a member of', async () => {
    const { factory, projects, metrics, tool } = setup();
    for (const name of [
      'projects_get',
      'projects_stats',
      'project_metrics_get',
      'projects_public_link_get',
    ]) {
      const result: any = await factory.run(
        tool(name),
        { projectId: 'p2' },
        READ,
      );
      expect(parse(result).error.status).toBe(404);
    }
    expect(projects.findOne).not.toHaveBeenCalled();
    expect(projects.getStats).not.toHaveBeenCalled();
    expect(metrics.getProjectMetrics).not.toHaveBeenCalled();
    expect(projects.getPublicLink).not.toHaveBeenCalled();

    const update: any = await factory.run(
      tool('projects_update'),
      { projectId: 'p2', name: 'New name' },
      READ_WRITE,
    );
    expect(parse(update).error.status).toBe(404);
    expect(projects.update).not.toHaveBeenCalled();
  });

  it('gets a richer project metrics snapshot than projects_stats', async () => {
    const { factory, metrics, tool } = setup();
    const ok: any = await factory.run(
      tool('project_metrics_get'),
      { projectId: 'p1' },
      READ,
    );
    expect(metrics.getProjectMetrics).toHaveBeenCalledWith('p1');
    expect(ok.structuredContent).toMatchObject({
      sessions: { total: 3, active: 1, closed: 2 },
      agents: { total: 2, running: 1 },
      participants: { total: 4, online: 1 },
      messages: { total: 50, todayCount: 5 },
      project: { name: 'Testing', planTemplateName: 'Onboarding' },
    });
  });

  it('creates and updates a project through the REST DTOs', async () => {
    const { factory, projects, tool } = setup();
    const created: any = await factory.run(
      tool('projects_create'),
      { name: 'New project' },
      READ_WRITE,
    );
    expect(created.isError).toBeFalsy();
    const [dto, ownerId] = projects.create.mock.calls[0] as any[];
    expect(dto).toBeInstanceOf(CreateProjectDto);
    expect(ownerId).toBe('u1');

    const updated: any = await factory.run(
      tool('projects_update'),
      { projectId: 'p1', name: 'Renamed' },
      READ_WRITE,
    );
    expect(updated.isError).toBeFalsy();
    const [id, updateDto] = projects.update.mock.calls[0] as any[];
    expect(id).toBe('p1');
    expect(updateDto).toBeInstanceOf(UpdateProjectDto);
    expect(updateDto.name).toBe('Renamed');
  });

  it('builds the public link from the configured frontend URL', async () => {
    const { factory, projects, tool } = setup();
    const result: any = await factory.run(
      tool('projects_public_link_get'),
      { projectId: 'p1' },
      READ,
    );
    expect(projects.getPublicLink).toHaveBeenCalledWith(
      'p1',
      'https://stella.test',
    );
    expect(result.structuredContent.publicLink).toBe(
      'https://stella.test/p/public-join-secret',
    );
  });

  it('sets and clears the public welcome message, validated as the REST DTO would (#213)', async () => {
    const { factory, projects, tool } = setup();
    const set: any = await factory.run(
      tool('projects_public_update'),
      {
        projectId: 'p1',
        isPublic: true,
        welcomeMessage: 'Thank you for taking part.',
      },
      READ_WRITE,
    );
    expect(set.isError).toBeFalsy();
    const [, setDto] = projects.updatePublicConfig.mock.calls[0] as any[];
    expect(setDto.welcomeMessage).toBe('Thank you for taking part.');
    expect(setDto.agentConfig).toBeUndefined();

    await factory.run(
      tool('projects_public_update'),
      { projectId: 'p1', isPublic: true, welcomeMessage: null },
      READ_WRITE,
    );
    const [, clearDto] = projects.updatePublicConfig.mock.calls[1] as any[];
    expect(clearDto.welcomeMessage).toBeNull();

    const tooLong: any = await factory.run(
      tool('projects_public_update'),
      { projectId: 'p1', isPublic: true, welcomeMessage: 'x'.repeat(501) },
      READ_WRITE,
    );
    expect(tooLong.isError).toBe(true);
    expect(projects.updatePublicConfig).toHaveBeenCalledTimes(2);
  });

  it('only sends agentConfig when one of its fields is given, and validates it as the REST DTO would', async () => {
    const { factory, projects, tool } = setup();
    const bareToggle: any = await factory.run(
      tool('projects_public_update'),
      { projectId: 'p1', isPublic: true },
      READ_WRITE,
    );
    expect(bareToggle.isError).toBeFalsy();
    const [, bareDto] = projects.updatePublicConfig.mock.calls[0] as any[];
    expect(bareDto).toBeInstanceOf(UpdatePublicConfigDto);
    expect(bareDto.agentConfig).toBeUndefined();

    // No agentConfig stored yet for this one call: name is required the first time.
    projects.findOne.mockResolvedValueOnce({
      id: 'p1',
      name: 'Testing',
      createdAt: new Date('2026-10-01T00:00:00Z'),
      updatedAt: new Date('2026-10-01T00:00:00Z'),
      agentInactivityTimeoutMinutes: null,
      closeSessionWhenEmpty: false,
      showParticipantCodes: false,
      isPublic: false,
      publicToken: 'public-join-secret',
      publicAgentTypeId: null,
      publicAgentConfig: null,
      publicVisualizerType: null,
      publicVisualizerLocked: false,
      publicMaxSessionDurationSeconds: null,
      publicExpiresAt: null,
      publicEnabled: true,
      sessions: [],
    });
    const envVarTemplateId = '7b0e7b8e-6c1a-4e4f-9d37-0e6f3c1b2a11';
    const connectorId = '9c1e7b8e-6c1a-4e4f-9d37-0e6f3c1b2a22';
    const missingName: any = await factory.run(
      tool('projects_public_update'),
      { projectId: 'p1', isPublic: true, envVarTemplateId },
      READ_WRITE,
    );
    expect(parse(missingName).error.status).toBe(400);
    expect(parse(missingName).error.message).toContain('name');

    const withConfig: any = await factory.run(
      tool('projects_public_update'),
      {
        projectId: 'p1',
        isPublic: true,
        name: 'Public agent',
        envVarTemplateId,
        connectorBindings: [{ connectorId, slot: 'elias' }],
      },
      READ_WRITE,
    );
    expect(withConfig.isError).toBeFalsy();
    const [projectId, dto, callerId] = projects.updatePublicConfig.mock
      .calls[1] as any[];
    expect(projectId).toBe('p1');
    expect(callerId).toBe('u1');
    expect(dto).toBeInstanceOf(UpdatePublicConfigDto);
    expect(dto.agentConfig).toMatchObject({
      name: 'Public agent',
      envVarTemplateId,
      connectorBindings: [{ connectorId, slot: 'elias' }],
    });
  });

  describe('projects_public_update: plan, pipeline settings, env vars and expiry (#229)', () => {
    const planTemplateId = 'd1e7b8e6-6c1a-4e4f-9d37-0e6f3c1b2a88';
    const agentConfigurationId = 'a1e7b8e6-6c1a-4e4f-9d37-0e6f3c1b2a44';

    it('stores the plan template as the plan, checked as plan_templates_get checks it, and removes it with null', async () => {
      const { factory, projects, plans, tool } = setup();
      plans.findOne.mockResolvedValueOnce({ id: planTemplateId, content: { states: [{ id: 'chosen' }] } } as any);
      const set: any = await factory.run(
        tool('projects_public_update'),
        { projectId: 'p1', isPublic: true, planTemplateId },
        READ_WRITE,
      );
      expect(set.isError).toBeFalsy();
      expect(plans.findOne).toHaveBeenCalledWith(planTemplateId, 'u1');
      const [, setDto] = projects.updatePublicConfig.mock.calls[0] as any[];
      expect(setDto.agentConfig.plan).toEqual({ states: [{ id: 'chosen' }] });
      expect(setDto.agentConfig.name).toBe('Public agent');

      await factory.run(
        tool('projects_public_update'),
        { projectId: 'p1', isPublic: true, planTemplateId: null },
        READ_WRITE,
      );
      const [, clearDto] = projects.updatePublicConfig.mock.calls[1] as any[];
      expect(clearDto.agentConfig.plan).toBeUndefined();
    });

    it('refuses a single plan together with companion mode', async () => {
      const { factory, projects, tool } = setup();
      const both: any = await factory.run(
        tool('projects_public_update'),
        { projectId: 'p1', isPublic: true, planTemplateId, mode: 'companion' },
        READ_WRITE,
      );
      expect(parse(both).error.status).toBe(400);
      expect(projects.updatePublicConfig).not.toHaveBeenCalled();
    });

    it("stores a configuration's pipeline settings next to its id, as the web setup does", async () => {
      const { factory, projects, configurations, tool } = setup();
      configurations.findOne.mockResolvedValueOnce({
        id: agentConfigurationId,
        configuration: { nodes: { prompt: 'chosen-config' } },
      } as any);
      await factory.run(
        tool('projects_public_update'),
        { projectId: 'p1', isPublic: true, agentConfigurationId },
        READ_WRITE,
      );
      expect(configurations.findOne).toHaveBeenCalledWith(agentConfigurationId, 'u1');
      const [, dto] = projects.updatePublicConfig.mock.calls[0] as any[];
      expect(dto.agentConfig.agentConfigurationId).toBe(agentConfigurationId);
      expect(dto.agentConfig.pipelineConfig).toEqual({ nodes: { prompt: 'chosen-config' } });
    });

    it('merges env vars by name, keeps untouched secrets, and never returns a value', async () => {
      const { factory, projects, tool } = setup();
      const result: any = await factory.run(
        tool('projects_public_update'),
        {
          projectId: 'p1',
          isPublic: true,
          envVars: { TTS_VOICE: 'alba-new-voice' },
          removeEnvVarKeys: ['NOT_THERE'],
        },
        READ_WRITE,
      );
      expect(result.isError).toBeFalsy();
      const [, dto] = projects.updatePublicConfig.mock.calls[0] as any[];
      expect(dto.agentConfig.envVars).toEqual({
        OPENAI_API_KEY: 'sk-super-secret',
        TTS_VOICE: 'alba-new-voice',
      });
      const text = JSON.stringify(result);
      expect(text).not.toContain('alba-new-voice');
      expect(text).not.toContain('sk-super-secret');

      await factory.run(
        tool('projects_public_update'),
        { projectId: 'p1', isPublic: true, removeEnvVarKeys: ['OPENAI_API_KEY'] },
        READ_WRITE,
      );
      const [, removeDto] = projects.updatePublicConfig.mock.calls[1] as any[];
      expect(removeDto.agentConfig.envVars).toBeUndefined();
    });

    it('refuses a server address, whichever agent type declares it, without echoing it (#1206)', async () => {
      const { factory, projects, agentImages, tool } = setup();
      const other = 'c3e7b8e6-6c1a-4e4f-9d37-0e6f3c1b2a99';
      const [builtIn] = await agentImages.getAgentTypesWithInfo();
      agentImages.getAgentTypesWithInfo.mockResolvedValue([
        builtIn,
        { id: other, slug: 'other-agent', requirements: { env: { required: [], optional: [] } } },
      ] as any);
      // Also under a type that doesn't declare it: a later call could switch the type.
      for (const type of [{}, { agentTypeId: other }]) {
        const refused: any = await factory.run(
          tool('projects_public_update'),
          {
            projectId: 'p1',
            isPublic: true,
            ...type,
            envVars: { LLM_PROVIDER: 'custom', CUSTOM_LLM_BASE_URL: 'https://never-shown.example' },
          },
          READ_WRITE,
        );
        expect(parse(refused).error.status).toBe(400);
        expect(parse(refused).error.message).toContain('CUSTOM_LLM_BASE_URL');
        expect(refused.content[0].text).not.toContain('never-shown');
      }
      expect(agentImages.getAgentTypesWithInfo).toHaveBeenLastCalledWith({ userId: 'owner1', projectId: 'p1' });
      expect(projects.updatePublicConfig).not.toHaveBeenCalled();
    });

    it('sets and clears expiresAt, and refuses a time that is not ISO 8601', async () => {
      const { factory, projects, tool } = setup();
      await factory.run(
        tool('projects_public_update'),
        { projectId: 'p1', isPublic: true, expiresAt: '2026-12-31T23:00:00Z' },
        READ_WRITE,
      );
      const [, setDto] = projects.updatePublicConfig.mock.calls[0] as any[];
      expect(setDto.expiresAt).toBe('2026-12-31T23:00:00Z');
      expect(setDto.agentConfig).toBeUndefined();

      await factory.run(
        tool('projects_public_update'),
        { projectId: 'p1', isPublic: true, expiresAt: null },
        READ_WRITE,
      );
      const [, clearDto] = projects.updatePublicConfig.mock.calls[1] as any[];
      expect(clearDto.expiresAt).toBeNull();

      const bad: any = await factory.run(
        tool('projects_public_update'),
        { projectId: 'p1', isPublic: true, expiresAt: 'next friday' },
        READ_WRITE,
      );
      expect(bad.isError).toBe(true);
      expect(projects.updatePublicConfig).toHaveBeenCalledTimes(2);
    });
  });

  it("merges agentConfig onto what's already stored, so a bare rename doesn't wipe the plan, pipeline overrides or env vars", async () => {
    const { factory, projects, tool } = setup();
    // The default findOne mock's p1 already has plan/pipelineConfig/envVars set,
    // as the web UI's public wizard would leave them (#200 review).
    const renamed: any = await factory.run(
      tool('projects_public_update'),
      { projectId: 'p1', isPublic: true, name: 'Renamed public agent' },
      READ_WRITE,
    );
    expect(renamed.isError).toBeFalsy();
    const [, dto] = projects.updatePublicConfig.mock.calls[0] as any[];
    expect(dto.agentConfig).toMatchObject({
      name: 'Renamed public agent',
      // Carried over from storage: MCP never sent these, but they must survive.
      plan: { states: [{ id: 'whole-plan-content' }] },
      pipelineConfig: { nodes: { prompt: 'whole-pipeline-override' } },
      envVars: { OPENAI_API_KEY: 'sk-super-secret' },
      agentConfigurationId: 'a1e7b8e6-6c1a-4e4f-9d37-0e6f3c1b2a44',
    });
  });

  it('takes mode and availablePlanIds for companion mode, and returns them from projects_get', async () => {
    const { factory, projects, tool } = setup();
    const planA = '1a1e7b8e-6c1a-4e4f-9d37-0e6f3c1b2a01';
    const planB = '2b2e7b8e-6c1a-4e4f-9d37-0e6f3c1b2a02';

    const companion: any = await factory.run(
      tool('projects_public_update'),
      {
        projectId: 'p1',
        isPublic: true,
        mode: 'companion',
        availablePlanIds: [planA, planB],
      },
      READ_WRITE,
    );
    expect(companion.isError).toBeFalsy();
    const [, dto] = projects.updatePublicConfig.mock.calls[0] as any[];
    expect(dto.agentConfig).toMatchObject({
      mode: 'companion',
      availablePlanIds: [planA, planB],
    });

    // plan mode is unaffected: no mode/availablePlanIds sent, none required.
    const planModeUpdate: any = await factory.run(
      tool('projects_public_update'),
      { projectId: 'p1', isPublic: true, name: 'Renamed' },
      READ_WRITE,
    );
    expect(planModeUpdate.isError).toBeFalsy();
    const [, planDto] = projects.updatePublicConfig.mock.calls[1] as any[];
    expect(planDto.agentConfig.mode).toBeUndefined();
    expect(planDto.agentConfig.availablePlanIds).toBeUndefined();

    // projects_get surfaces both fields, same as the other MCP-visible fields.
    projects.findOne.mockResolvedValueOnce({
      id: 'p1',
      name: 'Testing',
      createdAt: new Date('2026-10-01T00:00:00Z'),
      updatedAt: new Date('2026-10-01T00:00:00Z'),
      agentInactivityTimeoutMinutes: 5,
      closeSessionWhenEmpty: false,
      showParticipantCodes: false,
      isPublic: true,
      publicToken: 'public-join-secret',
      publicAgentTypeId: 'at1',
      publicAgentConfig: {
        name: 'Public agent',
        mode: 'companion',
        availablePlanIds: [planA, planB],
      },
      publicVisualizerType: 'sphere',
      publicVisualizerLocked: false,
      publicMaxSessionDurationSeconds: null,
      publicExpiresAt: null,
      publicEnabled: true,
      sessions: [],
    });
    const got: any = await factory.run(
      tool('projects_get'),
      { projectId: 'p1' },
      READ,
    );
    expect(got.structuredContent.publicAgentConfig).toMatchObject({
      mode: 'companion',
      availablePlanIds: [planA, planB],
    });
  });

  it('refuses availablePlanIds without mode "companion", and a malformed plan id, as the REST DTO would', async () => {
    const { factory, tool } = setup();

    const undeclaredMode: any = await factory.run(
      tool('projects_public_update'),
      {
        projectId: 'p1',
        isPublic: true,
        availablePlanIds: ['1a1e7b8e-6c1a-4e4f-9d37-0e6f3c1b2a01'],
      },
      READ_WRITE,
    );
    expect(parse(undeclaredMode).error.status).toBe(400);
    expect(parse(undeclaredMode).error.message).toContain('companion');

    const unusablePlan: any = await factory.run(
      tool('projects_public_update'),
      {
        projectId: 'p1',
        isPublic: true,
        mode: 'companion',
        availablePlanIds: ['not-a-uuid'],
      },
      READ_WRITE,
    );
    expect(parse(unusablePlan).error.status).toBe(400);
    expect(parse(unusablePlan).error.message).toContain('availablePlanIds');
  });

  it("never returns a public agent's raw plan, pipeline overrides or env var values, only names and whether they're set", async () => {
    const { factory, tool } = setup();
    for (const [name, args] of [
      ['projects_get', { projectId: 'p1' }],
      ['projects_create', { name: 'New project' }],
      ['projects_update', { projectId: 'p1', name: 'Renamed' }],
      [
        'projects_public_update',
        { projectId: 'p1', isPublic: true, name: 'Renamed public agent' },
      ],
    ] as const) {
      const result: any = await factory.run(tool(name), args, READ_WRITE);
      expect(result.isError).toBeFalsy();
      const text = result.content[0].text;
      expect(text).not.toContain('sk-super-secret');
      expect(text).not.toContain('whole-plan-content');
      expect(text).not.toContain('whole-pipeline-override');
      expect(result.structuredContent.publicAgentConfig).toMatchObject({
        hasPlan: true,
        hasPipelineConfig: true,
        envVarKeys: ['OPENAI_API_KEY'],
      });
      expect(
        Object.keys(result.structuredContent.publicAgentConfig),
      ).not.toContain('envVars');
    }
  });

  it('lists collaborators, invites one through the REST DTO, and removes one', async () => {
    const { factory, projectInvitations, tool } = setup();
    const list: any = await factory.run(
      tool('project_collaborators_list'),
      { projectId: 'p1' },
      READ,
    );
    expect(list.structuredContent.collaborators[0]).toMatchObject({
      userId: 'u1',
      role: 'OWNER',
    });

    const invited: any = await factory.run(
      tool('project_collaborators_invite'),
      { projectId: 'p1', email: 'new@x.test' },
      READ_WRITE,
    );
    expect(invited.isError).toBeFalsy();
    const [, , inviteDto] = projectInvitations.inviteCollaborator.mock
      .calls[0] as any[];
    expect(inviteDto).toBeInstanceOf(InviteCollaboratorDto);
    expect(inviteDto.email).toBe('new@x.test');

    const removed: any = await factory.run(
      tool('project_collaborators_remove'),
      { projectId: 'p1', userId: 'u2' },
      READ_WRITE,
    );
    expect(removed.isError).toBeFalsy();
    expect(projectInvitations.removeCollaborator).toHaveBeenCalledWith(
      'p1',
      'u1',
      'u2',
    );
    expect(removed.structuredContent.collaborators).toBeDefined();
  });

  it('refuses collaborator reads and writes to anyone but the project owner', async () => {
    const { factory, tool } = setup();
    const list: any = await factory.run(
      tool('project_collaborators_list'),
      { projectId: 'p2' },
      READ,
    );
    expect(parse(list).error.status).toBe(403);

    const invite: any = await factory.run(
      tool('project_collaborators_invite'),
      { projectId: 'p3', email: 'new@x.test' },
      READ_WRITE,
    );
    expect(parse(invite).error.status).toBe(403);

    const remove: any = await factory.run(
      tool('project_collaborators_remove'),
      { projectId: 'p3', userId: 'u2' },
      READ_WRITE,
    );
    expect(parse(remove).error.status).toBe(403);
  });
});

describe('MCP env var template tools', () => {
  it('lists and gets with read, creates and updates with write, deletes only with mcp:delete', () => {
    const { factory } = setup();
    const read = factory.toolNamesFor(READ);
    expect(read).toEqual(
      expect.arrayContaining([
        'env_var_templates_list',
        'env_var_templates_get',
      ]),
    );
    for (const write of [
      'env_var_templates_create',
      'env_var_templates_update',
    ]) {
      expect(read).not.toContain(write);
      expect(factory.toolNamesFor(READ_WRITE)).toContain(write);
    }
    expect(factory.toolNamesFor(READ_WRITE)).not.toContain(
      'env_var_templates_delete',
    );
    expect(factory.toolNamesFor(READ_WRITE_DELETE)).toContain(
      'env_var_templates_delete',
    );
  });

  it('only gets a template the user owns', async () => {
    const { factory, envVarTemplates, tool } = setup();
    const mine: any = await factory.run(
      tool('env_var_templates_get'),
      { envVarTemplateId: 'e1' },
      READ,
    );
    expect(mine.structuredContent).toMatchObject({ id: 'e1', name: 'Keys' });

    const someoneElses: any = await factory.run(
      tool('env_var_templates_get'),
      { envVarTemplateId: 'e2' },
      READ,
    );
    expect(parse(someoneElses).error.status).toBe(404);
    expect(envVarTemplates.findOne).toHaveBeenCalledWith('e2', 'u1');
  });

  const AGENT_TYPE_UUID = '2f1e7b8e-6c1a-4e4f-9d37-0e6f3c1b2a33';

  it('refuses secrets in the call, saves nothing, and keeps them out of the audit log (#1078)', async () => {
    const { factory, envVarTemplates, audit, tool } = setup();
    const result: any = await factory.run(
      tool('env_var_templates_create'),
      {
        name: 'Keys',
        agentTypeId: AGENT_TYPE_UUID,
        variables: {
          TTS_SPEED: '1.1',
          OPENAI_API_KEY: 'sk-super-secret',
          DATABASE_URL: 'postgres://u:p@host/db',
        },
      },
      READ_WRITE,
    );
    const { error } = parse(result);
    expect(error.status).toBe(400);
    // Only the secrets are named; the non-secret setting could stay inline.
    expect(error.message).toContain('OPENAI_API_KEY, DATABASE_URL are secrets');
    expect(error.message).not.toContain('TTS_SPEED');
    expect(envVarTemplates.create).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('sk-super-secret');

    // DATABASE_URL's key alone would not match the generic secret-key
    // redaction, even though its value is one; the whole variables object
    // is redacted wholesale instead.
    const entry = (audit.record.mock.calls[0] as any[])[0];
    const summary = summarizeToolArgs(entry.args);
    expect(summary.variables).toBe('[redacted]');
    expect(JSON.stringify(summary)).not.toContain('sk-super-secret');
    expect(JSON.stringify(summary)).not.toContain('postgres://u:p@host/db');
  });

  it('creates with non-secret settings and hands back a link for the missing secrets (#1078)', async () => {
    const { factory, envVarTemplates, secretRequests, tool } = setup();
    const result: any = await factory.run(
      tool('env_var_templates_create'),
      { name: 'Keys', agentTypeId: AGENT_TYPE_UUID, variables: { TTS_SPEED: '1.1' } },
      READ_WRITE,
    );
    expect(result.isError).toBeFalsy();
    const [userId, dto] = envVarTemplates.create.mock.calls[0] as any[];
    expect(userId).toBe('u1');
    expect(dto).toBeInstanceOf(CreateEnvVarTemplateDto);
    expect(dto.variables).toEqual({ TTS_SPEED: '1.1' });
    expect(secretRequests.issueForTemplate).toHaveBeenCalledWith('u1', 'e2', ['OPENAI_API_KEY']);
    expect(result.structuredContent).toMatchObject({
      missingSecrets: ['OPENAI_API_KEY'],
      secretRequest: {
        url: 'https://app.stella.example/secrets/tok-one-time',
        keys: ['OPENAI_API_KEY'],
      },
    });

    // No variables at all is fine: every secret then comes through the link.
    const bare: any = await factory.run(
      tool('env_var_templates_create'),
      { name: 'Keys', agentTypeId: AGENT_TYPE_UUID },
      READ_WRITE,
    );
    expect(bare.isError).toBeFalsy();
  });

  it('rejects input the REST DTO would reject', async () => {
    const { factory, envVarTemplates, tool } = setup();
    const bad: any = await factory.run(
      tool('env_var_templates_create'),
      { name: 'Keys', agentTypeId: 'not-a-uuid', variables: {} },
      READ_WRITE,
    );
    expect(parse(bad).error.status).toBe(400);
    expect(parse(bad).error.message).toContain('agentTypeId');
    expect(envVarTemplates.create).not.toHaveBeenCalled();
  });

  it('refuses secrets on update with a link for exactly those keys (#1078)', async () => {
    const { factory, envVarTemplates, secretRequests, tool } = setup();
    const result: any = await factory.run(
      tool('env_var_templates_update'),
      { envVarTemplateId: 'e1', variables: { OPENAI_API_KEY: 'sk-new', LANGUAGE: 'de' } },
      READ_WRITE,
    );
    const { error } = parse(result);
    expect(error.status).toBe(400);
    expect(error.secretRequest).toMatchObject({ keys: ['OPENAI_API_KEY'] });
    expect(secretRequests.issueForTemplate).toHaveBeenCalledWith('u1', 'e1', ['OPENAI_API_KEY']);
    expect(envVarTemplates.update).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('sk-new');
  });

  it('reports the secrets a template still lacks, and an open link without its url', async () => {
    const { factory, secretRequests, tool } = setup();
    secretRequests.pendingForTemplate.mockResolvedValueOnce({
      secretRequestId: 'sr1',
      keys: ['OPENAI_API_KEY'],
      expiresAt: new Date('2026-12-06T12:10:00Z'),
    } as any);
    const result: any = await factory.run(
      tool('env_var_templates_get'),
      { envVarTemplateId: 'e1' },
      READ,
    );
    expect(result.structuredContent).toMatchObject({
      missingSecrets: ['OPENAI_API_KEY'],
      pendingSecretRequest: { secretRequestId: 'sr1', keys: ['OPENAI_API_KEY'] },
    });
    expect(JSON.stringify(result)).not.toContain('tok-one-time');
  });

  it('updates only the given fields of a template the user owns', async () => {
    const { factory, envVarTemplates, tool } = setup();
    await factory.run(
      tool('env_var_templates_update'),
      { envVarTemplateId: 'e1', name: 'Renamed', removeKeys: ['TTS_SPEED'] },
      READ_WRITE,
    );
    const [id, userId, dto] = envVarTemplates.update.mock.calls[0] as any[];
    expect([id, userId]).toEqual(['e1', 'u1']);
    expect(dto).toBeInstanceOf(UpdateEnvVarTemplateDto);
    expect(dto.name).toBe('Renamed');
    expect(dto.removeKeys).toEqual(['TTS_SPEED']);
    // agentTypeId isn't on the update DTO: a template's type is immutable.
    expect(dto.agentTypeId).toBeUndefined();

    const someoneElses: any = await factory.run(
      tool('env_var_templates_update'),
      { envVarTemplateId: 'e2', name: 'Renamed' },
      READ_WRITE,
    );
    expect(parse(someoneElses).error.status).toBe(404);
  });
});

describe('MCP secret request tools (#1078)', () => {
  it('asks for secrets with write and checks them with read', () => {
    const { factory } = setup();
    expect(factory.toolNamesFor(READ)).toContain('secret_requests_get');
    expect(factory.toolNamesFor(READ)).not.toContain('secret_requests_create');
    expect(factory.toolNamesFor(READ_WRITE)).toContain('secret_requests_create');
  });

  it('issues a link for exactly one target', async () => {
    const { factory, secretRequests, tool } = setup();
    const both: any = await factory.run(
      tool('secret_requests_create'),
      { envVarTemplateId: 'e1', connectorId: 'c1' },
      READ_WRITE,
    );
    expect(parse(both).error.status).toBe(400);

    const template: any = await factory.run(
      tool('secret_requests_create'),
      { envVarTemplateId: 'e1', keys: ['OPENAI_API_KEY'] },
      READ_WRITE,
    );
    expect(secretRequests.issueForTemplate).toHaveBeenCalledWith('u1', 'e1', ['OPENAI_API_KEY']);
    expect(template.structuredContent).toMatchObject({
      secretRequestId: 'sr1',
      url: 'https://app.stella.example/secrets/tok-one-time',
    });

    const connector: any = await factory.run(
      tool('secret_requests_create'),
      { connectorId: 'c1' },
      READ_WRITE,
    );
    expect(secretRequests.issueForConnector).toHaveBeenCalledWith('u1', 'c1');
    expect(connector.structuredContent.keys).toEqual(['token']);
  });

  it('issues a deploy override for an agent type, which needs keys', async () => {
    const { factory, secretRequests, tool } = setup();
    const result: any = await factory.run(
      tool('secret_requests_create'),
      { agentTypeId: 'at1', keys: ['DEEPGRAM_API_KEY'] },
      READ_WRITE,
    );
    expect(secretRequests.issueForDeploy).toHaveBeenCalledWith('u1', 'at1', ['DEEPGRAM_API_KEY']);
    expect(result.structuredContent).toMatchObject({ secretRequestId: 'sr1', keys: ['DEEPGRAM_API_KEY'] });
  });

  it('deploys with a filled override for that one deploy, without its values in the call', async () => {
    const { factory, agents, secretRequests, tool } = setup();
    const result: any = await factory.run(
      tool('agents_deploy'),
      { sessionId: 's1', name: 'Grace', secretRequestId: 'sr-deploy' },
      READ_WRITE,
    );
    expect(result.isError).toBeFalsy();
    // No agentTypeId given: the override is checked against the default type.
    expect(secretRequests.claimDeployOverride).toHaveBeenCalledWith('sr-deploy', 'u1', 'at1');
    const dto = (agents.create.mock.calls[0] as any[])[1];
    expect(dto).toBeInstanceOf(CreateAgentDto);
    expect(dto.envVars).toEqual({ DEEPGRAM_API_KEY: 'dg-override' });
    expect(secretRequests.finishDeployOverride).toHaveBeenCalledWith('sr-deploy', expect.any(String));
    expect(JSON.stringify(result)).not.toContain('dg-override');
  });

  it('takes envVars and an override together, but not both setting one key', async () => {
    const { factory, agents, secretRequests, tool } = setup();
    const both: any = await factory.run(
      tool('agents_deploy'),
      { sessionId: 's1', name: 'Grace', envVars: { TTS_VOICE: 'alba' }, secretRequestId: 'sr-deploy' },
      READ_WRITE,
    );
    expect(parse(both).error.status).toBe(400);
    expect(parse(both).error.message).toContain('TTS_VOICE is set both in envVars and in deploy override');
    // Refused before the claim: the override is still there for the next try.
    expect(secretRequests.claimDeployOverride).not.toHaveBeenCalled();
    expect(agents.create).not.toHaveBeenCalled();

    const ok: any = await factory.run(
      tool('agents_deploy'),
      { sessionId: 's1', name: 'Grace', envVars: { STELLA_LANGUAGE: 'de' }, secretRequestId: 'sr-deploy' },
      READ_WRITE,
    );
    expect(ok.isError).toBeFalsy();
    const dto = (agents.create.mock.calls[0] as any[])[1];
    expect(dto.envVars).toEqual({ STELLA_LANGUAGE: 'de', DEEPGRAM_API_KEY: 'dg-override' });
  });

  it('reports a deploy as done when recording its override fails afterwards', async () => {
    const { factory, secretRequests, tool } = setup();
    secretRequests.finishDeployOverride.mockRejectedValueOnce(new Error('db down') as never);
    const result: any = await factory.run(
      tool('agents_deploy'),
      { sessionId: 's1', name: 'Grace', secretRequestId: 'sr-deploy' },
      READ_WRITE,
    );
    expect(result.isError).toBeFalsy();
  });

  it('keeps the secret request id in the audit log, which holds no value', () => {
    expect(summarizeToolArgs({ secretRequestId: 'sr-deploy', token: 't', webhookSecret: 's' })).toEqual({
      secretRequestId: 'sr-deploy',
      token: '[redacted]',
      webhookSecret: '[redacted]',
    });
  });

  it('refuses a deploy with an override not filled in, and releases one a failed deploy claimed', async () => {
    const { factory, agents, secretRequests, tool } = setup();
    const unfilled: any = await factory.run(
      tool('agents_deploy'),
      { sessionId: 's1', name: 'Grace', secretRequestId: 'sr-pending' },
      READ_WRITE,
    );
    expect(parse(unfilled).error.status).toBe(400);
    expect(agents.create).not.toHaveBeenCalled();

    agents.create.mockRejectedValueOnce(new BadRequestException('OPENAI_API_KEY is required') as never);
    const failed: any = await factory.run(
      tool('agents_deploy'),
      { sessionId: 's1', name: 'Grace', secretRequestId: 'sr-deploy' },
      READ_WRITE,
    );
    expect(parse(failed).error.status).toBe(400);
    expect(secretRequests.releaseDeployOverride).toHaveBeenCalledWith('sr-deploy');
    expect(secretRequests.finishDeployOverride).not.toHaveBeenCalled();
  });

  it("reports a request's state and key names, never a value, to its owner only", async () => {
    const { factory, tool } = setup();
    const mine: any = await factory.run(
      tool('secret_requests_get'),
      { secretRequestId: 'sr1' },
      READ,
    );
    expect(mine.structuredContent).toMatchObject({ state: 'filled', keysSet: ['OPENAI_API_KEY'] });
    expect(JSON.stringify(mine)).not.toContain('tok-one-time');
    const other: any = await factory.run(
      tool('secret_requests_get'),
      { secretRequestId: 'sr2' },
      READ,
    );
    expect(parse(other).error.status).toBe(404);
  });
});

describe('MCP duplicate tools', () => {
  const DUPLICATE_TOOLS = [
    'personas_duplicate',
    'plan_templates_duplicate',
    'agent_configurations_duplicate',
    'env_var_templates_duplicate',
  ];

  it('offers every duplicate tool only with write, never with read alone', () => {
    const { factory } = setup();
    const read = factory.toolNamesFor(READ);
    const readWrite = factory.toolNamesFor(READ_WRITE);
    for (const name of DUPLICATE_TOOLS) {
      expect(read).not.toContain(name);
      expect(readWrite).toContain(name);
    }
  });

  it('copies a persona (including a system default) and returns it as personas_get would', async () => {
    const { factory, personas, tool } = setup();
    const result: any = await factory.run(
      tool('personas_duplicate'),
      { personaId: 'pe1' },
      READ_WRITE,
    );
    expect(result.isError).toBeFalsy();
    expect(personas.duplicate).toHaveBeenCalledWith('pe1', 'u1');
    // personas_duplicate re-fetches through findOne, same as personas_create.
    expect(personas.findOne).toHaveBeenCalledWith('pe1-copy', 'u1');

    const missing: any = await factory.run(
      tool('personas_duplicate'),
      { personaId: 'missing' },
      READ_WRITE,
    );
    expect(parse(missing).error.status).toBe(404);
  });

  it('copies a plan template and returns it as plan_templates_get would', async () => {
    const { factory, plans, tool } = setup();
    await factory.run(
      tool('plan_templates_duplicate'),
      { planId: 'pl1' },
      READ_WRITE,
    );
    expect(plans.duplicate).toHaveBeenCalledWith('pl1', 'u1');
    expect(plans.findOne).toHaveBeenCalledWith('pl1-copy', 'u1');
  });

  it('copies an agent configuration and returns it as agent_configurations_get would', async () => {
    const { factory, configurations, tool } = setup();
    await factory.run(
      tool('agent_configurations_duplicate'),
      { agentConfigurationId: 'c1' },
      READ_WRITE,
    );
    expect(configurations.duplicate).toHaveBeenCalledWith('c1', 'u1');
    expect(configurations.findOne).toHaveBeenCalledWith('c1-copy', 'u1');
  });

  it('copies an env var template without re-entering its values', async () => {
    const { factory, envVarTemplates, tool } = setup();
    const result: any = await factory.run(
      tool('env_var_templates_duplicate'),
      { envVarTemplateId: 'e1' },
      READ_WRITE,
    );
    expect(envVarTemplates.duplicate).toHaveBeenCalledWith('e1', 'u1');
    // env_var_templates_duplicate re-fetches through findOne, same as the others.
    expect(envVarTemplates.findOne).toHaveBeenCalledWith('e1-copy', 'u1');
    expect(result.structuredContent).toMatchObject({ id: 'e1-copy' });
    // Never asked for, and the service response holds no raw values anyway.
    expect(JSON.stringify(result)).not.toContain('variables');
  });
});

describe('MCP plan generator tool', () => {
  it('is write-only and saves nothing itself', () => {
    const { factory } = setup();
    expect(factory.toolNamesFor(READ)).not.toContain('plan_templates_generate');
    expect(factory.toolNamesFor(READ_WRITE)).toContain(
      'plan_templates_generate',
    );
  });

  it('validates the prompt through the REST DTO and returns the generator result as is', async () => {
    const { factory, planGenerator, tool } = setup();
    const result: any = await factory.run(
      tool('plan_templates_generate'),
      { prompt: 'A daily walk check-in', context: 'For an elderly user' },
      READ_WRITE,
    );
    expect(result.isError).toBeFalsy();
    const dto = planGenerator.generate.mock.calls[0][0];
    expect(dto).toBeInstanceOf(GeneratePlanTemplateDto);
    expect(dto.prompt).toBe('A daily walk check-in');
    expect(dto.context).toBe('For an elderly user');
    expect(result.structuredContent).toEqual({
      content: { states: [{ id: 'generated-state' }] },
      suggestedName: 'Walk check-in',
      suggestedDescription: 'A short daily walk check-in.',
    });
  });

  it('refuses a prompt over 5000 characters', async () => {
    const { factory, planGenerator, tool } = setup();
    const result: any = await factory.run(
      tool('plan_templates_generate'),
      { prompt: 'x'.repeat(5001) },
      READ_WRITE,
    );
    expect(result.isError).toBe(true);
    expect(planGenerator.generate).not.toHaveBeenCalled();
  });
});

describe('MCP agent upload tools', () => {
  it('lists only read tools to a read-only token, and every tool to read/write', () => {
    const { factory } = setup();
    const read = factory.toolNamesFor(READ);
    expect(read).toEqual(
      expect.arrayContaining([
        'agent_uploads_list',
        'agent_uploads_build_status',
        'agent_uploads_build_history',
        'agent_uploads_shares_get',
      ]),
    );
    for (const write of [
      'agent_uploads_create',
      'agent_uploads_build',
      'agent_uploads_shares_update',
    ]) {
      expect(read).not.toContain(write);
      expect(factory.toolNamesFor(READ_WRITE)).toContain(write);
    }
  });

  // Package validation, slug replacement, ownership and sharing rules are all
  // AgentUploadService's own logic, covered by agent-upload.service.spec.ts.
  // These just check each tool reaches the service with the right arguments
  // and passes its result (or its rejection) straight through.

  it('packs files into a zip and passes the buffer and caller to the service', async () => {
    const { factory, agentUploadService, tool } = setup();
    const result: any = await factory.run(
      tool('agent_uploads_create'),
      {
        files: [
          {
            path: 'agent.yaml',
            content: 'metadata:\n  slug: new-agent\n  version: 1.0.0\n',
          },
          { path: 'main.py', content: 'print("hi")' },
        ],
      },
      READ_WRITE,
    );
    expect(result.isError).toBeFalsy();
    const [buffer, userId] = agentUploadService.createFromPackage.mock.calls[0];
    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(userId).toBe('u1');
    expect(result.structuredContent).toMatchObject({
      id: 'at-new',
      slug: 'new-agent',
    });
  });

  it("lists the caller's own uploads, as the service returns them", async () => {
    const { factory, agentUploadService, tool } = setup();
    const result: any = await factory.run(tool('agent_uploads_list'), {}, READ);
    expect(agentUploadService.getMyAgents).toHaveBeenCalledWith('u1');
    expect(result.structuredContent.items[0]).toMatchObject({
      id: 'at-mine',
      slug: 'my-agent',
    });
  });

  it('build: passes the caller and admin flag through, and surfaces a refusal', async () => {
    const { factory, agentUploadService, tool } = setup();
    const ADMIN = { ...USER, userId: 'admin-1', isSystemAdmin: true };
    const ADMIN_RW: McpAuthContext = {
      user: ADMIN,
      tokenId: 't2',
      scopes: ['mcp:read', 'mcp:write'],
    };

    const owned: any = await factory.run(
      tool('agent_uploads_build'),
      { agentTypeId: 'at-mine' },
      READ_WRITE,
    );
    expect(owned.isError).toBeFalsy();
    expect(agentUploadService.triggerBuild).toHaveBeenCalledWith(
      'at-mine',
      'u1',
      false,
    );

    const notOwned: any = await factory.run(
      tool('agent_uploads_build'),
      { agentTypeId: 'at-other' },
      READ_WRITE,
    );
    expect(notOwned.isError).toBe(true);

    const asAdmin: any = await factory.run(
      tool('agent_uploads_build'),
      { agentTypeId: 'at-other' },
      ADMIN_RW,
    );
    expect(asAdmin.isError).toBeFalsy();
    expect(agentUploadService.triggerBuild).toHaveBeenCalledWith(
      'at-other',
      'admin-1',
      true,
    );
  });

  it('build_status wraps the service result as { build }', async () => {
    const { factory, agentUploadService, tool } = setup();
    const result: any = await factory.run(
      tool('agent_uploads_build_status'),
      { agentTypeId: 'at-mine' },
      READ,
    );
    expect(agentUploadService.getBuildStatus).toHaveBeenCalledWith(
      'at-mine',
      'u1',
      false,
    );
    expect(result.structuredContent.build).toMatchObject({
      status: 'success',
      buildOutput: 'built ok',
    });

    agentUploadService.getBuildStatus.mockResolvedValueOnce(null);
    const never: any = await factory.run(
      tool('agent_uploads_build_status'),
      { agentTypeId: 'at-mine' },
      READ,
    );
    expect(never.structuredContent).toEqual({ build: null });
  });

  it('build_history surfaces a refusal from the service', async () => {
    const { factory, tool } = setup();
    const result: any = await factory.run(
      tool('agent_uploads_build_history'),
      { agentTypeId: 'at-other' },
      READ,
    );
    expect(result.isError).toBe(true);
  });

  it('shares: get and update pass through, and surface a refusal', async () => {
    const { factory, agentUploadService, tool } = setup();

    const owner: any = await factory.run(
      tool('agent_uploads_shares_get'),
      { agentTypeId: 'at-mine' },
      READ,
    );
    expect(owner.isError).toBeFalsy();
    expect(owner.structuredContent).toMatchObject({ projectIds: ['p1'] });

    const refused: any = await factory.run(
      tool('agent_uploads_shares_get'),
      { agentTypeId: 'at-other' },
      READ,
    );
    expect(refused.isError).toBe(true);

    const updated: any = await factory.run(
      tool('agent_uploads_shares_update'),
      {
        agentTypeId: 'at-mine',
        projectIds: ['7b0e7b8e-6c1a-4e4f-9d37-0e6f3c1b2a11'],
      },
      READ_WRITE,
    );
    expect(updated.isError).toBeFalsy();
    expect(agentUploadService.updateShares).toHaveBeenCalledWith(
      'at-mine',
      'u1',
      ['7b0e7b8e-6c1a-4e4f-9d37-0e6f3c1b2a11'],
    );
  });
});

describe('MCP inbox tools', () => {
  it('shows list and unread-count tools to a read-only token, and mark-read only with write', () => {
    const { factory } = setup();
    const read = factory.toolNamesFor(READ);
    expect(read).toEqual(
      expect.arrayContaining([
        'user_messages_list',
        'user_messages_unread_count_get',
      ]),
    );
    expect(read).not.toContain('user_messages_mark_read');
    expect(factory.toolNamesFor(READ_WRITE)).toContain(
      'user_messages_mark_read',
    );
    expect(
      read.some((n) => n.startsWith('user_messages') && n.includes('delete')),
    ).toBe(false);
  });

  it("lists the caller's own inbox messages, paginated", async () => {
    const { factory, userMessages, tool } = setup();
    const result: any = await factory.run(
      tool('user_messages_list'),
      { page: 2, limit: 10 },
      READ,
    );
    const [userId, dto] = userMessages.getMessages.mock.calls[0] as any[];
    expect(userId).toBe('u1');
    expect(dto).toBeInstanceOf(QueryMessagesDto);
    expect(dto.page).toBe(2);
    expect(dto.limit).toBe(10);
    expect(result.structuredContent).toMatchObject({
      total: 1,
      page: 2,
      limit: 10,
      messages: [expect.objectContaining({ id: 'msg1', read: false })],
    });
  });

  it('gets the unread count for the caller', async () => {
    const { factory, userMessages, tool } = setup();
    const result: any = await factory.run(
      tool('user_messages_unread_count_get'),
      {},
      READ,
    );
    expect(userMessages.getUnreadCount).toHaveBeenCalledWith('u1');
    expect(result.structuredContent).toEqual({ count: 1 });
  });

  it('marks a message read only for its own owner', async () => {
    const { factory, userMessages, tool } = setup();
    const ok: any = await factory.run(
      tool('user_messages_mark_read'),
      { messageId: 'msg1' },
      READ_WRITE,
    );
    expect(userMessages.markAsRead).toHaveBeenCalledWith('u1', 'msg1');
    expect(ok.structuredContent).toMatchObject({ id: 'msg1', read: true });

    const refused: any = await factory.run(
      tool('user_messages_mark_read'),
      { messageId: 'msg-other' },
      READ_WRITE,
    );
    expect(refused.isError).toBe(true);

    const missing: any = await factory.run(
      tool('user_messages_mark_read'),
      { messageId: 'missing' },
      READ_WRITE,
    );
    expect(parse(missing).error.status).toBe(404);
  });
});

describe('MCP delete tools (each follows its REST route, #236)', () => {
  const ADMIN = { ...USER, userId: 'admin-1', isSystemAdmin: true };
  const ADMIN_RW: McpAuthContext = {
    user: ADMIN,
    tokenId: 't2',
    scopes: ['mcp:read', 'mcp:write', 'mcp:delete'],
  };
  // Deletes that follow their REST route (#236). agents_delete stays
  // system-admin only (#233, Felix 3 Dec) and is tested on its own below.
  const DELETE_TOOLS = [
    'projects_delete',
    'sessions_delete',
    'agent_configurations_delete',
    'personas_delete',
    'plan_templates_delete',
    'env_var_templates_delete',
    'agent_uploads_delete',
  ];

  it('are listed to every user with mcp:delete, never with mcp:read or mcp:write alone', () => {
    const { factory, tool } = setup();
    const read = factory.toolNamesFor(READ);
    const readWrite = factory.toolNamesFor(READ_WRITE);
    const readWriteDelete = factory.toolNamesFor(READ_WRITE_DELETE);
    for (const name of DELETE_TOOLS) {
      expect(read).not.toContain(name);
      expect(readWrite).not.toContain(name);
      expect(readWriteDelete).toContain(name);
      expect(tool(name).systemAdminOnly).toBeFalsy();
      expect(tool(name).annotations.destructiveHint).toBe(true);
    }
  });

  it('delete a session only in a project of the caller, an admin included, as REST does', async () => {
    const { factory, tool, sessions, audit } = setup();
    for (const auth of [READ_WRITE_DELETE, ADMIN_RW]) {
      const other: any = await factory.run(
        tool('sessions_delete'),
        { sessionId: 's2' },
        auth,
      );
      expect(parse(other).error.status).toBe(404);
    }
    expect(sessions.delete).not.toHaveBeenCalled();
    const own: any = await factory.run(
      tool('sessions_delete'),
      { sessionId: 's1' },
      READ_WRITE_DELETE,
    );
    expect(own.isError).toBeFalsy();
    expect(sessions.delete).toHaveBeenCalledWith('s1');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ tool: 'sessions_delete', success: false }),
    );
  });

  it('delete a project only as its owner or a system admin, narrower than REST on purpose', async () => {
    const { factory, tool, projects } = setup();
    const COLLABORATOR_RW: McpAuthContext = {
      ...READ_WRITE_DELETE,
      user: {
        ...USER,
        projectIds: ['p1', 'p3'],
        projectRoles: { p1: 'OWNER', p3: 'MEMBER' },
      } as any,
    };
    const collaborator: any = await factory.run(
      tool('projects_delete'),
      { projectId: 'p3' },
      COLLABORATOR_RW,
    );
    expect(parse(collaborator).error.status).toBe(403);
    const stranger: any = await factory.run(
      tool('projects_delete'),
      { projectId: 'p2' },
      READ_WRITE_DELETE,
    );
    expect(parse(stranger).error.status).toBe(404);
    expect(projects.remove).not.toHaveBeenCalled();
    await factory.run(tool('projects_delete'), { projectId: 'p1' }, READ_WRITE_DELETE);
    expect(projects.remove).toHaveBeenCalledWith('p1');
    await factory.run(tool('projects_delete'), { projectId: 'p2' }, ADMIN_RW);
    expect(projects.remove).toHaveBeenCalledWith('p2');
  });

  it('pass the caller, not admin rights, to the owned-row deletes', async () => {
    const { factory, tool, personas, plans, configurations, envVarTemplates } =
      setup();
    await factory.run(tool('personas_delete'), { personaId: 'pe1' }, READ_WRITE_DELETE);
    await factory.run(tool('plan_templates_delete'), { planId: 'pl1' }, READ_WRITE_DELETE);
    await factory.run(
      tool('agent_configurations_delete'),
      { agentConfigurationId: 'c1' },
      READ_WRITE_DELETE,
    );
    await factory.run(
      tool('env_var_templates_delete'),
      { envVarTemplateId: 'e1' },
      READ_WRITE_DELETE,
    );
    expect(personas.remove).toHaveBeenCalledWith('pe1', 'u1');
    expect(plans.remove).toHaveBeenCalledWith('pl1', 'u1');
    expect(configurations.remove).toHaveBeenCalledWith('c1', 'u1');
    expect(envVarTemplates.remove).toHaveBeenCalledWith('e1', 'u1');
  });

  it('delete an uploaded agent as its owner, without admin rights', async () => {
    const { factory, tool, agentUploadService } = setup();
    await factory.run(
      tool('agent_uploads_delete'),
      { agentTypeId: 'at-mine' },
      READ_WRITE_DELETE,
    );
    expect(agentUploadService.deleteAgent).toHaveBeenCalledWith(
      'at-mine',
      'u1',
      false,
    );
  });

  it('delete a project, as the admin', async () => {
    const { factory, tool, projects } = setup();
    const result: any = await factory.run(
      tool('projects_delete'),
      { projectId: 'p1' },
      ADMIN_RW,
    );
    expect(projects.remove).toHaveBeenCalledWith('p1');
    expect(result.structuredContent).toEqual({
      message: 'Project deleted successfully',
    });
  });

  it('delete a session in a project the admin is a member of', async () => {
    const { factory, tool, sessions } = setup();
    const result: any = await factory.run(
      tool('sessions_delete'),
      { sessionId: 's1' },
      ADMIN_RW,
    );
    expect(sessions.delete).toHaveBeenCalledWith('s1');
    expect(result.structuredContent).toEqual({
      message: 'Session deleted successfully',
    });
  });

  it("delete an agent configuration, scoped to the admin's own (no admin override on the service)", async () => {
    const { factory, tool, configurations } = setup();
    const result: any = await factory.run(
      tool('agent_configurations_delete'),
      { agentConfigurationId: 'c1' },
      ADMIN_RW,
    );
    expect(configurations.remove).toHaveBeenCalledWith('c1', 'admin-1');
    expect(result.structuredContent).toEqual({
      message: 'Agent configuration deleted successfully',
    });
  });

  it("delete a persona, scoped to the admin's own (no admin override on the service)", async () => {
    const { factory, tool, personas } = setup();
    const result: any = await factory.run(
      tool('personas_delete'),
      { personaId: 'pe1' },
      ADMIN_RW,
    );
    expect(personas.remove).toHaveBeenCalledWith('pe1', 'admin-1');
    expect(result.structuredContent).toEqual({
      message: 'Persona deleted successfully',
    });
  });

  it("delete a plan template, scoped to the admin's own (no admin override on the service)", async () => {
    const { factory, tool, plans } = setup();
    const result: any = await factory.run(
      tool('plan_templates_delete'),
      { planId: 'pl1' },
      ADMIN_RW,
    );
    expect(plans.remove).toHaveBeenCalledWith('pl1', 'admin-1');
    expect(result.structuredContent).toEqual({
      message: 'Plan template deleted successfully',
    });
  });

  it("delete an env var template, scoped to the admin's own (no admin override on the service)", async () => {
    const { factory, tool, envVarTemplates } = setup();
    const result: any = await factory.run(
      tool('env_var_templates_delete'),
      { envVarTemplateId: 'e1' },
      ADMIN_RW,
    );
    expect(envVarTemplates.remove).toHaveBeenCalledWith('e1', 'admin-1');
    expect(result.structuredContent).toEqual({
      message: 'Environment variable template deleted successfully',
    });
  });

  it("delete any user's uploaded agent, as the admin (AgentUploadService already bypasses ownership)", async () => {
    const { factory, tool, agentUploadService } = setup();
    const result: any = await factory.run(
      tool('agent_uploads_delete'),
      { agentTypeId: 'at-other' },
      ADMIN_RW,
    );
    expect(agentUploadService.deleteAgent).toHaveBeenCalledWith(
      'at-other',
      'admin-1',
      true,
    );
    expect(result.structuredContent).toEqual({
      success: true,
      stoppedAgents: 0,
    });
  });
});

describe('MCP admin tools (system admins only)', () => {
  const ADMIN = { ...USER, userId: 'admin-1', isSystemAdmin: true };
  const ADMIN_READ: McpAuthContext = {
    user: ADMIN,
    tokenId: 't2',
    scopes: ['mcp:read'],
  };
  const ADMIN_RW: McpAuthContext = {
    user: ADMIN,
    tokenId: 't2',
    scopes: ['mcp:read', 'mcp:write'],
  };
  const ADMIN_TOOLS = [
    'admin_dashboard_get',
    'admin_users_list',
    'admin_users_verify',
    'admin_users_set_admin',
    'admin_capacity_get',
    'admin_capacity_record',
  ];

  it('lists them only to a system admin, each with its scope', () => {
    const { factory } = setup();
    const readWrite = factory.toolNamesFor(READ_WRITE);
    const adminRead = factory.toolNamesFor(ADMIN_READ);
    const adminRW = factory.toolNamesFor(ADMIN_RW);
    for (const name of ADMIN_TOOLS) expect(readWrite).not.toContain(name);
    expect(adminRead).toEqual(
      expect.arrayContaining([
        'admin_dashboard_get',
        'admin_users_list',
        'admin_capacity_get',
      ]),
    );
    expect(adminRead).not.toEqual(
      expect.arrayContaining([
        'admin_users_verify',
        'admin_users_set_admin',
        'admin_capacity_record',
      ]),
    );
    expect(adminRW).toEqual(expect.arrayContaining(ADMIN_TOOLS));
  });

  it('refuses a non-admin who calls them by name, and records it', async () => {
    const { factory, tool, audit } = setup();
    const result: any = await factory.run(
      tool('admin_dashboard_get'),
      {},
      READ_WRITE,
    );
    expect(result.isError).toBe(true);
    expect(parse(result).error.status).toBe(403);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: 'admin_dashboard_get',
        success: false,
        errorCode: 'not_system_admin',
      }),
    );
  });

  it('reads the dashboard snapshot', async () => {
    const { factory, tool, admin } = setup();
    const result: any = await factory.run(
      tool('admin_dashboard_get'),
      {},
      ADMIN_READ,
    );
    expect(admin.getDashboardMetrics).toHaveBeenCalled();
    expect(result.structuredContent).toMatchObject({
      activeSessions: 1,
      totalAgents: 2,
    });
  });

  it('lists users, paged', async () => {
    const { factory, tool, admin } = setup();
    const result: any = await factory.run(
      tool('admin_users_list'),
      { page: 2, limit: 10 },
      ADMIN_READ,
    );
    expect(admin.listUsers).toHaveBeenCalledWith(2, 10);
    expect(result.structuredContent).toMatchObject({ total: 1, totalPages: 1 });
  });

  it('verifies a user and sets their admin status', async () => {
    const { factory, tool, admin } = setup();
    await factory.run(tool('admin_users_verify'), { userId: 'u2' }, ADMIN_RW);
    expect(admin.verifyUser).toHaveBeenCalledWith('u2');

    const result: any = await factory.run(
      tool('admin_users_set_admin'),
      { userId: 'u2', isAdmin: true },
      ADMIN_RW,
    );
    expect(admin.toggleAdminStatus).toHaveBeenCalledWith('u2', true);
    expect(result.structuredContent).toMatchObject({ isSystemAdmin: true });

    const missing: any = await factory.run(
      tool('admin_users_verify'),
      { userId: 'missing' },
      ADMIN_RW,
    );
    expect(parse(missing).error.status).toBe(404);
  });

  it('reads and records measured capacity', async () => {
    const { factory, tool, capacity } = setup();
    const got: any = await factory.run(
      tool('admin_capacity_get'),
      {},
      ADMIN_READ,
    );
    expect(capacity.latest).toHaveBeenCalled();
    expect(got.structuredContent).toMatchObject({
      items: [{ gpuName: 'H100', maxSessions: 40 }],
    });

    const recorded: any = await factory.run(
      tool('admin_capacity_record'),
      {
        measuredAt: '2026-11-20T00:00:00.000Z',
        gpuName: 'H100',
        environment: 'production',
        maxSessions: 42,
        limitedBy: [],
        reachedTopLevel: true,
        durationSeconds: 600,
        criteria: { maxLatencyMs: 800 },
        levels: [{ sessions: 42, passed: true }],
      },
      ADMIN_RW,
    );
    expect(capacity.record).toHaveBeenCalledWith(
      expect.objectContaining({ gpuName: 'H100', maxSessions: 42 }),
    );
    expect(recorded.structuredContent).toMatchObject({
      id: 'cap2',
      maxSessions: 42,
    });
  });
});

describe('MCP connector call tools (#234)', () => {
  it('lists the call with write only and the call log with read', () => {
    const { factory, tool } = setup();
    expect(factory.toolNamesFor(READ)).not.toContain('connector_tools_call');
    expect(factory.toolNamesFor(READ_WRITE)).toContain('connector_tools_call');
    expect(factory.toolNamesFor(READ)).toContain('connector_calls_list');
    expect(tool('connector_tools_call').annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
    });
  });

  it("calls a tool as the caller, through the REST DTO, and audits the call", async () => {
    const { factory, tool, connectors, audit } = setup();
    const result: any = await factory.run(
      tool('connector_tools_call'),
      { connectorId: 'c1', tool: 'echo', arguments: { text: 'hello' } },
      READ_WRITE,
    );
    expect(result.isError).toBeFalsy();
    expect(connectors.callTool).toHaveBeenCalledWith('c1', 'u1', 'echo', {
      text: 'hello',
    });
    expect(result.structuredContent).toMatchObject({ ok: true, durationMs: 12 });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ tool: 'connector_tools_call', success: true }),
    );
  });

  it("refuses another user's connector the way the service does", async () => {
    const { factory, tool } = setup();
    const result: any = await factory.run(
      tool('connector_tools_call'),
      { connectorId: 'c-other', tool: 'echo' },
      READ_WRITE,
    );
    expect(parse(result).error.status).toBe(404);
  });

  it('lists recent calls as { items }, passing the limit, with no arguments in them', async () => {
    const { factory, tool, connectors } = setup();
    const result: any = await factory.run(
      tool('connector_calls_list'),
      { connectorId: 'c1', limit: 5 },
      READ,
    );
    expect(connectors.recentCalls).toHaveBeenCalledWith('c1', 'u1', 5);
    expect(result.structuredContent.items[0]).toMatchObject({
      tool: 'echo',
      success: true,
    });
    expect(result.structuredContent.items[0]).not.toHaveProperty('args');
  });
});

describe('MCP delete and clean-up tools (#233)', () => {
  const ADMIN_RW: McpAuthContext = {
    user: { ...USER, userId: 'admin-1', isSystemAdmin: true },
    tokenId: 't2',
    scopes: ['mcp:read', 'mcp:write', 'mcp:delete'],
  };
  const MEMBER_TOOLS = [
    'session_invitations_delete',
    'session_participants_remove',
    'connectors_delete',
    'user_messages_delete',
    'project_invitations_cancel',
    'project_invitations_accept',
    'project_invitations_decline',
  ];

  it('lists the member tools with read/write (deletes only with mcp:delete), marked destructive except accept', () => {
    const { factory, tool } = setup();
    const read = factory.toolNamesFor(READ);
    const readWrite = factory.toolNamesFor(READ_WRITE);
    const readWriteDelete = factory.toolNamesFor(READ_WRITE_DELETE);
    for (const name of MEMBER_TOOLS) {
      expect(read).not.toContain(name);
      expect(readWrite.includes(name)).toBe(!name.endsWith('_delete'));
      expect(readWriteDelete).toContain(name);
      expect(tool(name).annotations.readOnlyHint).toBe(false);
      expect(tool(name).annotations.destructiveHint).toBe(
        name !== 'project_invitations_accept',
      );
    }
  });

  it('keeps agents_delete for system admins: hidden from and refused to anyone else', async () => {
    const { factory, tool, agents, audit } = setup();
    expect(tool('agents_delete').systemAdminOnly).toBe(true);
    expect(factory.toolNamesFor(READ_WRITE_DELETE)).not.toContain('agents_delete');
    const result: any = await factory.run(
      tool('agents_delete'),
      { agentId: 'a1' },
      READ_WRITE_DELETE,
    );
    expect(parse(result).error.status).toBe(403);
    expect(agents.delete).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: 'agents_delete',
        success: false,
        errorCode: 'not_system_admin',
      }),
    );
  });

  it('deletes an agent for good, as the admin, with no project check', async () => {
    const { factory, tool, agents, audit } = setup();
    const result: any = await factory.run(
      tool('agents_delete'),
      { agentId: 'a2' },
      ADMIN_RW,
    );
    expect(result.isError).toBeFalsy();
    expect(agents.delete).toHaveBeenCalledWith('a2');
    expect(agents.remove).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ tool: 'agents_delete', success: true }),
    );
  });

  it('deletes a session invitation only in a project of the caller', async () => {
    const { factory, tool, invitations, audit } = setup();
    const ok: any = await factory.run(
      tool('session_invitations_delete'),
      { invitationId: 'i1' },
      READ_WRITE_DELETE,
    );
    expect(ok.structuredContent).toEqual({ deleted: true, id: 'i1' });
    expect(invitations.delete).toHaveBeenCalledWith('i1');
    const other: any = await factory.run(
      tool('session_invitations_delete'),
      { invitationId: 'i2' },
      READ_WRITE_DELETE,
    );
    expect(parse(other).error.status).toBe(404);
    expect(invitations.delete).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: 'session_invitations_delete',
        success: true,
      }),
    );
  });

  it('removes a participant only in a project of the caller', async () => {
    const { factory, tool, sessions } = setup();
    const ok: any = await factory.run(
      tool('session_participants_remove'),
      { participantId: 'p1' },
      READ_WRITE_DELETE,
    );
    expect(ok.isError).toBeFalsy();
    expect(sessions.removeParticipant).toHaveBeenCalledWith('p1');
    const other: any = await factory.run(
      tool('session_participants_remove'),
      { participantId: 'p2' },
      READ_WRITE_DELETE,
    );
    expect(parse(other).error.status).toBe(404);
    expect(sessions.removeParticipant).toHaveBeenCalledTimes(1);
  });

  it('deletes a connector as its owner, through the service ownership check', async () => {
    const { factory, tool, connectors } = setup();
    const result: any = await factory.run(
      tool('connectors_delete'),
      { connectorId: 'c1' },
      READ_WRITE_DELETE,
    );
    expect(result.structuredContent).toEqual({ deleted: true, id: 'c1' });
    expect(connectors.remove).toHaveBeenCalledWith('c1', 'u1');
  });

  it("deletes the caller's own inbox message and refuses another's", async () => {
    const { factory, tool, userMessages } = setup();
    const ok: any = await factory.run(
      tool('user_messages_delete'),
      { messageId: 'msg1' },
      READ_WRITE_DELETE,
    );
    expect(ok.structuredContent).toEqual({ deleted: true, id: 'msg1' });
    expect(userMessages.deleteMessage).toHaveBeenCalledWith('u1', 'msg1');
    const other: any = await factory.run(
      tool('user_messages_delete'),
      { messageId: 'msg-other' },
      READ_WRITE_DELETE,
    );
    expect(parse(other).error.status).toBe(403);
  });

  it('cancels, accepts and declines a project invitation as the caller', async () => {
    const { factory, tool, projectInvitations } = setup();
    const cancelled: any = await factory.run(
      tool('project_invitations_cancel'),
      { invitationId: 'pi1' },
      READ_WRITE_DELETE,
    );
    expect(cancelled.structuredContent).toEqual({
      cancelled: true,
      id: 'pi1',
    });
    expect(projectInvitations.cancelInvitation).toHaveBeenCalledWith(
      'pi1',
      'u1',
    );
    const accepted: any = await factory.run(
      tool('project_invitations_accept'),
      { invitationId: 'pi2' },
      READ_WRITE_DELETE,
    );
    expect(accepted.structuredContent).toMatchObject({
      id: 'pi2',
      status: 'ACCEPTED',
    });
    expect(projectInvitations.acceptInvitation).toHaveBeenCalledWith(
      'pi2',
      'u1',
    );
    const declined: any = await factory.run(
      tool('project_invitations_decline'),
      { invitationId: 'pi3' },
      READ_WRITE_DELETE,
    );
    expect(declined.structuredContent).toEqual({ declined: true, id: 'pi3' });
    expect(projectInvitations.declineInvitation).toHaveBeenCalledWith(
      'pi3',
      'u1',
    );
  });
});

describe('MCP monitoring, analytics and admin reads (#235)', () => {
  const ADMIN_READ: McpAuthContext = {
    user: { ...USER, userId: 'admin-1', isSystemAdmin: true },
    tokenId: 't2',
    scopes: ['mcp:read'],
  };
  const ADMIN_TOOLS = [
    'admin_monitoring_status_get',
    'admin_sessions_list',
    'admin_session_activity_get',
    'admin_server_metrics_get',
    'admin_usage_history_get',
  ];
  const MEMBER_TOOLS = [
    'session_monitoring_logs_get',
    'agent_metrics_timeline_get',
    'agent_metrics_stage_points_get',
    'agent_metrics_plan_completion_list',
  ];

  it('lists the member reads to a read token and the admin reads to system admins only', () => {
    const { factory } = setup();
    expect(factory.toolNamesFor(READ)).toEqual(expect.arrayContaining(MEMBER_TOOLS));
    for (const name of ADMIN_TOOLS) {
      expect(factory.toolNamesFor(READ)).not.toContain(name);
      expect(factory.toolNamesFor(ADMIN_READ)).toContain(name);
    }
  });

  it("reads one session's recorder logs, never the whole buffer, and not another project's", async () => {
    const { factory, tool, sessions } = setup();
    const own: any = await factory.run(
      tool('session_monitoring_logs_get'),
      { sessionId: 's1' },
      READ,
    );
    expect(sessions.getMonitoringLogs).toHaveBeenCalledWith('s1');
    expect(own.structuredContent).toMatchObject({ total: 1 });
    const other: any = await factory.run(
      tool('session_monitoring_logs_get'),
      { sessionId: 's2' },
      READ,
    );
    expect(parse(other).error.status).toBe(404);
    expect(sessions.getMonitoringLogs).toHaveBeenCalledTimes(1);
  });

  it('reads agent metrics by agent type id, as members of the project only', async () => {
    const { factory, tool, agents } = setup();
    const timeline: any = await factory.run(
      tool('agent_metrics_timeline_get'),
      { projectId: 'p1', agentTypeId: 'at1', stage: 'stt' },
      READ,
    );
    expect(timeline.structuredContent.points).toHaveLength(1);
    expect(agents.getMetricsTimeline).toHaveBeenCalledWith(
      'p1',
      'stella-v2-agent',
      expect.any(Date),
      'stt',
    );
    await factory.run(
      tool('agent_metrics_stage_points_get'),
      {
        projectId: 'p1',
        agentTypeId: 'at1',
        stageName: 'ttfab',
        from: '2026-11-01T00:00:00Z',
        to: '2026-12-01T00:00:00Z',
      },
      READ,
    );
    expect(agents.getStageDataPoints).toHaveBeenCalledWith(
      'p1',
      'stella-v2-agent',
      'ttfab',
      new Date('2026-11-01T00:00:00Z'),
      new Date('2026-12-01T00:00:00Z'),
    );
    for (const name of MEMBER_TOOLS.filter((n) => n.startsWith('agent_'))) {
      const other: any = await factory.run(
        tool(name),
        { projectId: 'p2', agentTypeId: 'at1', stageName: 'ttfab' },
        READ,
      );
      expect(parse(other).error.status).toBe(404);
    }
    expect(agents.getPlanCompletionSessions).not.toHaveBeenCalled();
  });

  it('gives system admins the dashboard reads, with usage history defaulting to 30 days', async () => {
    const { factory, tool, admin } = setup();
    const list: any = await factory.run(tool('admin_sessions_list'), {}, ADMIN_READ);
    expect(list.structuredContent.items[0].id).toBe('s9');
    await factory.run(tool('admin_usage_history_get'), {}, ADMIN_READ);
    expect(admin.getUsageHistory).toHaveBeenCalledWith(30);
    const notAdmin: any = await factory.run(tool('admin_server_metrics_get'), {}, READ);
    expect(notAdmin.isError).toBe(true);
    expect(admin.getServerMetrics).not.toHaveBeenCalled();
  });
});

describe('MCP whoami reports the server version and tool count (#240)', () => {
  const ADMIN_RW: McpAuthContext = {
    user: { ...USER, userId: 'admin-1', isSystemAdmin: true },
    tokenId: 't2',
    scopes: ['mcp:read', 'mcp:write'],
  };
  const saved = process.env.STELLA_VERSION;
  afterEach(() => {
    if (saved === undefined) delete process.env.STELLA_VERSION;
    else process.env.STELLA_VERSION = saved;
  });

  it.each([
    ['a read token', READ],
    ['a read/write token', READ_WRITE],
    ['a system admin', ADMIN_RW],
  ])('counts the tools %s is listed', async (_label, auth) => {
    const { factory, tool } = setup();
    process.env.STELLA_VERSION = '2.3.0-7-gabc1234';
    const result: any = await factory.run(tool('whoami'), {}, auth);
    expect(result.structuredContent.serverVersion).toBe('2.3.0-7-gabc1234');
    expect(result.structuredContent.toolCount).toBe(
      factory.toolNamesFor(auth).length,
    );
    const listed = (await (await connect(factory, auth)).listTools()).tools;
    expect(result.structuredContent.toolCount).toBe(listed.length);
  });

  it("says 'dev' outside a scripted deploy", async () => {
    const { factory, tool } = setup();
    delete process.env.STELLA_VERSION;
    const result: any = await factory.run(tool('whoami'), {}, READ);
    expect(result.structuredContent.serverVersion).toBe('dev');
  });

  it('tells the assistant to suggest reconnecting when its list differs', async () => {
    const { factory } = setup();
    const client = await connect(factory, READ);
    expect(client.getInstructions()).toMatch(/toolCount.*reconnect/s);
  });
});

describe('MCP survey tools (#1184)', () => {
  it('lists templates as summaries without content', async () => {
    const { factory, tool } = setup();
    const r: any = await factory.run(tool('survey_templates_list'), {}, READ);
    expect(r.structuredContent.items[0]).toEqual(expect.objectContaining({ id: 'st1', myRole: 'owner', version: 2 }));
    expect(r.structuredContent.items[0]).not.toHaveProperty('content');
  });

  it('validates writes with the REST DTOs and passes the caller', async () => {
    const { factory, tool, surveyTemplates } = setup();
    const bad: any = await factory.run(tool('survey_templates_update'), { surveyTemplateId: 'st1', name: 'x' }, READ_WRITE);
    expect(parse(bad).error.status).toBe(400); // baseVersion missing
    await factory.run(tool('survey_templates_update'), { surveyTemplateId: 'st1', baseVersion: 2, name: 'x' }, READ_WRITE);
    expect(surveyTemplates.update).toHaveBeenCalledWith('st1', 'u1', expect.objectContaining({ baseVersion: 2, name: 'x' }));
    await factory.run(tool('survey_template_shares_set'), { surveyTemplateId: 'st1', email: 'lea@example.org', role: 'EDIT' }, READ_WRITE);
    expect(surveyTemplates.share).toHaveBeenCalledWith('st1', 'u1', { email: 'lea@example.org', role: 'EDIT' });
  });

  it("refuses a project's survey to non-members, as ProjectAccessGuard does", async () => {
    const { factory, tool, projectSurveys } = setup();
    const r: any = await factory.run(tool('project_survey_get'), { projectId: 'other' }, READ);
    expect(parse(r).error.status).toBe(404);
    expect(projectSurveys.get).not.toHaveBeenCalled();
    const ok: any = await factory.run(tool('project_survey_set'), { projectId: 'p1', surveyTemplateId: 'st1' }, READ_WRITE);
    expect(ok.isError).toBeFalsy();
    expect(projectSurveys.useTemplate).toHaveBeenCalledWith('p1', 'u1', 'st1');
  });

  it('imports a LimeSurvey file as a template owned by the caller (#1192)', async () => {
    const { factory, tool, surveyTemplates } = setup();
    expect(factory.toolNamesFor(READ)).not.toContain('survey_templates_import_lss');
    const ok: any = await factory.run(tool('survey_templates_import_lss'), { lss: '<document/>' }, READ_WRITE);
    expect(ok.structuredContent).toMatchObject({ template: { id: 'st9' }, report: { imported: 3 } });
    expect(surveyTemplates.importLss).toHaveBeenCalledWith('u1', '<document/>');
  });

  it('reads survey results and one participant, for project members only (#1188)', async () => {
    const { factory, tool, surveyResults } = setup();
    const denied: any = await factory.run(tool('survey_results_get'), { projectId: 'other' }, READ);
    expect(parse(denied).error.status).toBe(404);
    expect(surveyResults.results).not.toHaveBeenCalled();
    const bad: any = await factory.run(tool('survey_results_get'), { projectId: 'p1', from: 'yesterday' }, READ);
    expect(parse(bad).error.status).toBe(400);
    const ok: any = await factory.run(tool('survey_results_get'), { projectId: 'p1', from: '2026-12-01' }, READ);
    expect(ok.structuredContent).toMatchObject({ surveyId: 'ps1', surveys: [{ id: 'ps1' }], overview: { opened: 2 } });
    expect(surveyResults.results).toHaveBeenCalledWith('p1', { surveyId: undefined, from: '2026-12-01', to: undefined });
    const one: any = await factory.run(tool('survey_participant_get'), { projectId: 'p1', participantId: 'run-1' }, READ);
    expect(one.structuredContent).toMatchObject({ id: 'run-1' });
    const other: any = await factory.run(tool('survey_participant_get'), { projectId: 'other', participantId: 'run-1' }, READ);
    expect(parse(other).error.status).toBe(404);
    expect(surveyResults.participant).toHaveBeenCalledTimes(1);
  });

  it('deletes one survey participant with mcp:delete, for project members only (#1191)', async () => {
    const { factory, tool, surveyData, audit } = setup();
    expect(factory.toolNamesFor(READ_WRITE)).not.toContain('survey_participant_delete');
    const other: any = await factory.run(tool('survey_participant_delete'), { projectId: 'other', participantId: 'run-1' }, READ_WRITE_DELETE);
    expect(parse(other).error.status).toBe(404);
    expect(surveyData.deleteParticipant).not.toHaveBeenCalled();
    const ok: any = await factory.run(tool('survey_participant_delete'), { projectId: 'p1', participantId: 'run-1' }, READ_WRITE_DELETE);
    expect(ok.structuredContent).toEqual({ deleted: true, sessionDeleted: true });
    expect(surveyData.deleteParticipant).toHaveBeenCalledWith('p1', 'run-1');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ tool: 'survey_participant_delete' }));
  });

  it('uploads a base64 image and refuses one over 5 MB before decoding', async () => {
    const { factory, tool, surveyImages } = setup();
    const ok: any = await factory.run(tool('survey_images_upload'), { dataBase64: Buffer.from('png').toString('base64') }, READ_WRITE);
    expect(ok.structuredContent).toMatchObject({ id: 'img1' });
    const big: any = await factory.run(tool('survey_images_upload'), { dataBase64: 'A'.repeat(7_100_000) }, READ_WRITE);
    expect(parse(big).error.status).toBe(400);
    expect(surveyImages.upload).toHaveBeenCalledTimes(1);
  });

  it("exports a project's survey answers and codebook, refusing non-members", async () => {
    const { factory, tool, surveyExports } = setup();
    const csv: any = await factory.run(tool('project_survey_export_get'), { projectId: 'p1' }, READ);
    expect(csv.structuredContent).toEqual({ csv: 'a,b\r\n1,2\r\n', rowCount: 1 });
    expect(surveyExports.build).toHaveBeenCalledWith('p1');
    const codebook: any = await factory.run(tool('project_survey_export_codebook_get'), { projectId: 'p1' }, READ);
    expect(codebook.structuredContent).toEqual({ codebookCsv: 'column,values\r\na,\r\n' });
    expect(surveyExports.codebook).toHaveBeenCalledWith('p1');
    const refused: any = await factory.run(tool('project_survey_export_get'), { projectId: 'other' }, READ);
    expect(parse(refused).error.status).toBe(404);
    expect(surveyExports.build).toHaveBeenCalledTimes(1);
  });
});
