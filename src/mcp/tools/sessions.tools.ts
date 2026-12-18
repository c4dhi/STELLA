import { Injectable } from '@nestjs/common';
import { SessionStatus } from '@prisma/client';
import { z } from 'zod';
import { ResourceAccessService } from '../../auth/resource-access.service.js';
import { SessionsService } from '../../sessions/sessions.service.js';
import { QuerySessionsDto } from '../../sessions/dto/query-sessions.dto.js';
import { CreateSessionDto } from '../../sessions/dto/create-session.dto.js';
import { UpdateSessionDto } from '../../sessions/dto/update-session.dto.js';
import { InvitationsService } from '../../invitations/invitations.service.js';
import { CreateInvitationDto } from '../../invitations/dto/create-invitation.dto.js';
import { StateMachineService } from '../../state-machine/state-machine.service.js';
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
import { agentSummary } from './agents.tools.js';

const projectId = idArg('project', 'projects_list');
const sessionId = idArg('session', 'sessions_list');
const invitationId = idArg('invitation', 'session_invitations_list');
const participantId = idArg('participant', 'session_participants_list');

/** Sessions in projects, and their invitations, only where the user is a member. */
@Injectable()
export class SessionsTools implements McpToolProvider {
  constructor(
    private readonly sessions: SessionsService,
    private readonly stateMachine: StateMachineService,
    private readonly invitations: InvitationsService,
    private readonly access: ResourceAccessService,
  ) {}

  private invitationSummary(invitation: Record<string, any>) {
    return {
      id: invitation.id,
      status: invitation.status,
      participantName: invitation.participantName,
      customMessage: invitation.customMessage,
      visualizerType: invitation.visualizerType,
      visualizerLocked: invitation.visualizerLocked,
      maxSessionDurationSeconds: invitation.maxSessionDurationSeconds,
      hasSurvey: !!invitation.surveyId,
      createdAt: invitation.createdAt,
      expiresAt: invitation.expiresAt,
      acceptedAt: invitation.acceptedAt,
      joinUrl: this.invitations.joinUrl(invitation.token),
    };
  }

  /** A session as sessions_get shows it; every session write returns this too. */
  private async sessionDetail(id: string) {
    const session = await this.sessions.findOne(id);
    return {
      id: session.id,
      projectId: session.projectId,
      name: session.name,
      status: session.status,
      createdAt: session.createdAt,
      closedAt: session.closedAt,
      endReason: session.endReason,
      agentSpawnMode: session.agentSpawnMode,
      hasHumanParticipant: session.hasHumanParticipant,
      maxSessionDurationSeconds: session.maxSessionDurationSeconds,
      agents: session.agents.map(agentSummary),
      participants: session.participants.map((p) => ({
        id: p.id,
        name: p.name,
        joinedAt: p.joinedAt,
      })),
      messageCount: session._count.messages,
    };
  }

