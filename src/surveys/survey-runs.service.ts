import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, SurveyRun } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { PublicProjectsService } from '../public-projects/public-projects.service.js';
import { SESSION_ENDING_KEY, SessionEnding, SurveyContent } from './survey-content.js';
import { Answers } from './survey-logic.js';
import {
  ShownOrders,
  backTarget,
  checkPage,
  deviceTypeFrom,
  firstPageId,
  nextPageId,
  pageAfterSession,
  pageAnswerKeys,
  renderPage,
} from './survey-run.js';

/** What the participant's browser is told about where they are. */
export type RunView =
  | { step: 'page'; token: string; page: unknown; answers: Answers; canGoBack: boolean; texts: SurveyContent['settings']['texts']; showNoAnswer: boolean; conditionAnswers: Answers; progress: null }
  | {
      step: 'session';
      token: string;
      title: string;
      intro: string;
      sessionId: string | null;
      /** The conversation was started; coming back here means the participant left it or lost it. */
      started: boolean;
      /** Whether they may go back into it (the session page's setting), or move on as connection_lost. */
      allowResume: boolean;
      joinPath: string | null;
      publicToken: string | null;
    }
  | { step: 'finished'; token: string; outcome: string | null };

const asJson = (v: unknown) => v as Prisma.InputJsonValue;

/**
 * A participant going through a survey (#1185). The run is reached by one
 * link (/s/:token) and is the one participant record that ties their answers
 * to their session. Every rule lives in survey-run.ts; this service loads the
 * survey version the participant started with, applies a step, and saves.
 */
@Injectable()
export class SurveyRunsService {
  private readonly logger = new Logger(SurveyRunsService.name);

  constructor(
    private prisma: PrismaService,
    private publicProjects: PublicProjectsService,
  ) {}

  // ─── Starting ──────────────────────────────────────────────────────────

  /** A new participant opens a public link whose project has a survey. */
  async startPublic(publicToken: string, userAgent?: string): Promise<{ token: string }> {
    const project = await this.prisma.project.findUnique({ where: { publicToken } });
    if (!project || !project.isPublic || !project.publicEnabled) throw new NotFoundException('Public project not found');
    if (project.publicExpiresAt && new Date() > project.publicExpiresAt) {
      throw new BadRequestException('This public project link has expired');
    }
    const survey = await this.prisma.projectSurvey.findFirst({ where: { projectId: project.id, scope: 'PROJECT' } });
    if (!survey) throw new NotFoundException('This public project has no survey');
    const run = await this.create(project.id, survey.id, survey.version, null, userAgent);
    return { token: run.token };
  }

  /** An invited participant opens their link; their invitation has a survey. One run per invitation. */
  async forInvitation(invitationToken: string, userAgent?: string): Promise<{ token: string }> {
    const invitation = await this.prisma.invitation.findUnique({
      where: { token: invitationToken },
      include: { session: { select: { projectId: true } }, survey: true, surveyRun: true },
    });
    if (!invitation || !invitation.survey) throw new NotFoundException('This invitation has no survey');
    if (invitation.status === 'REVOKED' || invitation.status === 'EXPIRED') {
      throw new BadRequestException('This invitation is no longer valid');
    }
    if (invitation.surveyRun) return { token: invitation.surveyRun.token };
    const run = await this.create(invitation.session.projectId, invitation.survey.id, invitation.survey.version, invitation.id, userAgent);
    return { token: run.token };
  }

  private async create(projectId: string, surveyId: string, version: number, invitationId: string | null, userAgent?: string) {
    const content = await this.contentOf(surveyId, version);
    const first = firstPageId(content);
    try {
      return await this.prisma.surveyRun.create({
        data: {
          projectId,
          projectSurveyId: surveyId,
          surveyVersion: version,
          invitationId,
          currentPageId: first,
          history: asJson(first ? [first] : []),
          status: first ? 'IN_PROGRESS' : 'FINISHED',
          outcome: first ? null : 'completed',
          finishedAt: first ? null : new Date(),
          deviceType: deviceTypeFrom(userAgent),
        },
      });
    } catch (e) {
      // Two tabs opening one invitation at once: the second gets the first's run.
      if (invitationId && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        return this.prisma.surveyRun.findUniqueOrThrow({ where: { invitationId } });
      }
      throw e;
    }
  }

  // ─── Loading ───────────────────────────────────────────────────────────

