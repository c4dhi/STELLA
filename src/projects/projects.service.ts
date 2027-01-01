import { Injectable, NotFoundException, ForbiddenException, BadRequestException, Logger, Inject, forwardRef } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateProjectDto } from './dto/create-project.dto.js';
import { UpdateProjectDto } from './dto/update-project.dto.js';
import { ProjectStatsDto } from './dto/project-stats.dto.js';
import { UpdatePublicConfigDto } from './dto/update-public-config.dto.js';
import { SessionStatus, AgentStatus } from '@prisma/client';
import { AgentsService } from '../agents/agents.service.js';
import { AGENT_TYPE_MANIFEST_SELECT, manifestOfAgentType, resolveAgentRequirements } from '../agents/agent-requirements.js';
import { LiveKitService } from '../livekit/livekit.service.js';
import { ProjectSurveysService } from '../surveys/project-surveys.service.js';

@Injectable()
export class ProjectsService {
  private readonly logger = new Logger(ProjectsService.name);
  // Typed `any` on the constructor parameter (assigned to the field above) so
  // TS's emitDecoratorMetadata doesn't reference the still-circularly-importing
  // class eagerly in design:paramtypes, which throws a TDZ ReferenceError under
  // ESM depending on module evaluation order. forwardRef already handles the
  // actual lazy DI resolution.
  private agentsService: AgentsService;

  constructor(
    private prisma: PrismaService,
    @Inject(forwardRef(() => AgentsService))
    agentsService: any,
    private livekit: LiveKitService,
    private projectSurveys: ProjectSurveysService,
  ) {
    this.agentsService = agentsService;
  }

  async create(createProjectDto: CreateProjectDto, userId: string) {
    // Create project with owner membership in a transaction
    return this.prisma.project.create({
      data: {
        ...createProjectDto,
        memberships: {
          create: {
            userId,
            role: 'OWNER',
          },
        },
      },
      include: {
        memberships: true,
      },
    });
  }

