import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { SurveyContent } from './survey-content.js';
import { retentionCutoff } from './survey-privacy.js';

export interface ParticipantDeleted {
  deleted: true;
  /** The conversation went too: its transcript, participants and invitation. */
  sessionDeleted: boolean;
  /** Why the session was kept, when it was. */
  sessionKept?: string;
}

/**
 * Deleting a participant's survey data (#1191): by hand, and when a survey's
 * retention runs out. Deleting a session or invitation elsewhere deletes the
 * survey record with it (a cascade in the schema).
 */
@Injectable()
export class SurveyDataService {
  private readonly logger = new Logger(SurveyDataService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
  ) {}

  /**
   * One participant, everything: their answers and journey, and their
   * session with its transcript unless another participant's survey record
   * shares it, in which case only their own record goes.
   */
  async deleteParticipant(projectId: string, runId: string): Promise<ParticipantDeleted> {
    const run = await this.prisma.surveyRun.findFirst({
      where: { id: runId, projectId },
      select: {
        id: true,
        sessionId: true,
        invitation: { select: { id: true, sessionId: true, participantId: true } },
      },
    });
    if (!run) throw new NotFoundException('Survey participant not found');

    const sessionId = run.sessionId ?? run.invitation?.sessionId ?? null;
    let sessionKept: string | undefined;
    if (sessionId) {
      const others = await this.prisma.surveyRun.count({ where: { sessionId, id: { not: run.id } } });
      const otherInvites = await this.prisma.invitation.count({
        where: { sessionId, ...(run.invitation ? { id: { not: run.invitation.id } } : {}) },
      });
      if (others === 0 && otherInvites === 0) {
        // Stops its agents, then the cascade removes transcript, invitation and this record.
        await this.sessions.delete(sessionId);
      } else {
        sessionKept = 'Other participants share this session, so it was kept; only this participant\'s survey record was deleted.';
      }
    }
    // A session kept (or none at all): remove this record, and the invitation
    // if nobody ever joined with it. deleteMany, because the cascade may
    // already have removed it.
    await this.prisma.surveyRun.deleteMany({ where: { id: run.id } });
    if (sessionKept && run.invitation && !run.invitation.participantId) {
      await this.prisma.invitation.deleteMany({ where: { id: run.invitation.id } });
    }
    this.logger.log(`Deleted survey participant ${run.id} in project ${projectId}${sessionKept ? ' (session kept)' : ''}`);
    return { deleted: true, sessionDeleted: !!sessionId && !sessionKept, ...(sessionKept ? { sessionKept } : {}) };
  }

  /**
   * Each survey's retention (settings.retentionDays): a record is deleted that
   * many days after it finished, or after it was last touched when the
   * participant never finished. Sessions are not touched here.
   */
  @Cron('30 3 * * *')
  async applyRetention(now = new Date()): Promise<number> {
    const surveys = await this.prisma.projectSurvey.findMany({ select: { id: true, content: true } });
    let total = 0;
    for (const s of surveys) {
      const cutoff = retentionCutoff((s.content as unknown as SurveyContent)?.settings?.retentionDays, now);
      if (!cutoff) continue;
      const { count } = await this.prisma.surveyRun.deleteMany({
        where: {
          projectSurveyId: s.id,
          OR: [
            { status: 'FINISHED', finishedAt: { lt: cutoff } },
            { status: { not: 'FINISHED' }, updatedAt: { lt: cutoff } },
          ],
        },
      });
      total += count;
    }
    if (total) this.logger.log(`Retention deleted ${total} survey participant record(s)`);
    return total;
  }
}
