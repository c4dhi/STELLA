import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { SurveyContent } from './survey-content.js';
import { Answers } from './survey-logic.js';
import {
  answerGroups,
  funnel,
  journey,
  overview,
  participantLabel,
  participantRow,
  questionSummaries,
  ResultRun,
  sessionEndings,
  sessionSeconds,
  stopReasons,
  transcriptLines,
} from './survey-results.js';

/** What was said: final user speech and text, and the agent's replies. */
const CHAT_TYPES = ['user_text', 'transcript', 'transcript_chunk', 'agent_text'];

export interface ResultsFilter {
  surveyId?: string;
  /** ISO dates; a run counts when it started in [from, to]. */
  from?: string;
  to?: string;
}

const runSelect = {
  id: true,
  status: true,
  outcome: true,
  surveyVersion: true,
  answers: true,
  sessionEnding: true,
  stopReason: true,
  sessionId: true,
  startedAt: true,
  finishedAt: true,
  projectSurveyId: true,
  deviceType: true,
  urlParams: true,
  participantCode: true,
  invitation: { select: { participantName: true } },
  events: { orderBy: { at: 'asc' }, select: { type: true, pageId: true, at: true, data: true } },
} satisfies Prisma.SurveyRunSelect;

type RunRow = Prisma.SurveyRunGetPayload<{ select: typeof runSelect }>;

const asRun = (r: RunRow): ResultRun => ({ ...r, answers: (r.answers ?? {}) as Answers });

/** The URL parameters kept from the participant's link (#1187), e.g. PROLIFIC_PID. */
const paramsOf = (r: RunRow): Record<string, string> =>
  r.urlParams && typeof r.urlParams === 'object' && !Array.isArray(r.urlParams) ? (r.urlParams as Record<string, string>) : {};

/**
 * The results of a project's surveys (#1188). Fetches runs with their journey
 * and the survey versions they saw; the counting is in survey-results.ts.
 */
@Injectable()
export class SurveyResultsService {
  constructor(private prisma: PrismaService) {}

  /** Every survey copy in the project that participants can go through, with how many started it. */
  async surveys(projectId: string) {
    const copies = await this.prisma.projectSurvey.findMany({
      where: { projectId },
      orderBy: [{ scope: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        scope: true,
        createdAt: true,
        invitations: { select: { participantName: true }, take: 1 },
        _count: { select: { runs: true } },
      },
    });
    return copies
      .filter((c) => c.scope === 'PROJECT' || c._count.runs > 0)
      .map((c) => ({
        id: c.id,
        scope: c.scope,
        label: c.scope === 'PROJECT' ? 'Public link' : `Invitation: ${c.invitations[0]?.participantName ?? 'removed'}`,
        runs: c._count.runs,
      }));
  }

  private async pick(projectId: string, surveyId?: string) {
    const copy = await this.prisma.projectSurvey.findFirst({
      where: surveyId ? { id: surveyId, projectId } : { projectId, scope: 'PROJECT' },
      select: { id: true, content: true, version: true },
    });
    if (!copy) throw new NotFoundException(surveyId ? 'Survey not found in this project' : 'This project has no survey');
    return copy;
  }

  /** Each version's content the runs saw, so a participant's pages read as they saw them. */
  private async versions(projectSurveyId: string, versions: number[]) {
    const rows = await this.prisma.projectSurveyVersion.findMany({
      where: { projectSurveyId, version: { in: [...new Set(versions)] } },
      select: { version: true, content: true },
    });
    return new Map(rows.map((v) => [v.version, v.content as unknown as SurveyContent]));
  }

  async results(projectId: string, filter: ResultsFilter) {
    const copy = await this.pick(projectId, filter.surveyId);
    const content = copy.content as unknown as SurveyContent;
    const startedAt: Prisma.DateTimeFilter = {};
    if (filter.from) startedAt.gte = new Date(filter.from);
    if (filter.to) startedAt.lte = new Date(filter.to);
    const rows = await this.prisma.surveyRun.findMany({
      where: { projectId, projectSurveyId: copy.id, ...(filter.from || filter.to ? { startedAt } : {}) },
      orderBy: { startedAt: 'desc' },
      select: runSelect,
    });
    const runs = rows.map(asRun);
    const seen = await this.versions(copy.id, runs.map((r) => r.surveyVersion));
    return {
      surveyId: copy.id,
      // Summaries and the funnel use the current version's questions; answers
      // to a component that exists in it count whatever version they came from.
      surveyVersion: copy.version,
      overview: overview(runs),
      funnel: funnel(content, runs),
      sessionEndings: sessionEndings(runs),
      stopReasons: stopReasons(content, runs),
      questions: questionSummaries(content, runs),
      // The kept parameters' names, in the order first seen: one column each.
      paramNames: [...new Set(rows.flatMap((r) => Object.keys(paramsOf(r))))],
      participants: rows.map((r, i) => ({
        ...participantRow(seen.get(r.surveyVersion) ?? content, runs[i]),
        invitedAs: r.invitation?.participantName ?? null,
        params: paramsOf(r),
        participantCode: r.participantCode,
      })),
    };
  }

  /** One participant: their journey, their answers by page, and their session's numbers. */
  async participant(projectId: string, runId: string) {
    const row = await this.prisma.surveyRun.findFirst({ where: { id: runId, projectId }, select: runSelect });
    if (!row) throw new NotFoundException('Participant not found in this project');
    const run = asRun(row);
    const content =
      (await this.versions(row.projectSurveyId, [row.surveyVersion])).get(row.surveyVersion) ??
      ((await this.pick(projectId, row.projectSurveyId)).content as unknown as SurveyContent);
    return {
      id: run.id,
      label: participantLabel(run.id),
      surveyId: row.projectSurveyId,
      surveyVersion: run.surveyVersion,
      status: run.status,
      outcome: run.outcome,
      sessionEnding: run.sessionEnding,
      sessionSeconds: sessionSeconds(run),
      stopReason: run.stopReason,
      startedAt: run.startedAt.toISOString(),
      finishedAt: run.finishedAt?.toISOString() ?? null,
      deviceType: row.deviceType,
      invitedAs: row.invitation?.participantName ?? null,
      params: paramsOf(row),
      participantCode: row.participantCode,
      sessionId: run.sessionId,
      journey: journey(content, run),
      answers: answerGroups(content, run),
      session: run.sessionId ? await this.sessionNumbers(run.sessionId) : null,
    };
  }

  /**
   * The conversation as the participant had it: what they and the agent said,
   * final lines only, plus the counts the results show beside it. Response
   * times and plan progress come from the session's analytics endpoint.
   */
  private async sessionNumbers(sessionId: string) {
    const [messages, agentErrors] = await Promise.all([
      this.prisma.message.findMany({
        where: { sessionId, messageType: { in: CHAT_TYPES } },
        orderBy: { timestamp: 'asc' },
        select: { role: true, messageType: true, content: true, timestamp: true, metadata: true },
      }),
      this.prisma.agentInstance.count({ where: { sessionId, status: 'FAILED' } }),
    ]);
    const transcript = transcriptLines(messages);
    return {
      sessionId,
      turns: transcript.filter((l) => l.speaker === 'participant').length,
      agentErrors,
      transcript,
    };
  }
}
