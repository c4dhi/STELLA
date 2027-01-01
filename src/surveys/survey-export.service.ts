import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import { emptySurveyContent, SurveyContent } from './survey-content.js';
import { Answers } from './survey-logic.js';
import {
  codebookCsv,
  columnsOf,
  mergeColumns,
  rowOf,
  sessionSecondsOf,
  toCsv,
  urlParamKeysOf,
  FIXED_KEYS,
} from './survey-export.js';

/** One project's survey export: a CSV with one row per participant, and its codebook (#1189). */
@Injectable()
export class SurveyExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async build(
    projectId: string,
  ): Promise<{ csv: string; codebookCsv: string; rowCount: number }> {
    const runs = await this.prisma.surveyRun.findMany({
      where: { projectId },
      orderBy: { startedAt: 'asc' },
      include: {
        events: { orderBy: { at: 'asc' }, select: { type: true, data: true } },
      },
    });

    // Each run's own survey version, so a later edit to the survey never
    // relabels what an earlier participant actually saw. Cached: most runs
    // in a study share the same (copy, version).
    const versionCache = new Map<string, SurveyContent>();
    const contentOf = async (
      projectSurveyId: string,
      version: number,
    ): Promise<SurveyContent> => {
      const cacheKey = `${projectSurveyId}:${version}`;
      const cached = versionCache.get(cacheKey);
      if (cached) return cached;
      const saved = await this.prisma.projectSurveyVersion.findUnique({
        where: { projectSurveyId_version: { projectSurveyId, version } },
        select: { content: true },
      });
      const content =
        (saved?.content as unknown as SurveyContent) ?? emptySurveyContent();
      versionCache.set(cacheKey, content);
      return content;
    };
    const contents = await Promise.all(
      runs.map((r) => contentOf(r.projectSurveyId, r.surveyVersion)),
    );

    const columns = mergeColumns(contents.map(columnsOf));
    const urlParamKeys = urlParamKeysOf(contents);

    const sessionIds = runs
      .map((r) => r.sessionId)
      .filter((id): id is string => !!id);
    const counts = sessionIds.length
      ? await this.prisma.message.groupBy({
          by: ['sessionId'],
          where: { sessionId: { in: sessionIds } },
          _count: { _all: true },
        })
      : [];
    const messageCountBySession = new Map(
      counts.map((c) => [c.sessionId, c._count._all]),
    );

    const frontendUrl = (
      this.config.get<string>('PUBLIC_FRONTEND_URL') || 'http://localhost:8080'
    ).replace(/\/+$/, '');

    const rows = runs.map((run, i) =>
      rowOf(contents[i], columns, urlParamKeys, {
        id: run.id,
        status: run.status,
        outcome: run.outcome,
        sessionEnding: run.sessionEnding,
        deviceType: run.deviceType,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        answers: run.answers as unknown as Answers,
        urlParams: run.urlParams as unknown as Record<string, string>,
        participantCode: run.participantCode,
        sessionSeconds: sessionSecondsOf(run.events),
        messageCount: run.sessionId
          ? (messageCountBySession.get(run.sessionId) ?? 0)
          : null,
        transcriptUrl: run.sessionId
          ? `${frontendUrl}/session/${run.sessionId}`
          : null,
      }),
    );

    const headers = [
      ...FIXED_KEYS,
      ...urlParamKeys.map((n) => `url_${n}`),
      ...columns.map((c) => c.key),
    ];
    return {
      csv: toCsv(headers, rows),
      codebookCsv: codebookCsv(columns, urlParamKeys),
      rowCount: rows.length,
    };
  }
}
