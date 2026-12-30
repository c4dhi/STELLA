import {
  ConflictException,
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../prisma/prisma.service.js';
import { LiveKitService } from '../livekit/livekit.service.js';
import { AuthService } from '../auth/auth.service.js';
import { CreateInvitationDto } from './dto/create-invitation.dto.js';
import { AcceptInvitationDto } from './dto/accept-invitation.dto.js';
import { InvitationStatus } from '@prisma/client';
import {
  DEFAULT_CONVERSATION_STARTER,
  conversationStartsFrom,
  type ConversationStarter,
} from '../agents/conversation-starts.js';
import { EnvVarTemplatesService } from '../env-var-templates/env-var-templates.service.js';
import { EncryptionService } from '../env-var-templates/encryption.service.js';
import { interactionModeAttributes } from '../livekit/interaction-mode-attribute.js';
import { ProjectSurveysService } from '../surveys/project-surveys.service.js';

@Injectable()
export class InvitationsService {
  private readonly logger = new Logger(InvitationsService.name);

  constructor(
    private prisma: PrismaService,
    private livekit: LiveKitService,
    private authService: AuthService,
    private configService: ConfigService,
    private eventEmitter: EventEmitter2,
    private envVarTemplates: EnvVarTemplatesService,
    private encryption: EncryptionService,
    private projectSurveys: ProjectSurveysService,
  ) {}

  /**
   * Create a new invitation for a session
   */
  /**
   * With dto.surveyTemplateId (#1185), the caller's template is checked and
   * copied first, so a link never goes out without its survey; the copy is
   * removed again if the invitation can't be made. userId is the caller,
   * needed to check they may use the template.
   */
  async create(sessionId: string, dto: CreateInvitationDto, userId?: string) {
    if (!dto.surveyTemplateId) return this.createInvitation(sessionId, dto, null);
    if (!userId) throw new BadRequestException('A survey template needs a signed-in organizer');
    const session = await this.prisma.session.findUnique({ where: { id: sessionId }, select: { projectId: true } });
    if (!session) throw new NotFoundException(`Session with ID ${sessionId} not found`);
    const copy = await this.projectSurveys.copyForInvitation(session.projectId, userId, dto.surveyTemplateId);
    try {
      return await this.createInvitation(sessionId, dto, copy.id);
    } catch (e) {
      await this.prisma.projectSurvey.delete({ where: { id: copy.id } }).catch(() => undefined);
      throw e;
    }
  }

  private async createInvitation(sessionId: string, dto: CreateInvitationDto, surveyId: string | null) {
    // Verify session exists and is active
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      include: { room: true },
    });

    if (!session) {
      throw new NotFoundException(`Session with ID ${sessionId} not found`);
    }

    if (session.status !== 'ACTIVE') {
      throw new BadRequestException('Cannot create invitation for a closed session');
    }

    if (!session.room) {
      throw new BadRequestException('Session does not have an associated room');
    }

    // Check if there's already an active invitation for this session
    const existingActiveInvitation = await this.prisma.invitation.findFirst({
      where: {
        sessionId,
        status: { in: ['PENDING', 'ACCEPTED'] },
      },
    });

    if (existingActiveInvitation) {
      throw new BadRequestException(
        'Session already has an active invitation. Please revoke or delete the existing invitation before creating a new one.',
      );
    }

    // Calculate expiration date if provided
    const expiresAt = dto.expiresInHours
      ? new Date(Date.now() + dto.expiresInHours * 60 * 60 * 1000)
      : null;

    // Auto-generate participant name if not provided
    const participantName = dto.participantName || `user-${Math.floor(Math.random() * 100000)}`;

    // Create the invitation
    const invitation = await this.prisma.invitation.create({
      data: {
        sessionId,
        participantName,
        customMessage: dto.customMessage,
        visualizerType: dto.visualizerType,
        visualizerLocked: dto.visualizerLocked ?? false,
        maxSessionDurationSeconds: dto.maxSessionDurationSeconds ?? null,
        expiresAt,
        surveyId,
      },
    });

    // Session auto-end (issue #198): the max-duration cap is opt-in per session and
    // originates here — from a manual invite or the public-session config. Propagate
    // it onto the session so SessionTimeoutService (which reads
    // Session.maxSessionDurationSeconds) can arm the cap timer on the first agent
    // message. null leaves the session uncapped.
    if (dto.maxSessionDurationSeconds != null) {
      // Re-anchor when the agent has ALREADY spoken (re-invite mid-session). The cap
      // is "absolute budget from the first agent message", but a cap applied now must
      // not be measured from an anchor that predates it — otherwise the budget is
      // already (over)spent and the reconcile sweep would graceful-close the live
      // session within ~30s, with no warning. Restart the budget from now. The normal
      // path (cap set before the agent speaks → firstAgentMessageAt null) is untouched:
      // onAgentMessage stamps the anchor correctly on the first message.
      const alreadySpoke = session.firstAgentMessageAt != null;
      await this.prisma.session.update({
        where: { id: sessionId },
        data: {
          maxSessionDurationSeconds: dto.maxSessionDurationSeconds,
          ...(alreadySpoke ? { firstAgentMessageAt: new Date() } : {}),
        },
      });
      // The cap (and possibly the anchor) changed on a live session — tell the timeout
      // service to drop any stale timer and re-arm from the fresh cap + anchor. The
      // periodic sweep would eventually catch a brand-new cap, but an existing in-memory
      // timer would never be re-armed without this, and we don't want a 30s lag.
      this.eventEmitter.emit('session.cap-changed', { sessionId });
    }

    this.logger.log(`Created invitation ${invitation.id} for session ${sessionId}`);

    return {
      invitation,
      joinUrl: this.joinUrl(invitation.token),
    };
  }

  /**
   * The survey run around this invitation's conversation, if any (#1185):
   * an invited participant's run, or a public-link participant's run whose
   * session this is.
   */
  private surveyRunFor(invitation: { id: string; sessionId: string }) {
    return this.prisma.surveyRun.findFirst({
      where: { OR: [{ invitationId: invitation.id }, { sessionId: invitation.sessionId }] },
      select: { token: true, status: true, projectSurveyId: true, surveyVersion: true },
    });
  }

  /**
   * With a survey, the conversation can only be joined while it is the
   * survey's current step: not before the pages before it, and not again
   * after it ended, so the conversation can't be redone after the fact.
   */
  private async assertSurveyAtSession(
    invitation: { id: string; sessionId: string; surveyId: string | null },
    rejoin = false,
  ) {
    const run = await this.surveyRunFor(invitation);
    if (!run && !invitation.surveyId) return;
    if (run?.status === 'IN_SESSION') {
      // Going back into a conversation the participant left is allowed only
      // when the session page says so; otherwise the survey moves on.
      if (rejoin && !(await this.surveyAllowsResume(run))) {
        throw new ConflictException('This conversation has ended. Continue the survey.');
      }
      return;
    }
    throw new ConflictException(
      !run || run.status === 'IN_PROGRESS'
        ? 'This conversation is a step of a survey. Continue the survey to reach it.'
        : 'This survey has finished.',
    );
  }

  private async surveyAllowsResume(run: { projectSurveyId: string; surveyVersion: number }): Promise<boolean> {
    const v = await this.prisma.projectSurveyVersion.findUnique({
      where: { projectSurveyId_version: { projectSurveyId: run.projectSurveyId, version: run.surveyVersion } },
      select: { content: true },
    });
    const pages = ((v?.content as { pages?: { kind: string; session?: { allowResume?: boolean } }[] } | null)?.pages ?? []);
    return pages.find((p) => p.kind === 'session')?.session?.allowResume ?? true;
  }

  /** The link a participant opens to join, on the public frontend. */
  joinUrl(token: string): string {
    const baseUrl = this.configService.get<string>('PUBLIC_FRONTEND_URL') || 'http://localhost:8080';
    return `${baseUrl}/join/${token}`;
  }

  /**
   * List all invitations for a session
   */
  async findBySession(sessionId: string) {
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
    });

    if (!session) {
      throw new NotFoundException(`Session with ID ${sessionId} not found`);
    }

    return this.prisma.invitation.findMany({
      where: { sessionId },
      include: {
        participant: {
          select: {
            id: true,
            name: true,
            identity: true,
            joinedAt: true,
            leftAt: true,
            lastSeenAt: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Get invitation by ID (for organizer)
   */
  async findOne(invitationId: string) {
    const invitation = await this.prisma.invitation.findUnique({
      where: { id: invitationId },
      include: {
        session: {
          select: {
            id: true,
            name: true,
            status: true,
          },
        },
        participant: {
          select: {
            id: true,
            name: true,
            identity: true,
            joinedAt: true,
            leftAt: true,
            lastSeenAt: true,
          },
        },
      },
    });

    if (!invitation) {
      throw new NotFoundException(`Invitation with ID ${invitationId} not found`);
    }

    return invitation;
  }

  /**
   * Revoke an invitation
   * Can revoke both PENDING (before acceptance) and ACCEPTED (revoke access) invitations
   */
  async revoke(invitationId: string) {
    const invitation = await this.prisma.invitation.findUnique({
      where: { id: invitationId },
    });

    if (!invitation) {
      throw new NotFoundException(`Invitation with ID ${invitationId} not found`);
    }

    // Only PENDING and ACCEPTED invitations can be revoked
    if (invitation.status !== 'PENDING' && invitation.status !== 'ACCEPTED') {
      throw new BadRequestException(
        `Cannot revoke invitation with status ${invitation.status}. Only PENDING or ACCEPTED invitations can be revoked.`,
      );
    }

    await this.prisma.invitation.update({
      where: { id: invitationId },
      // By hand: stays revoked even if an automatic close had noted it (#170).
      data: { status: InvitationStatus.REVOKED, statusBeforeAutoRevoke: null },
    });

    this.logger.log(
      `Revoked invitation ${invitationId} (was ${invitation.status})`,
    );

    return { message: 'Invitation revoked successfully' };
  }

  /**
   * Permanently delete an invitation
   */
  async delete(invitationId: string) {
    const invitation = await this.prisma.invitation.findUnique({
      where: { id: invitationId },
    });

    if (!invitation) {
      throw new NotFoundException(`Invitation with ID ${invitationId} not found`);
    }

    // Only allow deletion of non-pending invitations or pending ones
    // If it's accepted with a participant, we should not delete to maintain history
    if (invitation.status === 'ACCEPTED' && invitation.participantId) {
      throw new BadRequestException(
        'Cannot delete an accepted invitation with an active participant. Remove the participant first.',
      );
    }

    await this.prisma.invitation.delete({
      where: { id: invitationId },
    });

    this.logger.log(`Deleted invitation ${invitationId}`);

    return { message: 'Invitation deleted successfully' };
  }

  /**
   * Get invitation details by token (public endpoint)
   * Now includes participant activity info for rejoin scenarios
   */
  async getByToken(token: string) {
    const invitation = await this.prisma.invitation.findUnique({
      where: { token },
      include: {
        session: {
          select: {
            id: true,
            name: true,
            status: true,
            project: { select: { isPublic: true } },
          },
        },
        participant: {
          select: {
            id: true,
            lastSeenAt: true,
            leftAt: true,
          },
        },
      },
    });

    if (!invitation) {
      throw new NotFoundException('Invitation not found');
    }

    // Check basic validity (expiration, session status) but allow ACCEPTED for rejoin
    this.validateInvitationForView(invitation);

    // Determine if participant is currently active (seen in last 30 seconds and hasn't left)
    const ACTIVE_THRESHOLD_MS = 30000; // 30 seconds
    const isParticipantActive =
      invitation.participant &&
      !invitation.participant.leftAt &&
      invitation.participant.lastSeenAt &&
      Date.now() - new Date(invitation.participant.lastSeenAt).getTime() <
        ACTIVE_THRESHOLD_MS;

    const run = await this.surveyRunFor(invitation);

    // Return information needed for the participant join page
    return {
      // A survey around the session (#1185): the join page sends the
      // participant to /s/:surveyRunToken unless the conversation is the
      // current step. surveyRunToken is null until the survey is first opened.
      hasSurvey: !!invitation.surveyId || !!run,
      surveyRunToken: run?.token ?? null,
      surveyStep: run?.status ?? null,
      participantName: invitation.participantName,
      customMessage: invitation.customMessage,
      // A public-link participant's name is generated, so the join page
      // doesn't greet them by it (#213). Taken from the project: a personal
      // invite sent into a public project's session (rare) also loses its
      // "Hi <name>", which is harmless.
      fromPublicLink: invitation.session.project?.isPublic ?? false,
      visualizerType: invitation.visualizerType,
      visualizerLocked: invitation.visualizerLocked,
      maxSessionDurationSeconds: invitation.maxSessionDurationSeconds,
      sessionName: invitation.session.name,
      status: invitation.status,
      // Include participant info for rejoin scenarios
      participant: invitation.participant
        ? {
            id: invitation.participant.id,
            isActive: isParticipantActive,
          }
        : null,
    };
  }

  /**
   * Accept an invitation and create participant (public endpoint)
   */
  async accept(token: string, dto: AcceptInvitationDto) {
    const invitation = await this.prisma.invitation.findUnique({
      where: { token },
      include: {
        session: {
          include: {
            room: true,
            project: { select: { showParticipantCodes: true } },
          },
        },
      },
    });

    if (!invitation) {
      throw new NotFoundException('Invitation not found');
    }

    // Validate the invitation
    this.validateInvitation(invitation);
    await this.assertSurveyAtSession(invitation);

    if (!invitation.session.room) {
      throw new BadRequestException('Session does not have an associated room');
    }

    // Generate unique identity for this participant
    const identity = `participant-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

    // Create the participant and link it to the invitation. Both or neither: of
    // two accepts at the same moment only one finds the invitation still PENDING,
    // and the other one's participant is rolled back.
    const participant = await this.prisma.$transaction(async (tx) => {
      const created = await tx.participant.create({
        data: {
          sessionId: invitation.sessionId,
          name: invitation.participantName,
          identity,
          isManuallyRegistered: true,
          lastTokenRefresh: new Date(),
        },
      });
      const claimed = await tx.invitation.updateMany({
        where: { id: invitation.id, status: InvitationStatus.PENDING },
        data: {
          status: InvitationStatus.ACCEPTED,
          acceptedAt: new Date(),
          participantId: created.id,
        },
      });
      if (claimed.count === 0) {
        throw new BadRequestException('This invitation has already been used');
      }
      return created;
    });

    // Generate LiveKit token for this participant
    const livekitToken = await this.livekit.createToken(
      invitation.session.room.livekitRoomName,
      identity,
      invitation.participantName,
      undefined,
      interactionModeAttributes(invitation.visualizerType),
    );

    // Generate participant JWT for API authentication
    const participantToken = this.authService.generateParticipantToken(
      participant.id,
      invitation.sessionId,
    );

    // Get public LiveKit URL
    const publicLivekitUrl = this.livekit.getPublicServerUrl();

    this.logger.log(
      `Invitation ${invitation.id} accepted - participant ${participant.id} created`,
    );

    return {
      participantId: participant.id,
      participantName: participant.name,
      identity: participant.identity,
      sessionId: invitation.sessionId,
      token: participantToken,
      connectionInfo: {
        token: livekitToken,
        serverUrl: publicLivekitUrl,
        roomName: invitation.session.room.livekitRoomName,
      },
      visualizerType: invitation.visualizerType,
      visualizerLocked: invitation.visualizerLocked,
      maxSessionDurationSeconds: invitation.maxSessionDurationSeconds,
      conversationStarts: await this.conversationStartsFor(invitation.sessionId),
      showParticipantCodes:
        invitation.session.project?.showParticipantCodes ?? false,
    };
  }

  /**
   * Rejoin an already accepted invitation (public endpoint)
   * Returns connection info for an existing participant
   */
  async rejoin(token: string) {
    const invitation = await this.prisma.invitation.findUnique({
      where: { token },
      include: {
        session: {
          include: {
            room: true,
            project: { select: { showParticipantCodes: true } },
          },
        },
        participant: true,
      },
    });

    if (!invitation) {
      throw new NotFoundException('Invitation not found');
    }
    await this.assertSurveyAtSession(invitation, true);

    // Can only rejoin ACCEPTED invitations
    if (invitation.status !== 'ACCEPTED') {
      throw new BadRequestException(
        `Cannot rejoin invitation with status ${invitation.status}. Use accept for new invitations.`,
      );
    }

    // Must have a participant record
    if (!invitation.participant) {
      throw new BadRequestException(
        'No participant found for this invitation. Please contact support.',
      );
    }

    // Check basic validity (expiration, session status)
    this.validateInvitationForView(invitation);

    if (!invitation.session.room) {
      throw new BadRequestException('Session does not have an associated room');
    }

    // Check if participant is currently active (someone else using the session)
    const ACTIVE_THRESHOLD_MS = 30000; // 30 seconds
    const isActive =
      !invitation.participant.leftAt &&
      invitation.participant.lastSeenAt &&
      Date.now() - new Date(invitation.participant.lastSeenAt).getTime() <
        ACTIVE_THRESHOLD_MS;

    if (isActive) {
      throw new BadRequestException(
        'This session is currently in use. Please wait for the other participant to leave.',
      );
    }

    // Reset participant's leftAt to allow rejoin
    await this.prisma.participant.update({
      where: { id: invitation.participant.id },
      data: {
        leftAt: null,
        lastTokenRefresh: new Date(),
      },
    });

    // Generate new LiveKit token for this participant
    const livekitToken = await this.livekit.createToken(
      invitation.session.room.livekitRoomName,
      invitation.participant.identity,
      invitation.participant.name,
      undefined,
      interactionModeAttributes(invitation.visualizerType),
    );

    // Generate new participant JWT for API authentication
    const participantToken = this.authService.generateParticipantToken(
      invitation.participant.id,
      invitation.sessionId,
    );

    // Get public LiveKit URL
    const publicLivekitUrl = this.livekit.getPublicServerUrl();

    this.logger.log(
      `Participant ${invitation.participant.id} rejoined invitation ${invitation.id}`,
    );

    return {
      participantId: invitation.participant.id,
      participantName: invitation.participant.name,
      identity: invitation.participant.identity,
      sessionId: invitation.sessionId,
      token: participantToken,
      connectionInfo: {
        token: livekitToken,
        serverUrl: publicLivekitUrl,
        roomName: invitation.session.room.livekitRoomName,
      },
      visualizerType: invitation.visualizerType,
      visualizerLocked: invitation.visualizerLocked,
      maxSessionDurationSeconds: invitation.maxSessionDurationSeconds,
      conversationStarts: await this.conversationStartsFor(invitation.sessionId),
      showParticipantCodes:
        invitation.session.project?.showParticipantCodes ?? false,
    };
  }

  /**
   * Who opens the conversation in this session (#277): STELLA_CONVERSATION_STARTS
   * as the newest agent deployed into it gets it, from its env var template with
   * its own env vars on top. Before any agent exists (a public project's
   * on-demand session), the same from the saved spawn config, read the way the
   * spawn will read it. Unset, or nothing to read, gives today's screen.
   *
   * Only the one value leaves here; the decrypted env never does.
   */
  private async conversationStartsFor(sessionId: string): Promise<ConversationStarter> {
    const agent = await this.prisma.agentInstance.findFirst({
      where: { sessionId },
      orderBy: { createdAt: 'desc' },
      select: { envVarTemplateId: true, manualEnvVarsEncrypted: true, deployedByUserId: true },
    });
    let source: {
      templateId: string | null;
      userId: string | null;
      manualEncrypted: string | null;
      manualPlain?: Record<string, string>;
    };
    if (agent) {
      source = {
        templateId: agent.envVarTemplateId,
        userId: agent.deployedByUserId,
        manualEncrypted: agent.manualEnvVarsEncrypted,
      };
    } else {
      const session = await this.prisma.session.findUnique({
        where: { id: sessionId },
        select: { lastAgentConfig: true },
      });
      const saved = (session?.lastAgentConfig ?? null) as Record<string, unknown> | null;
      if (!saved) return DEFAULT_CONVERSATION_STARTER;
      const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
      source = {
        templateId: text(saved.envVarTemplateId),
        userId: text(saved.deployedByUserId),
        manualEncrypted: text(saved.manualEnvVarsEncrypted),
        manualPlain:
          saved.envVars && typeof saved.envVars === 'object'
            ? (saved.envVars as Record<string, string>)
            : undefined,
      };
    }

    try {
      const manual = source.manualEncrypted
        ? (this.encryption.decrypt(source.manualEncrypted) as Record<string, string>)
        : source.manualPlain;
      const userId = source.templateId ? (source.userId ?? (await this.projectOwnerOf(sessionId))) : null;
      const { merged } = await this.envVarTemplates.resolveEnvVars(source.templateId, userId, manual);
      return conversationStartsFrom(merged);
    } catch (error) {
      // A template since deleted, or one this deployer no longer owns: the
      // screen falls back to today's behaviour rather than failing the join.
      this.logger.warn(
        `Could not read ${sessionId}'s conversation start setting: ${(error as Error).message}`,
      );
      return DEFAULT_CONVERSATION_STARTER;
    }
  }

  /** Whom an older agent without a recorded deployer runs as, as restart does. */
  private async projectOwnerOf(sessionId: string): Promise<string | null> {
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: { projectId: true },
    });
    if (!session) return null;
    const membership = await this.prisma.projectMembership.findFirst({
      where: { projectId: session.projectId, role: { in: ['OWNER', 'ADMIN'] } },
      select: { userId: true },
    });
    return membership?.userId ?? null;
  }

  /**
   * Validate that an invitation can still be used (for new acceptance)
   */
  private validateInvitation(invitation: {
    status: InvitationStatus;
    expiresAt: Date | null;
    session: { status: string };
  }) {
    // Check invitation status
    if (invitation.status === 'ACCEPTED') {
      throw new BadRequestException('This invitation has already been used');
    }

    if (invitation.status === 'REVOKED') {
      throw new BadRequestException('This invitation has been revoked');
    }

    if (invitation.status === 'EXPIRED') {
      throw new BadRequestException('This invitation has expired');
    }

    // Check expiration
    if (invitation.expiresAt && new Date() > invitation.expiresAt) {
      throw new BadRequestException('This invitation has expired');
    }

    // Check session status
    if (invitation.session.status !== 'ACTIVE') {
      throw new BadRequestException('The session is no longer active');
    }
  }

  /**
   * Validate invitation for viewing (allows ACCEPTED for rejoin scenarios)
   */
  private validateInvitationForView(invitation: {
    status: InvitationStatus;
    expiresAt: Date | null;
    session: { status: string };
  }) {
    // REVOKED invitations cannot be viewed
    if (invitation.status === 'REVOKED') {
      throw new BadRequestException('This invitation has been revoked');
    }

    // EXPIRED invitations cannot be viewed
    if (invitation.status === 'EXPIRED') {
      throw new BadRequestException('This invitation has expired');
    }

    // Check time-based expiration
    if (invitation.expiresAt && new Date() > invitation.expiresAt) {
      throw new BadRequestException('This invitation has expired');
    }

    // Check session status
    if (invitation.session.status !== 'ACTIVE') {
      throw new BadRequestException('The session is no longer active');
    }

    // ACCEPTED and PENDING are both allowed for viewing
  }

  /**
   * Check and update expired invitations (can be called by a cron job)
   */
  async updateExpiredInvitations() {
    const result = await this.prisma.invitation.updateMany({
      where: {
        status: 'PENDING',
        expiresAt: { lt: new Date() },
      },
      data: { status: InvitationStatus.EXPIRED },
    });

    if (result.count > 0) {
      this.logger.log(`Marked ${result.count} invitations as expired`);
    }

    return result;
  }
}
