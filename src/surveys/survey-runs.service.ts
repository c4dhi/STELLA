import { keptParams, newParticipantCode, panelOf, panelOutcomeOf, participantCodeFor, redirectFor } from './survey-panel.js';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Cron } from '@nestjs/schedule';
import { Prisma, SurveyRun } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { PublicProjectsService } from '../public-projects/public-projects.service.js';
import { SESSION_ENDING_KEY, SessionEnding, SurveyContent } from './survey-content.js';
import { Answers } from './survey-logic.js';
import { consentProblem } from './survey-privacy.js';
import {
  ShownOrders,
  answersOnPath,
  backTarget,
  checkPage,
  deviceTypeFrom,
  firstPageId,
  nextPageId,
  outcomeOf,
  pageAfterSession,
  pageAnswerKeys,
  renderPage,
  resolveEnding,
  serverEndingOf,
  screensOut,
  stopReasonOf,
} from './survey-run.js';

/** Journey event types (#1186), in the order a participant usually meets them. */
export type JourneyEventType =
  | 'opened'
  | 'consented'
  | 'declined_consent'
  | 'page'
  | 'back'
  | 'session_started'
  | 'session_ended'
  | 'finished';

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
  | {
      step: 'finished';
      token: string;
      outcome: string | null;
      /** Where the survey sends this outcome (#1187); the page redirects there. */
      redirectUrl: string | null;
      /** Shown when the survey's settings show codes, with the outcome's prefix. */
      participantCode: string | null;
    };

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
  async startPublic(publicToken: string, userAgent?: string, query?: Record<string, unknown>): Promise<{ token: string }> {
    const project = await this.prisma.project.findUnique({ where: { publicToken } });
    if (!project || !project.isPublic || !project.publicEnabled) throw new NotFoundException('Public project not found');
    if (project.publicExpiresAt && new Date() > project.publicExpiresAt) {
      throw new BadRequestException('This public project link has expired');
    }
    const survey = await this.prisma.projectSurvey.findFirst({ where: { projectId: project.id, scope: 'PROJECT' } });
    if (!survey) throw new NotFoundException('This public project has no survey');
    const run = await this.create(project.id, survey.id, survey.version, null, userAgent, query);
    return { token: run.token };
  }

  /** An invited participant opens their link; their invitation has a survey. One run per invitation. */
  async forInvitation(invitationToken: string, userAgent?: string, query?: Record<string, unknown>): Promise<{ token: string }> {
    const invitation = await this.prisma.invitation.findUnique({
      where: { token: invitationToken },
      include: { session: { select: { projectId: true } }, survey: true, surveyRun: true },
    });
    if (!invitation || !invitation.survey) throw new NotFoundException('This invitation has no survey');
    if (invitation.status === 'REVOKED' || invitation.status === 'EXPIRED') {
      throw new BadRequestException('This invitation is no longer valid');
    }
    if (invitation.surveyRun) return { token: invitation.surveyRun.token };
    const run = await this.create(invitation.session.projectId, invitation.survey.id, invitation.survey.version, invitation.id, userAgent, query);
    return { token: run.token };
  }

  private async create(
    projectId: string,
    surveyId: string,
    version: number,
    invitationId: string | null,
    userAgent?: string,
    query?: Record<string, unknown>,
    attempt = 0,
  ): Promise<SurveyRun> {
    const content = await this.contentOf(surveyId, version);
    // Nothing is stored before consent (#1191): a survey that would store an
    // answer or start the conversation first is refused, not run.
    const problem = consentProblem(content);
    if (problem) throw new BadRequestException(`This survey can't be started yet. ${problem}`);
    const first = firstPageId(content);
    const via = invitationId ? 'invitation' : 'public_link';
    const urlParams = keptParams(panelOf(content.settings), query);
    try {
      const run = await this.prisma.surveyRun.create({
        data: {
          urlParams: asJson(urlParams),
          participantCode: newParticipantCode(),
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
          events: {
            create: [
              { type: 'opened', data: asJson({ via, deviceType: deviceTypeFrom(userAgent), params: Object.keys(urlParams) }) },
              ...(first ? [{ type: 'page', pageId: first }] : [{ type: 'finished', data: asJson({ outcome: 'completed' }) }]),
            ],
          },
        },
      });
      return run;
    } catch (e) {
      // Two tabs opening one invitation at once: the second gets the first's run.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const target = String((e.meta as { target?: unknown } | undefined)?.target ?? '');
        if (target.includes('participantCode') && attempt < 3) {
          return this.create(projectId, surveyId, version, invitationId, userAgent, query, attempt + 1);
        }
        if (invitationId) return this.prisma.surveyRun.findUniqueOrThrow({ where: { invitationId } });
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

  /** The end page: the redirect for this outcome and, if shown, the participant code (#1187). */
  private finishedView(run: SurveyRun, content: SurveyContent): RunView {
    const panel = panelOf(content.settings);
    const outcome = panelOutcomeOf(run.outcome);
    const code = outcome && run.participantCode ? participantCodeFor(run.participantCode, outcome) : null;
    return {
      step: 'finished',
      token: run.token,
      outcome: run.outcome,
      redirectUrl: outcome ? redirectFor(panel, outcome, run.urlParams as Record<string, string>, code ?? '') : null,
      participantCode: panel.showCode ? code : null,
    };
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
    if (run.status === 'FINISHED' || !run.currentPageId) return this.finishedView(run, content);
    const page = content.pages.find((p) => p.id === run.currentPageId);
    if (!page) return this.finishedView(run, content);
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

    const consents = page.components.filter((c) => c.type === 'consent');
    const allConsentIds = new Set(content.pages.flatMap((p) => p.components.filter((c) => c.type === 'consent').map((c) => c.id)));
    if (check.declinedConsent) {
      // Declining withdraws everything (#1191): only the consent values are
      // kept, not this page's other answers, nor answers given earlier (after
      // a Back, or before a second, later consent).
      const declined: Answers = {};
      for (const [k, v] of Object.entries(merged)) if (allConsentIds.has(k)) declined[k] = v;
      for (const c of consents) declined[c.id] = merged[c.id] === true;
      await this.prisma.surveyRun.update({
        where: { id: run.id },
        data: {
          answers: asJson(declined),
          status: 'FINISHED',
          outcome: 'declined_consent',
          finishedAt: new Date(),
          currentPageId: null,
          events: {
            create: [
              { type: 'declined_consent', pageId },
              { type: 'finished', data: asJson({ outcome: 'declined_consent' }) },
            ],
          },
        },
      });
      return { ok: true as const, view: await this.view(token) };
    }

    // Each consent given, with the version of its text this participant saw.
    const consented = consents
      .filter((c) => merged[c.id] === true && (run.answers as Answers)[c.id] !== true)
      .map((c) => ({
        type: 'consented',
        pageId,
        data: asJson({ componentId: c.id, consentVersion: c.type === 'consent' ? c.consentVersion : null, surveyVersion: run.surveyVersion }),
      }));
    const screened = screensOut(page, merged);
    const next = screened ? null : nextPageId(content, pageId, merged);
    const history = run.history as string[];
    if (!next) {
      const events = screened ? [...consented, { type: 'screened_out', pageId }] : consented;
      await this.finish(run.id, content, merged, run.sessionEnding as SessionEnding | null, { answers: asJson(merged) }, events);
    } else {
      await this.prisma.surveyRun.update({
        where: { id: run.id },
        data: {
          answers: asJson(merged),
          currentPageId: next,
          history: asJson([...history, next]),
          events: { create: [...consented, { type: 'page', pageId: next }] },
        },
      });
    }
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
      data: {
        currentPageId: target,
        history: asJson(history.slice(0, -1)),
        events: { create: { type: 'back', pageId: target, data: asJson({ from: run.currentPageId }) } },
      },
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
    await this.event(run.id, 'session_started', page.id, { sessionId });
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
   * The participant is back from the conversation and their browser says how
   * it ended. The server's own knowledge wins where it is certain (see
   * resolveEnding); both are kept. The ending picks the next page (the
   * session page's routes). History starts afresh, so Back can never cross
   * the session.
   */
  async endSession(token: string, reported: SessionEnding) {
    const { run, content } = await this.load(token);
    if (run.status !== 'IN_SESSION') {
      // Reported twice (two tabs, a reload), or the server ended it first: the first stands.
      if (run.sessionEnding) return this.view(token);
      throw new ConflictException('The conversation has not started');
    }
    await this.endSessionStep(run, content, reported);
    return this.view(token);
  }

  /**
   * A session closed. Participants still in its conversation never reported
   * back (they closed the tab, or lost the connection and didn't return), so
   * the server ends their conversation step itself. Opening their link later
   * continues the survey from the page that ending leads to.
   */
  @OnEvent('session.lifecycle.closed', { async: true })
  async onSessionClosed(payload: { sessionId: string }): Promise<void> {
    try {
      const runs = await this.prisma.surveyRun.findMany({ where: { sessionId: payload.sessionId, status: 'IN_SESSION' } });
      for (const run of runs) {
        const content = await this.contentOf(run.projectSurveyId, run.surveyVersion);
        await this.endSessionStep(run, content, null, 'session_closed');
        this.logger.log(`Survey run ${run.id}: session ${payload.sessionId} closed without a report; ended by the server`);
      }
    } catch (e) {
      this.logger.error(`Ending survey runs of closed session ${payload.sessionId} failed: ${(e as Error).message}`);
    }
  }

  /** How long a participant may be gone from the conversation before the server records it as lost (mockup 10). */
  static readonly GONE_GRACE_MS = 2 * 60 * 1000;

  /**
   * Participants who left the conversation without coming back to the survey,
   * while the session stays open (it is kept for them, and a paused agent
   * doesn't close it). After the grace period the server ends their step as
   * connection_lost. A sweep rather than timers, so a restart loses nothing.
   */
  @Cron('*/30 * * * * *')
  async endStepsOfParticipantsWhoLeft(now = new Date()): Promise<void> {
    try {
      const cutoff = new Date(now.getTime() - SurveyRunsService.GONE_GRACE_MS);
      const runs = await this.prisma.surveyRun.findMany({
        where: { status: 'IN_SESSION', session: { hasHumanParticipant: false, humanLeftAt: { lte: cutoff } } },
        include: { session: { select: { humanLeftAt: true } } },
      });
      for (const run of runs) {
        // Only a leave after this participant's conversation started counts.
        const started = await this.prisma.surveyRunEvent.findFirst({
          where: { runId: run.id, type: 'session_started' },
          orderBy: { at: 'desc' },
          select: { at: true },
        });
        if (!started || !run.session?.humanLeftAt || run.session.humanLeftAt < started.at) continue;
        const content = await this.contentOf(run.projectSurveyId, run.surveyVersion);
        await this.endSessionStep(run, content, null, 'participant_gone', run.session.humanLeftAt);
        this.logger.log(`Survey run ${run.id}: participant gone from session ${run.sessionId} for 2 min; ended by the server`);
      }
    } catch (e) {
      this.logger.error(`Sweeping survey runs whose participant left failed: ${(e as Error).message}`);
    }
  }

  /** Ends the conversation step once, whoever comes first: the participant's report or the session closing. */
  private async endSessionStep(
    run: SurveyRun,
    content: SurveyContent,
    reported: SessionEnding | null,
    /** Why the server ended it, when the participant didn't report. */
    serverCause?: 'session_closed' | 'participant_gone',
    /** When the conversation really ended, if before now (the participant left then). */
    endedAt: Date = new Date(),
  ) {
    const started = await this.prisma.surveyRunEvent.findFirst({
      where: { runId: run.id, type: 'session_started' },
      orderBy: { at: 'desc' },
      select: { at: true },
    });
    const server = await this.serverEnding(run.sessionId, started?.at ?? null, endedAt);
    const ending = resolveEnding(reported, server);
    const answers = { ...(run.answers as Answers), [SESSION_ENDING_KEY]: ending };
    const next = pageAfterSession(content, ending, answers);
    const ended = {
      type: 'session_ended',
      data: asJson({
        ending,
        reported,
        server,
        source: reported ? 'participant' : 'server',
        ...(serverCause && { serverCause }),
        durationSeconds: started ? Math.max(0, Math.round((endedAt.getTime() - started.at.getTime()) / 1000)) : null,
        endedAt: endedAt.toISOString(),
      }),
    };
    const endings = { sessionEnding: ending, reportedEnding: reported, serverEnding: server };
    // Only from IN_SESSION, so a report and a close racing each other end it once.
    if (next) {
      const moved = await this.prisma.surveyRun.updateMany({
        where: { id: run.id, status: 'IN_SESSION' },
        data: { status: 'IN_PROGRESS', ...endings, answers: asJson(answers), currentPageId: next, history: asJson([next]) },
      });
      if (moved.count) {
        await this.prisma.surveyRunEvent.createMany({
          data: [ended, { type: 'page', pageId: next }].map((e) => ({ ...e, runId: run.id })),
        });
      }
    } else {
      await this.finish(run.id, content, answers, ending, { ...endings, answers: asJson(answers) }, [ended], 'IN_SESSION');
    }
  }

  /**
   * What the server knows about how a session ended: its end reason, or an
   * agent that failed during this participant's conversation. A failed spawn
   * that was retried, or one from before they started, doesn't count; nor
   * does a failure while another agent is still running for them.
   */
  private async serverEnding(sessionId: string | null, startedAt: Date | null, endedAt: Date) {
    if (!sessionId) return null;
    const session = await this.prisma.session.findUnique({ where: { id: sessionId }, select: { endReason: true } });
    let agentFailed = false;
    if (startedAt) {
      const [failed, running] = await Promise.all([
        this.prisma.agentInstance.count({
          where: { sessionId, status: 'FAILED', stoppedAt: { gte: startedAt, lte: new Date(endedAt.getTime() + 60_000) } },
        }),
        this.prisma.agentInstance.count({ where: { sessionId, status: 'RUNNING' } }),
      ]);
      agentFailed = failed > 0 && running === 0;
    }
    return serverEndingOf(session?.endReason ?? null, agentFailed);
  }

  /**
   * The last page is done: the run gets its outcome and the participant's
   * reason for stopping, and keeps only the answers on the path they took.
   */
  private async finish(
    runId: string,
    content: SurveyContent,
    answers: Answers,
    ending: SessionEnding | null,
    extra: Prisma.SurveyRunUpdateManyMutationInput,
    events: { type: string; pageId?: string; data?: Prisma.InputJsonValue }[] = [],
    fromStatus: 'IN_PROGRESS' | 'IN_SESSION' = 'IN_PROGRESS',
  ) {
    const kept = answersOnPath(content, answers);
    const outcome = outcomeOf(content, ending);
    // From the kept answers: a reason question hidden by its condition has no answer there.
    const stopReason = stopReasonOf(content, kept);
    const done = await this.prisma.surveyRun.updateMany({
      where: { id: runId, status: fromStatus },
      data: { ...extra, answers: asJson(kept), status: 'FINISHED', outcome, stopReason, finishedAt: new Date(), currentPageId: null },
    });
    if (!done.count) return;
    await this.prisma.surveyRunEvent.createMany({
      data: [...events, { type: 'finished', data: asJson({ outcome, stopReason }) }].map((e) => ({ ...e, runId })),
    });
  }

  private async event(runId: string, type: JourneyEventType, pageId: string | null, data?: Record<string, unknown>) {
    await this.prisma.surveyRunEvent.create({ data: { runId, type, pageId, data: data ? asJson(data) : undefined } });
  }

  /** The survey run whose conversation is this session, if any. */
  async tokenForSession(sessionId: string): Promise<string | null> {
    const run = await this.prisma.surveyRun.findFirst({ where: { sessionId }, select: { token: true } });
    return run?.token ?? null;
  }
}