  async findAll(userId: string) {
    // Get user's project IDs from memberships
    const memberships = await this.prisma.projectMembership.findMany({
      where: { userId },
      select: { projectId: true },
    });
    const projectIds = memberships.map((m) => m.projectId);

    const projects = await this.prisma.project.findMany({
      where: { id: { in: projectIds } },
      select: {
        id: true,
        name: true,
        createdAt: true,
        updatedAt: true,
        isPublic: true,
        publicToken: true,
        publicEnabled: true,
        agentInactivityTimeoutMinutes: true,
        closeSessionWhenEmpty: true,
        showParticipantCodes: true,
        memberships: {
          where: { role: 'OWNER' },
          select: { userId: true },
          take: 1,
        },
        _count: {
          select: {
            sessions: true,
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    // Get additional counts for each project
    const projectsWithCounts = await Promise.all(
      projects.map(async (project) => {
        const activeSessions = await this.prisma.session.count({
          where: {
            projectId: project.id,
            status: SessionStatus.ACTIVE,
          },
        });

        const activeAgents = await this.prisma.agentInstance.count({
          where: {
            session: {
              projectId: project.id,
            },
            status: AgentStatus.RUNNING,
          },
        });

        const ownerId = project.memberships[0]?.userId || null;
        return {
          id: project.id,
          name: project.name,
          createdAt: project.createdAt,
          updatedAt: project.updatedAt,
          isPublic: project.isPublic,
          publicToken: project.publicToken,
          publicEnabled: project.publicEnabled,
          agentInactivityTimeoutMinutes: project.agentInactivityTimeoutMinutes,
          closeSessionWhenEmpty: project.closeSessionWhenEmpty,
          showParticipantCodes: project.showParticipantCodes,
          ownerId,
          isOwner: ownerId === userId,
          activeSessions,
          activeAgents,
          totalSessions: project._count.sessions,
        };
      }),
    );

    return projectsWithCounts;
  }

  async findOne(id: string) {
    const project = await this.prisma.project.findUnique({
      where: { id },
      include: {
        sessions: {
          include: {
            _count: {
              select: {
                agents: true,
                participants: true,
              },
            },
          },
          orderBy: {
            createdAt: 'desc',
          },
          take: 10,
        },
      },
    });

    if (!project) {
      throw new NotFoundException(`Project with ID ${id} not found`);
    }

    return project;
  }

  /** The user a project's public agent runs as. */
  async ownerIdOf(projectId: string): Promise<string | null> {
    const owner = await this.prisma.projectMembership.findFirst({
      where: { projectId, role: 'OWNER' },
      select: { userId: true },
    });
    return owner?.userId ?? null;
  }

  async getStats(id: string): Promise<ProjectStatsDto> {
    const project = await this.prisma.project.findUnique({
      where: { id },
    });

    if (!project) {
      throw new NotFoundException(`Project with ID ${id} not found`);
    }

    const [
      totalSessions,
      activeSessions,
      totalMessages,
      totalParticipants,
      agents,
    ] = await Promise.all([
      this.prisma.session.count({
        where: { projectId: id },
      }),
      this.prisma.session.count({
        where: {
          projectId: id,
          status: SessionStatus.ACTIVE,
        },
      }),
      this.prisma.message.count({
        where: {
          session: {
            projectId: id,
          },
        },
      }),
      this.prisma.participant.count({
        where: {
          session: {
            projectId: id,
          },
        },
      }),
      this.prisma.agentInstance.findMany({
        where: {
          session: {
            projectId: id,
          },
        },
        select: {
          status: true,
        },
      }),
    ]);

    const totalAgents = agents.length;
    const activeAgents = agents.filter((a) => a.status === AgentStatus.RUNNING)
      .length;

    return {
      totalSessions,
      activeSessions,
      totalAgents,
      activeAgents,
      totalMessages,
      totalParticipants,
    };
  }

  async update(id: string, updateProjectDto: UpdateProjectDto) {
    const project = await this.prisma.project.findUnique({
      where: { id },
    });

    if (!project) {
      throw new NotFoundException(`Project with ID ${id} not found`);
    }

    return this.prisma.project.update({
      where: { id },
      data: updateProjectDto,
    });
  }

  async remove(id: string) {
    const project = await this.prisma.project.findUnique({
      where: { id },
      include: {
        sessions: {
          select: { id: true, room: { select: { livekitRoomName: true } } },
        },
      },
    });

    if (!project) {
      throw new NotFoundException(`Project with ID ${id} not found`);
    }

    this.logger.log(
      `Deleting project ${id} (${project.name}) - stopping all agents and cleaning up ${project.sessions.length} sessions`,
    );

    // Stop all agents and close each session's LiveKit room before deleting.
    // Without the room close, a participant still on the call sits in a room
    // LiveKit never tears down and whose session disappears from under it (#1047).
    for (const session of project.sessions) {
      this.logger.log(`Stopping agents for session ${session.id}`);
      try {
        await this.agentsService.stopAllSessionAgents(session.id);
      } catch (error) {
        this.logger.warn(
          `Failed to stop agents for session ${session.id}: ${error.message}`,
        );
        // Continue with deletion even if agent stop fails
      }

      const roomName = session.room?.livekitRoomName;
      if (roomName) {
        try {
          await this.livekit.deleteRoom(roomName);
        } catch (error) {
          this.logger.warn(
            `Failed to delete LiveKit room ${roomName} for session ${session.id}: ${error.message}`,
          );
        }
      }
    }

    // Now delete the project - Prisma cascade will delete sessions, invitations, etc.
    await this.prisma.project.delete({
      where: { id },
    });

    this.logger.log(
      `Project ${id} deleted - all agents stopped, all data removed`,
    );

    return { message: 'Project deleted successfully' };
  }

  /**
   * Update public project configuration
   * Allows configuring a project as public with agent, visualizer, and expiration settings.
   * `callerId` is the member saving it; only the owner may bind connectors
   * (see checkPublicBindings).
   */
  async updatePublicConfig(id: string, dto: UpdatePublicConfigDto, callerId: string) {
    const project = await this.prisma.project.findUnique({
      where: { id },
    });

    if (!project) {
      throw new NotFoundException(`Project with ID ${id} not found`);
    }

    // Validate agent type if provided
    if (dto.agentTypeId) {
      const agentType = await this.prisma.agentType.findUnique({
        where: { id: dto.agentTypeId },
      });
      if (!agentType) {
        throw new NotFoundException(`Agent type with ID ${dto.agentTypeId} not found`);
      }
    }

    // Build the update data
    const updateData: any = {
      isPublic: dto.isPublic,
    };

    // Only set public-specific fields if making the project public
    if (dto.isPublic) {
      if (dto.agentTypeId !== undefined) {
        updateData.publicAgentTypeId = dto.agentTypeId;
      }
      if (dto.agentConfig !== undefined) {
        updateData.publicAgentConfig = dto.agentConfig;
      }
      if (dto.visualizerType !== undefined) {
        updateData.publicVisualizerType = dto.visualizerType;
      }
      if (dto.visualizerLocked !== undefined) {
        updateData.publicVisualizerLocked = dto.visualizerLocked;
      }
      if (dto.expiresAt !== undefined) {
        updateData.publicExpiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
      }
      if (dto.enabled !== undefined) {
        updateData.publicEnabled = dto.enabled;
      }
      if (dto.maxSessionDurationSeconds !== undefined) {
        updateData.publicMaxSessionDurationSeconds = dto.maxSessionDurationSeconds;
      }
      if (dto.welcomeMessage !== undefined) {
        updateData.publicWelcomeMessage = dto.welcomeMessage?.trim() || null;
      }
      await this.checkPublicBindings(project, dto, callerId);
      await this.checkPublicPlans(project, dto);
    } else {
      // When making private, optionally clear public config
      // Keep the publicToken so it can be re-enabled without losing the link
      updateData.publicEnabled = false;
    }

    // Attach the survey before the project write below, so a refused template
    // or a project that already has survey runs leaves nothing half-saved.
    if (dto.isPublic && dto.surveyTemplateId !== undefined) {
      await this.projectSurveys.useTemplate(id, callerId, dto.surveyTemplateId);
    }

    const updatedProject = await this.prisma.project.update({
      where: { id },
      data: updateData,
      include: {
        publicAgentType: {
          select: {
            id: true,
            name: true,
            slug: true,
            icon: true,
          },
        },
      },
    });

    this.logger.log(
      `Updated public config for project ${id}: isPublic=${dto.isPublic}`,
    );

    return updatedProject;
  }

  /**
   * Public agents run as the owner, with the owner's connectors. So only the
   * owner may bind connectors to the public setup, whatever the agent type, and
   * only the owner may move existing bindings to another agent type. Then the
   * owner's deploy check runs, so a setup that cannot run fails here, not when
   * a visitor joins.
   *
   * A member may still save a setup without bindings. That replaces the stored
   * setup, so the owner's bindings are cleared, not carried over to a setup the
   * owner didn't choose.
   */
  private async checkPublicBindings(
    project: { id: string; publicAgentTypeId: string | null; publicAgentConfig: unknown },
    dto: UpdatePublicConfigDto,
    callerId: string,
  ): Promise<void> {
    const ownerId = await this.ownerIdOf(project.id);
    const isOwner = ownerId !== null && callerId === ownerId;

    const stored =
      ((project.publicAgentConfig as { connectorBindings?: { connectorId: string; slot?: string }[] } | null)
        ?.connectorBindings) ?? [];
    const typeChanged =
      dto.agentTypeId !== undefined && dto.agentTypeId !== project.publicAgentTypeId;
    const bindings = dto.agentConfig !== undefined ? dto.agentConfig.connectorBindings : stored;

    const bindsNow = dto.agentConfig !== undefined && (bindings?.length ?? 0) > 0;
    const movesStored = dto.agentConfig === undefined && typeChanged && stored.length > 0;
    if ((bindsNow || movesStored) && !isOwner) {
      throw new ForbiddenException('Only the project owner can bind connectors to the public agent');
    }

    const agentTypeId = dto.agentTypeId ?? project.publicAgentTypeId;
    if (ownerId && agentTypeId && (dto.agentConfig !== undefined || typeChanged)) {
      await this.agentsService.checkDeployable(agentTypeId, ownerId, project.id, bindings);
    }
  }

  /**
   * Companion mode and the plans it offers only make sense if the agent type
   * actually declares companion support, and each plan id is one the owner
   * can run — the agent always spawns as the project owner (see
   * checkPublicBindings), never as whoever saves this config. Unchecked, a
   * wrong save here only fails once a participant joins and the public link
   * breaks, with nothing reported at save time. REST and MCP both go through
   * this method, so they share the refusal.
   */
  private async checkPublicPlans(
    project: { id: string; publicAgentTypeId: string | null },
    dto: UpdatePublicConfigDto,
  ): Promise<void> {
    const agentConfig = dto.agentConfig;
    if (!agentConfig) {
      return;
    }

    if (agentConfig.mode === 'companion') {
      const agentTypeId = dto.agentTypeId ?? project.publicAgentTypeId;
      const agentType = agentTypeId
        ? await this.prisma.agentType.findUnique({
            where: { id: agentTypeId },
            select: AGENT_TYPE_MANIFEST_SELECT,
          })
        : null;
      const modes = agentType
        ? resolveAgentRequirements(manifestOfAgentType(agentType)).plans?.modes
        : undefined;
      if (!modes?.includes('companion')) {
        throw new BadRequestException('This agent type does not support companion mode');
      }
    }

    if (agentConfig.availablePlanIds?.length) {
      const owner = await this.prisma.projectMembership.findFirst({
        where: { projectId: project.id, role: 'OWNER' },
        select: { userId: true },
      });
      const ownerId = owner?.userId ?? null;
      for (const planId of agentConfig.availablePlanIds) {
        const template = ownerId
          ? await this.prisma.planTemplate.findUnique({ where: { id: planId } })
          : null;
        if (!template || template.userId !== ownerId) {
          throw new BadRequestException(`Plan ${planId} is not available to the project owner`);
        }
      }
    }
  }

  /**
   * Get the public link for a project
   * Returns the full URL for sharing
   */
  async getPublicLink(id: string, baseUrl: string) {
    const project = await this.prisma.project.findUnique({
      where: { id },
      select: {
        isPublic: true,
        publicToken: true,
        publicEnabled: true,
      },
    });

    if (!project) {
      throw new NotFoundException(`Project with ID ${id} not found`);
    }

    if (!project.isPublic || !project.publicToken) {
      return { publicLink: null };
    }

    return {
      publicLink: `${baseUrl}/p/${project.publicToken}`,
      isEnabled: project.publicEnabled,
    };
  }
}