  private async contentOf(surveyId: string, version: number): Promise<SurveyContent> {
    const v = await this.prisma.projectSurveyVersion.findUnique({
      where: { projectSurveyId_version: { projectSurveyId: surveyId, version } },
    });
    if (!v) throw new NotFoundException('Survey version not found');
    return v.content as unknown as SurveyContent;
  }

  private async load(token: string) {
    const run = await this.prisma.surveyRun.findUnique({
      where: { token },
      include: { invitation: { select: { token: true, sessionId: true } }, project: { select: { publicToken: true } } },
    });
    if (!run) throw new NotFoundException('Survey not found');
    return { run, content: await this.contentOf(run.projectSurveyId, run.surveyVersion) };
  }

  /** Where the participant is now. Opening the link again resumes here. */
  async view(token: string): Promise<RunView> {
    const { run, content } = await this.load(token);
    return this.viewOf(run, content);
  }

  private async viewOf(
    run: SurveyRun & { invitation: { token: string; sessionId: string } | null; project: { publicToken: string | null } },
    content: SurveyContent,
  ): Promise<RunView> {
    if (run.status === 'FINISHED' || !run.currentPageId) {
      return { step: 'finished', token: run.token, outcome: run.outcome };
    }
    const page = content.pages.find((p) => p.id === run.currentPageId);
    if (!page) return { step: 'finished', token: run.token, outcome: run.outcome };
    if (page.kind === 'session') {
      // A public participant's invitation is made when the conversation starts.
      const invitationToken =
        run.invitation?.token ??
        (run.sessionId
          ? (await this.prisma.invitation.findFirst({ where: { sessionId: run.sessionId }, orderBy: { createdAt: 'asc' }, select: { token: true } }))?.token
          : undefined);
      return {
        step: 'session',
        token: run.token,
        title: page.title,
        intro: page.session?.intro ?? '',
        sessionId: run.sessionId,
        started: run.status === 'IN_SESSION',
        allowResume: page.session?.allowResume ?? true,
        joinPath: invitationToken ? `/join/${invitationToken}` : null,
        publicToken: run.invitation ? null : run.project.publicToken,
      };
    }
    const answers = run.answers as Answers;
    const known = run.shownOrders as ShownOrders;
    const { page: shown, shownOrders, conditionAnswers } = renderPage(page, answers, run.id, known);
    // Store the order this participant sees the first time they see it.
    const fresh = Object.keys(shownOrders).filter((k) => !known[k]);
    if (fresh.length) {
      await this.prisma.surveyRun.update({
        where: { id: run.id },
        data: { shownOrders: asJson({ ...known, ...shownOrders }) },
      });
    }
    const keys = new Set(pageAnswerKeys(page));
    return {
      step: 'page',
      token: run.token,
      page: { ...shown, session: undefined },
      answers: Object.fromEntries(Object.entries(answers).filter(([k]) => keys.has(k))),
      canGoBack: backTarget(content, run.history as string[]) !== null,
      texts: content.settings.texts,
      showNoAnswer: content.settings.showNoAnswer,
      // Earlier answers a same-page condition also checks (see renderPage).
      conditionAnswers,
      // Never a page count: conditions can hide pages (#1184).
      progress: null,
    };
  }

  // ─── Steps ─────────────────────────────────────────────────────────────

  /**
   * The participant pressed Continue on a page. Problems come back without
   * moving on; reminders come back once. Declining consent ends the survey.
   */
  async submit(token: string, pageId: string, submitted: Record<string, unknown>, acknowledged: boolean) {
    const { run, content } = await this.load(token);
    if (run.status !== 'IN_PROGRESS' || run.currentPageId !== pageId) {
      throw new ConflictException('This page is no longer the current one; reload to continue');
    }
    const page = content.pages.find((p) => p.id === pageId)!;
    if (page.kind === 'session') throw new BadRequestException('Start the conversation from this page');

    const answers = run.answers as Answers;
    const check = checkPage(content, page, answers, submitted ?? {}, acknowledged);
    if (Object.keys(check.errors).length || check.reminders.length) {
      return { ok: false as const, errors: check.errors, reminders: check.reminders };
    }
    // This page's answers replace what was stored for it (a Back and change).
    const merged: Answers = { ...answers };
    for (const k of pageAnswerKeys(page)) delete merged[k];
    Object.assign(merged, check.accepted);

    if (check.declinedConsent) {
      await this.prisma.surveyRun.update({
        where: { id: run.id },
        data: { answers: asJson(merged), status: 'FINISHED', outcome: 'declined_consent', finishedAt: new Date(), currentPageId: null },
      });
      return { ok: true as const, view: await this.view(token) };
    }

    const next = nextPageId(content, pageId, merged);
    const history = run.history as string[];
    await this.prisma.surveyRun.update({
      where: { id: run.id },
      data: next
        ? { answers: asJson(merged), currentPageId: next, history: asJson([...history, next]) }
        : { answers: asJson(merged), status: 'FINISHED', outcome: run.outcome ?? 'completed', finishedAt: new Date(), currentPageId: null },
    });
    return { ok: true as const, view: await this.view(token) };
  }