  tools() {
    return [
      defineTool({
        name: 'sessions_list',
        title: 'List sessions',
        description:
          'Sessions in a project, newest first, with counts. Page with skip and take (at most 100); ' +
          'sessions_get has the agents and participants of one.',
        scope: 'mcp:read',
        input: {
          projectId,
          status: z
            .enum(
              Object.values(SessionStatus) as [
                SessionStatus,
                ...SessionStatus[],
              ],
            )
            .optional(),
          search: z
            .string()
            .optional()
            .describe('Matches the session or room name'),
          skip: z.number().int().min(0).optional(),
          take: z.number().int().min(1).max(100).optional(),
        },
        annotations: READ_ONLY,
        handler: async ({ projectId, ...query }, ctx) => {
          this.access.assertProjectMember(ctx.auth.user, projectId);
          const page = await this.sessions.findAll(
            projectId,
            await ctx.validate(QuerySessionsDto, query),
          );
          // Not lastAgentConfig: it holds the deploy snapshot with encrypted env vars,
          // and runs to tens of kilobytes per session.
          return {
            items: page.data.map((session) => ({
              id: session.id,
              name: session.name,
              status: session.status,
              createdAt: session.createdAt,
              closedAt: session.closedAt,
              endReason: session.endReason,
              closeWhenEmpty: session.closeWhenEmpty,
              keptOpenAt: session.keptOpenAt,
              hasHumanParticipant: session.hasHumanParticipant,
              humanJoinedAt: session.humanJoinedAt,
              humanLeftAt: session.humanLeftAt,
              firstAgentMessageAt: session.firstAgentMessageAt,
              agentCount: session._count.agents,
              participantCount: session._count.participants,
              messageCount: session._count.messages,
            })),
            total: page.total,
            skip: page.skip,
            take: page.take,
          };
        },
      }),
      defineTool({
        name: 'sessions_get',
        title: 'Get a session',
        description:
          'One session with its agents and the participants currently in it. Agent ids are for agents_get, ' +
          'agent_logs_get, agents_restart and agents_stop.',
        scope: 'mcp:read',
        input: { sessionId },
        annotations: READ_ONLY,
        handler: async ({ sessionId }, { auth }) => {
          await this.access.assertSessionAccess(auth.user, sessionId);
          return this.sessionDetail(sessionId);
        },
      }),
      defineTool({
        name: 'sessions_create',
        title: 'Create a session',
        description:
          'Create an empty session (a room) in a project. Then deploy an agent with agents_deploy and invite ' +
          'a participant with session_invitations_create.',
        scope: 'mcp:write',
        input: {
          projectId,
          name: z.string().max(255).optional(),
        },
        annotations: CREATES,
        handler: async ({ projectId, ...fields }, ctx) => {
          this.access.assertProjectMember(ctx.auth.user, projectId);
          const session = await this.sessions.create(
            projectId,
            await ctx.validate(CreateSessionDto, fields),
          );
          return this.sessionDetail(session.id);
        },
      }),
      defineTool({
        name: 'sessions_update',
        title: 'Update a session',
        description:
          "Change a session's name, or whether it closes once everyone leaves. closeWhenEmpty: " +
          'true closes it, false keeps it open, null (omit to leave unset) follows the project default.',
        scope: 'mcp:write',
        input: {
          sessionId,
          name: z.string().max(255).optional(),
          closeWhenEmpty: z.boolean().nullable().optional(),
        },
        annotations: UPDATES,
        handler: async ({ sessionId, ...fields }, ctx) => {
          await this.access.assertSessionAccess(ctx.auth.user, sessionId);
          await this.sessions.update(
            sessionId,
            await ctx.validate(UpdateSessionDto, fields),
          );
          return this.sessionDetail(sessionId);
        },
      }),
      defineTool({
        name: 'sessions_close',
        title: 'Close a session',
        description:
          'End a session: its agents stop and nobody can join any more. The transcript stays readable. ' +
          'Cannot be undone.',
        scope: 'mcp:write',
        input: { sessionId },
        annotations: ENDS,
        handler: async ({ sessionId }, { auth }) => {
          await this.access.assertSessionAccess(auth.user, sessionId);
          await this.sessions.close(sessionId);
          return this.sessionDetail(sessionId);
        },
      }),
      defineTool({
        name: 'session_invitations_list',
        title: 'List session invitations',
        description:
          'Invitations of a session with their join links, newest first.',
        scope: 'mcp:read',
        input: { sessionId },
        annotations: READ_ONLY,
        handler: async ({ sessionId }, { auth }) => {
          await this.access.assertSessionAccess(auth.user, sessionId);
          const items = await this.invitations.findBySession(sessionId);
          return { items: items.map((i) => this.invitationSummary(i)) };
        },
      }),
      defineTool({
        name: 'session_invitations_create',
        title: 'Create an invitation link',
        description:
          'Create the link a participant opens to join an active session, without an account. A session has at ' +
          'most one open invitation: revoke it first to make a new one. maxSessionDurationSeconds (60 to 7200) ' +
          'caps the conversation from the first agent message. surveyTemplateId (one of yours, or shared ' +
          'with you to use or edit) puts a study survey around the conversation: the invitation gets a fixed ' +
          'copy of the template as it is now, and the link opens the survey; the conversation is its session page.',
        scope: 'mcp:write',
        input: {
          sessionId,
          participantName: z.string().optional(),
          customMessage: z
            .string()
            .optional()
            .describe('Shown to the participant before they join'),
          visualizerType: z
            .string()
            .optional()
            .describe('e.g. sphere, face, galaxy'),
          visualizerLocked: z.boolean().optional(),
          expiresInHours: z.number().min(1).max(8760).optional(),
          maxSessionDurationSeconds: z.number().min(60).max(7200).optional(),
          surveyTemplateId: z.string().optional().describe('A survey template, from survey_templates_list'),
        },
        annotations: CREATES,
        handler: async ({ sessionId, ...fields }, ctx) => {
          await this.access.assertSessionAccess(ctx.auth.user, sessionId);
          const { invitation } = await this.invitations.create(
            sessionId,
            await ctx.validate(CreateInvitationDto, fields),
            ctx.auth.user.userId,
          );
          return this.invitationSummary(invitation);
        },
      }),
      defineTool({
        name: 'session_invitations_revoke',
        title: 'Revoke an invitation link',
        description:
          'Make an open invitation link stop working. A participant who already joined is not removed.',
        scope: 'mcp:write',
        input: { invitationId },
        annotations: ENDS,
        handler: async ({ invitationId }, { auth }) => {
          await this.access.assertInvitationAccess(auth.user, invitationId);
          await this.invitations.revoke(invitationId);
          return this.invitationSummary(
            await this.invitations.findOne(invitationId),
          );
        },
      }),
      defineTool({
        name: 'session_invitations_delete',
        title: 'Delete an invitation link',
        description:
          'Delete an invitation link for good, so it no longer shows in session_invitations_list. Only a link ' +
          'nobody has joined through can be deleted; one a participant joined through is refused, even after ' +
          'session_participants_remove, as in the app. session_invitations_revoke stops a link working and keeps it listed.',
        scope: 'mcp:delete',
        input: { invitationId },
        annotations: DELETES,
        handler: async ({ invitationId }, { auth }) => {
          await this.access.assertInvitationAccess(auth.user, invitationId);
          await this.invitations.delete(invitationId);
          return { deleted: true, id: invitationId };
        },
      }),
      defineTool({
        name: 'session_transcript_get',
        title: 'Get a session transcript',
        description:
          'Messages (items) of a session in time order, oldest first, one page at a time. Pass nextCursor back as cursor ' +
          'to get the page before. Same filters as the session page: mode picks a preset message-type set ' +
          '(transcript, the default; verdicts adds expert/safety-check rows; full adds every agent-internal row); ' +
          'types overrides mode with an explicit list; includeDebug is a legacy alias for mode=full. includeMetadata ' +
          "adds each message's raw metadata. includeDeliverables (default true) attaches deliverables collected " +
          "within this page's own time span to the nearest message before them — one collected in the gap " +
          'between two pages (after this page ends, before the next one you have not fetched yet starts) is left ' +
          'off every page, unless this is the newest or oldest page, where there is nowhere else for it to go. ' +
          'Only the full transcript export shows it.',
        scope: 'mcp:read',
        input: {
          sessionId,
          cursor: z.string().optional(),
          limit: z.number().int().min(1).max(100).optional(),
          includeDebug: z.boolean().optional(),
          includeMetadata: z.boolean().optional(),
          includeDeliverables: z.boolean().optional(),
          mode: z.enum(['transcript', 'verdicts', 'full', 'custom']).optional(),
          types: z
            .array(z.string())
            .optional()
            .describe('Explicit message types; implies mode=custom'),
        },
        annotations: READ_ONLY,
        handler: async (
          {
            sessionId,
            cursor,
            limit,
            includeDebug,
            includeMetadata,
            includeDeliverables,
            mode,
            types,
          },
          { auth },
        ) => {
          await this.access.assertSessionAccess(auth.user, sessionId);
          const page = await this.sessions.getMessages(sessionId, {
            cursor,
            limit: limit ?? 50,
            includeDebug,
            includeDeliverables: includeDeliverables ?? true,
            mode,
            types,
          });
          return {
            items: page.messages.map((m) => ({
              id: m.id,
              timestamp: m.timestamp,
              role: m.role,
              messageType: m.messageType,
              content: m.content,
              ...(includeMetadata ? { metadata: m.metadata } : {}),
              ...('collectedDeliverables' in m
                ? { collectedDeliverables: m.collectedDeliverables }
                : {}),
            })),
            hasMore: page.hasMore,
            nextCursor: page.nextCursor,
          };
        },
      }),
      defineTool({
        name: 'session_transcript_types_get',
        title: "List a session transcript's message types",
        description:
          "A session's transcript message types with how many of each, most common first. Pass one or more " +
          'as types to session_transcript_get to filter to just those.',
        scope: 'mcp:read',
        input: { sessionId },
        annotations: READ_ONLY,
        handler: async ({ sessionId }, { auth }) => {
          await this.access.assertSessionAccess(auth.user, sessionId);
          const { types } =
            await this.sessions.getTranscriptMessageTypes(sessionId);
          return { items: types };
        },
      }),
      defineTool({
        name: 'session_state_get',
        title: 'Get a session plan state',
        description:
          'Where a session stands in its plan: current state, progress, turn counters, task status per state ' +
          'and collected deliverables. null when the session never ran a plan.',
        scope: 'mcp:read',
        input: { sessionId },
        annotations: READ_ONLY,
        handler: async ({ sessionId }, { auth }) => {
          await this.access.assertSessionAccess(auth.user, sessionId);
          return { state: await this.stateMachine.getFullState(sessionId) };
        },
      }),
      defineTool({
        name: 'session_monitoring_logs_get',
        title: "Get a session's recorder logs",
        description:
          "The message recorder's log lines for one session, as the session page's monitor view: " +
          '{ logs: [{ timestamp, level, message, data? }], total }. Only what is still in the server\'s buffer.',
        scope: 'mcp:read',
        input: { sessionId },
        annotations: READ_ONLY,
        // One session the user can reach, never the whole buffer.
        handler: async ({ sessionId }, { auth }) => {
          await this.access.assertSessionAccess(auth.user, sessionId);
          const { logs, total } = await this.sessions.getMonitoringLogs(sessionId);
          return { logs, total };
        },
      }),
      defineTool({
        name: 'admin_monitoring_status_get',
        title: 'Get the recorder status of all active sessions',
        description:
          'Every active or closing session on the platform with its room and whether the message recorder ' +
          'follows it, as GET /monitoring/status.',
        scope: 'mcp:read',
        systemAdminOnly: true,
        input: {},
        annotations: READ_ONLY,
        handler: async () => ({ ...(await this.sessions.getMonitoringStatus()) }),
      }),
      defineTool({
        name: 'session_timeline_get',
        title: 'Get a session timeline',
        description:
          'Messages and room events of a session interleaved, newest first, one page at a time. Room events are ' +
          'joins, leaves and similar; session_transcript_get has only the messages, oldest first.',
        scope: 'mcp:read',
        input: {
          sessionId,
          skip: z.number().int().min(0).optional(),
          take: z.number().int().min(1).max(100).optional(),
        },
        annotations: READ_ONLY,
        handler: async ({ sessionId, skip, take }, { auth }) => {
          await this.access.assertSessionAccess(auth.user, sessionId);
          const page = await this.sessions.getTimeline(sessionId, skip, take);
          return {
            items: page.timeline.map((entry) => {
              const data = entry.data as Record<string, unknown>;
              return 'eventType' in data
                ? {
                    type: 'event' as const,
                    id: data.id,
                    timestamp: data.timestamp,
                    eventType: data.eventType,
                    data: data.data,
                  }
                : {
                    type: 'message' as const,
                    id: data.id,
                    timestamp: data.timestamp,
                    role: data.role,
                    messageType: data.messageType,
                    content: data.content,
                  };
            }),
            total: page.total,
          };
        },
      }),
      defineTool({
        name: 'session_participants_list',
        title: "List a session's participants",
        description:
          'Every participant who joined a session, including ones who left, newest first. sessions_get has only ' +
          'who is in it right now.',
        scope: 'mcp:read',
        input: { sessionId },
        annotations: READ_ONLY,
        handler: async ({ sessionId }, { auth }) => {
          await this.access.assertSessionAccess(auth.user, sessionId);
          const participants = await this.sessions.listParticipants(sessionId);
          return {
            items: participants.map((p) => ({
              id: p.id,
              name: p.name,
              identity: p.identity,
              joinedAt: p.joinedAt,
              leftAt: p.leftAt,
              lastSeenAt: p.lastSeenAt,
            })),
          };
        },
      }),
      defineTool({
        name: 'session_participants_remove',
        title: 'Remove a participant',
        description:
          'Remove a participant from a session: their access is revoked at once and they are marked as left. ' +
          'They stay in session_participants_list and the transcript keeps what they said.',
        scope: 'mcp:write',
        input: { participantId },
        annotations: ENDS,
        handler: async ({ participantId }, { auth }) => {
          await this.access.assertParticipantAccess(auth.user, participantId);
          return { ...(await this.sessions.removeParticipant(participantId)) };
        },
      }),
      defineTool({
        name: 'sessions_delete',
        title: 'Delete a session',
        description:
          'Delete a session in one of the user\'s projects, as in the app. Stops its agents first, then removes it and everything in ' +
          'it: the transcript, participants and plan state. Different from sessions_close, which ends a ' +
          'session but keeps its transcript readable.',
        scope: 'mcp:delete',
        input: { sessionId },
        annotations: DELETES,
        handler: async ({ sessionId }, { auth }) => {
          await this.access.assertSessionAccess(auth.user, sessionId);
          return { ...(await this.sessions.delete(sessionId)) };
        },
      }),
    ];
  }
}