  /** Back to the previous page seen, within the same part of the survey. */
  async back(token: string) {
    const { run, content } = await this.load(token);
    if (run.status !== 'IN_PROGRESS') throw new ConflictException('Nothing to go back to');
    const history = run.history as string[];
    const target = backTarget(content, history);
    if (!target) throw new ConflictException("You can't go back from this page");
    await this.prisma.surveyRun.update({
      where: { id: run.id },
      data: { currentPageId: target, history: asJson(history.slice(0, -1)) },
    });
    return this.view(token);
  }

  /**
   * The participant starts the conversation from the session page. An invited
   * participant joins their invitation's session. A public participant gets a
   * new session now, so nobody who leaves before this costs an agent.
   */
  async startSession(token: string) {
    const { run, content } = await this.load(token);
    const page = content.pages.find((p) => p.id === run.currentPageId);
    if (!page || page.kind !== 'session') throw new ConflictException('The conversation is not the current step');
    if (run.status === 'IN_SESSION') return this.waitForSession(token, run.id);

    // Claim the start first, so two clicks (or two tabs) start one session.
    const claimed = await this.prisma.surveyRun.updateMany({
      where: { id: run.id, status: 'IN_PROGRESS', currentPageId: page.id },
      data: { status: 'IN_SESSION', sessionId: run.invitation?.sessionId ?? null },
    });
    if (claimed.count === 0) return this.waitForSession(token, run.id);

    let sessionId: string;
    if (run.invitation) {
      sessionId = run.invitation.sessionId;
    } else {
      try {
        if (!run.project.publicToken) throw new BadRequestException('This project has no public link');
        ({ sessionId } = await this.publicProjects.startJoinPublicProject(run.project.publicToken, { viaSurvey: true }));
      } catch (e) {
        // Couldn't start: give the participant the button back.
        await this.prisma.surveyRun.update({ where: { id: run.id }, data: { status: 'IN_PROGRESS', sessionId: null } });
        throw e;
      }
      await this.prisma.surveyRun.update({ where: { id: run.id }, data: { sessionId } });
    }
    this.logger.log(`Survey run ${run.id} started session ${sessionId}`);
    return this.view(token);
  }

  /**
   * Another request is starting this run's session: wait briefly for it to
   * be recorded, so this caller is sent to the same conversation.
   */
  private async waitForSession(token: string, runId: string) {
    for (let i = 0; i < 20; i++) {
      const r = await this.prisma.surveyRun.findUnique({ where: { id: runId }, select: { sessionId: true, status: true } });
      if (!r || r.sessionId || r.status !== 'IN_SESSION') break;
      await new Promise((res) => setTimeout(res, 250));
    }
    return this.view(token);
  }

  /**
   * The participant is back from the conversation. How it ended picks the
   * next page (the session page's routes) and is kept for conditions and the
   * results. History starts afresh, so Back can never cross the session.
   */
  async endSession(token: string, ending: SessionEnding) {
    const { run, content } = await this.load(token);
    if (run.status !== 'IN_SESSION') {
      // Reported twice (two tabs, a reload): the first report stands.
      if (run.sessionEnding) return this.view(token);
      throw new ConflictException('The conversation has not started');
    }
    const answers = { ...(run.answers as Answers), [SESSION_ENDING_KEY]: ending };
    const next = pageAfterSession(content, ending, answers);
    await this.prisma.surveyRun.update({
      where: { id: run.id },
      data: next
        ? { status: 'IN_PROGRESS', sessionEnding: ending, answers: asJson(answers), currentPageId: next, history: asJson([next]) }
        : { status: 'FINISHED', sessionEnding: ending, answers: asJson(answers), currentPageId: null, outcome: 'completed', finishedAt: new Date() },
    });
    return this.view(token);
  }

  /** The survey run whose conversation is this session, if any. */
  async tokenForSession(sessionId: string): Promise<string | null> {
    const run = await this.prisma.surveyRun.findFirst({ where: { sessionId }, select: { token: true } });
    return run?.token ?? null;
  }
}
