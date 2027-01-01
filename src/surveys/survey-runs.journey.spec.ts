/**
 * #1186: each way a conversation ends is recorded with the right ending,
 * outcome, reason and journey, whether the participant reports it or the
 * server ends it because they never came back.
 */
import { SurveyRunsService } from './survey-runs.service.js';
import { fullSurvey } from './survey-fixture.js';

function survey() {
  const c = fullSurvey();
  c.pages[5].components = [
    { id: 'why', type: 'single_choice', question: 'Why did you stop?', answer: 'optional', order: 'as_entered', stopReason: true,
      options: [{ id: 'net', label: 'The connection dropped' }, { id: 'bored', label: 'I lost interest' }] } as any,
  ];
  return c;
}

/** Just enough of Prisma, in memory, for the run service. */
function fakeDb(opts: { endReason?: string | null } = {}) {
  // Agent instances: status and when they stopped (a failure is recorded as it happens).
  const agents: { status: string; stoppedAt: Date | null }[] = [];
  let n = 0;
  const runs: any[] = [];
  const events: any[] = [];
  const session: any = { id: 's1', endReason: opts.endReason ?? null, hasHumanParticipant: true, humanLeftAt: null as Date | null };
  const clock = { t: Date.now() - 600_000 };
  const now = () => new Date((clock.t += 1000));
  const match = (r: any, where: any) => Object.entries(where).every(([k, v]) => r[k] === v);
  const db: any = {
    surveyRun: {
      create: async ({ data }: any) => {
        const { events: ev, ...rest } = data;
        const r = { id: `r${++n}`, token: `t${n}`, sessionId: null, answers: {}, shownOrders: {}, outcome: null, sessionEnding: null, ...rest };
        runs.push(r);
        for (const e of ev.create) events.push({ ...e, runId: r.id, at: now() });
        return r;
      },
      findUnique: async ({ where }: any) => {
        const r = runs.find((x) => match(x, where));
        return r ? { ...r, invitation: { token: 'inv', sessionId: 's1' }, project: { publicToken: null } } : null;
      },
      findMany: async ({ where }: any) => {
        const { session: sw, ...rest } = where;
        return runs
          .filter((x) => match(x, rest))
          .filter(() => !sw || (session.hasHumanParticipant === sw.hasHumanParticipant && session.humanLeftAt && session.humanLeftAt <= sw.humanLeftAt.lte))
          .map((r) => ({ ...r, session: { humanLeftAt: session.humanLeftAt } }));
      },
      update: async ({ where, data }: any) => {
        const r = runs.find((x) => match(x, where));
        const { events: ev, ...rest } = data;
        Object.assign(r, rest);
        if (ev) for (const e of [].concat(ev.create)) events.push({ ...(e as any), runId: r.id, at: now() });
        return r;
      },
      updateMany: async ({ where, data }: any) => {
        const hit = runs.filter((x) => match(x, where));
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      },
    },
    surveyRunEvent: {
      create: async ({ data }: any) => events.push({ ...data, at: now() }),
      createMany: async ({ data }: any) => data.forEach((e: any) => events.push({ ...e, at: now() })),
      findFirst: async ({ where }: any) => [...events].reverse().find((e) => match(e, where)) ?? null,
    },
    projectSurveyVersion: { findUnique: async () => ({ content: survey() }) },
    invitation: { findFirst: async () => null },
    session: { findUnique: async () => ({ endReason: session.endReason }) },
    agentInstance: {
      count: async ({ where }: any) =>
        agents.filter((a) => a.status === where.status && (!where.stoppedAt || (a.stoppedAt && a.stoppedAt >= where.stoppedAt.gte && a.stoppedAt <= where.stoppedAt.lte))).length,
    },
  };
  return { db, runs, events, session, agents };
}

async function toConversation(service: SurveyRunsService, db: any) {
  const run = await db.surveyRun.create({
    data: { projectId: 'pr', projectSurveyId: 'ps', surveyVersion: 1, invitationId: 'i1', currentPageId: 'p1', history: ['p1'],
      status: 'IN_PROGRESS', deviceType: 'desktop', events: { create: [{ type: 'opened' }, { type: 'page', pageId: 'p1' }] } },
  });
  await service.submit(run.token, 'p1', { consent: true }, false);
  await service.submit(run.token, 'p2', { used: 'no', age: 40 }, true);
  await service.submit(run.token, 'p3', {}, false);
  await service.startSession(run.token);
  return run.token as string;
}

const types = (events: any[]) => events.map((e) => (e.pageId ? `${e.type}:${e.pageId}` : e.type));

describe('survey runs: each way a conversation ends (#1186)', () => {
  it('participant left: routed to the reason page, dropped out, reason kept', async () => {
    const { db, runs, events } = fakeDb({ endReason: 'everyone_left' });
    const service = new SurveyRunsService(db, {} as any);
    const token = await toConversation(service, db);
    await service.endSession(token, 'left');
    await service.submit(token, 'p6', { why: 'bored' }, false);
    expect(runs[0]).toMatchObject({ status: 'FINISHED', sessionEnding: 'left', reportedEnding: 'left', serverEnding: 'everyone_left',
      outcome: 'dropped_out', stopReason: 'I lost interest' });
    expect(types(events)).toEqual(['opened', 'page:p1', 'consented:p1', 'page:p2', 'page:p3', 'page:p4', 'session_started:p4',
      'session_ended', 'page:p6', 'finished']);
    const ended = events.find((e) => e.type === 'session_ended').data;
    expect(ended).toMatchObject({ ending: 'left', reported: 'left', source: 'participant' });
    expect(ended.durationSeconds).toBeGreaterThan(0);
  });

  it('time limit: the server wins over what the browser said', async () => {
    const { db, runs } = fakeDb({ endReason: 'time_limit' });
    const service = new SurveyRunsService(db, {} as any);
    const token = await toConversation(service, db);
    await service.endSession(token, 'connection_lost');
    expect(runs[0]).toMatchObject({ sessionEnding: 'time_limit', reportedEnding: 'connection_lost', serverEnding: 'time_limit',
      currentPageId: 'p5' /* no route for time_limit: the page after the conversation */ });
  });

  it('dropped connection, never back: the closed session ends the step', async () => {
    const { db, runs, events } = fakeDb({ endReason: 'everyone_left' });
    const service = new SurveyRunsService(db, {} as any);
    const token = await toConversation(service, db);
    await service.onSessionClosed({ sessionId: 's1' });
    expect(runs[0]).toMatchObject({ status: 'IN_PROGRESS', currentPageId: 'p6', sessionEnding: 'connection_lost', reportedEnding: null });
    expect(events.find((e) => e.type === 'session_ended').data).toMatchObject({ source: 'server', reported: null });
    // Coming back later: the late report doesn't change what was recorded.
    await service.endSession(token, 'left');
    expect(runs[0].sessionEnding).toBe('connection_lost');
    await service.submit(token, 'p6', { why: 'net' }, false);
    expect(runs[0]).toMatchObject({ outcome: 'failed', stopReason: 'The connection dropped' });
  });

  it('gone from a session that stays open: ended after 2 minutes, not before', async () => {
    const { db, runs, events, session } = fakeDb();
    const service = new SurveyRunsService(db, {} as any);
    await toConversation(service, db);
    session.hasHumanParticipant = false;
    session.humanLeftAt = new Date(Date.now() + 1000);
    await service.endStepsOfParticipantsWhoLeft(new Date(Date.now() + 60_000));
    expect(runs[0].status).toBe('IN_SESSION');
    await service.endStepsOfParticipantsWhoLeft(new Date(Date.now() + 3 * 60_000));
    expect(runs[0]).toMatchObject({ status: 'IN_PROGRESS', sessionEnding: 'connection_lost', currentPageId: 'p6' });
    expect(events.find((e) => e.type === 'session_ended').data).toMatchObject({ source: 'server', serverCause: 'participant_gone' });
    // The conversation lasted until they left, not until the sweep noticed.
    const started = events.find((e) => e.type === 'session_started').at.getTime();
    expect(events.find((e) => e.type === 'session_ended').data.durationSeconds).toBe(Math.round((session.humanLeftAt.getTime() - started) / 1000));
  });

  it('a leave from before this conversation started does not count', async () => {
    const { db, runs, session } = fakeDb();
    session.hasHumanParticipant = false;
    session.humanLeftAt = new Date(Date.now() - 3_600_000);
    const service = new SurveyRunsService(db, {} as any);
    await toConversation(service, db);
    await service.endStepsOfParticipantsWhoLeft(new Date(Date.now() + 3 * 60_000));
    expect(runs[0].status).toBe('IN_SESSION');
  });

  it('agent error: a failed agent counts even if the browser said otherwise', async () => {
    const { db, runs, agents } = fakeDb({ endReason: 'everyone_left' });
    const service = new SurveyRunsService(db, {} as any);
    const token = await toConversation(service, db);
    agents.push({ status: 'FAILED', stoppedAt: new Date() });
    await service.endSession(token, 'left');
    expect(runs[0]).toMatchObject({ sessionEnding: 'agent_error', serverEnding: 'agent_error' });
  });

  it('a failure from before the conversation (a retried spawn) does not count', async () => {
    const { db, runs, agents } = fakeDb({ endReason: 'everyone_left' });
    agents.push({ status: 'FAILED', stoppedAt: new Date(Date.now() - 3_600_000) });
    const service = new SurveyRunsService(db, {} as any);
    const token = await toConversation(service, db);
    await service.endSession(token, 'left');
    expect(runs[0]).toMatchObject({ sessionEnding: 'left', serverEnding: 'everyone_left' });
  });

  it('a failure while another agent is still running for them does not count', async () => {
    const { db, runs, agents } = fakeDb();
    const service = new SurveyRunsService(db, {} as any);
    const token = await toConversation(service, db);
    agents.push({ status: 'FAILED', stoppedAt: new Date() }, { status: 'RUNNING', stoppedAt: null });
    await service.endSession(token, 'left');
    expect(runs[0]).toMatchObject({ sessionEnding: 'left', serverEnding: null });
  });

  it('completed: outcome completed, and no reason asked', async () => {
    const { db, runs } = fakeDb({ endReason: 'completed' });
    const service = new SurveyRunsService(db, {} as any);
    const token = await toConversation(service, db);
    await service.endSession(token, 'completed');
    await service.submit(token, 'p5', { natural: 80 }, false);
    await service.submit(token, 'p6', {}, false);
    expect(runs[0]).toMatchObject({ status: 'FINISHED', outcome: 'completed', stopReason: null });
  });

  it('declined consent is recorded and ends the journey', async () => {
    const { db, runs, events } = fakeDb();
    const service = new SurveyRunsService(db, {} as any);
    const run = await db.surveyRun.create({
      data: { projectId: 'pr', projectSurveyId: 'ps', surveyVersion: 1, currentPageId: 'p1', history: ['p1'], status: 'IN_PROGRESS',
        events: { create: [{ type: 'opened' }] } },
    });
    await service.submit(run.token, 'p1', { consent: false }, false);
    expect(runs[0].outcome).toBe('declined_consent');
    expect(types(events)).toEqual(['opened', 'declined_consent:p1', 'finished']);
  });
});

describe('screening before the session (#1187)', () => {
  const screening = () => {
    const c: any = survey();
    c.pages[1].endSurveyIf = { match: 'all', rules: [{ questionId: 'used', op: 'equals', value: 'no' }] };
    return c;
  };
  async function upTo(service: SurveyRunsService, db: any, used: string) {
    db.projectSurveyVersion.findUnique = async () => ({ content: screening() });
    const run = await db.surveyRun.create({
      data: { projectId: 'pr', projectSurveyId: 'ps', surveyVersion: 1, invitationId: 'i1', currentPageId: 'p1', history: ['p1'],
        status: 'IN_PROGRESS', deviceType: 'desktop', events: { create: [{ type: 'opened' }, { type: 'page', pageId: 'p1' }] } },
    });
    await service.submit(run.token, 'p1', { consent: true }, false);
    await service.submit(run.token, 'p2', { used, age: 40 }, true);
    return run.token as string;
  }

  it('a page that screens out ends the survey as screened out, with the page in the journey', async () => {
    const { db, runs, events } = fakeDb();
    const service = new SurveyRunsService(db, {} as any);
    await upTo(service, db, 'no');
    expect(runs[0]).toMatchObject({ status: 'FINISHED', outcome: 'screened_out', sessionEnding: null });
    expect(runs[0].answers).toMatchObject({ consent: true, used: 'no', age: 40 });
    expect(types(events)).toEqual(['opened', 'page:p1', 'consented:p1', 'page:p2', 'screened_out:p2', 'finished']);
  });

  it('anyone else goes on to the next page', async () => {
    const { db, runs } = fakeDb();
    const service = new SurveyRunsService(db, {} as any);
    await upTo(service, db, 'yes');
    expect(runs[0]).toMatchObject({ status: 'IN_PROGRESS', currentPageId: 'p3' });
  });
});

describe('nothing is stored before consent (#1191)', () => {
  const publicDb = (content: any) => {
    const f = fakeDb();
    f.db.project = { findUnique: async () => ({ id: 'pr', isPublic: true, publicEnabled: true, publicExpiresAt: null }) };
    f.db.projectSurvey = { findFirst: async () => ({ id: 'ps', version: 1 }) };
    f.db.projectSurveyVersion.findUnique = async () => ({ content });
    return f;
  };

  it('refuses to start a survey that asks a question before consent, and stores nothing', async () => {
    const c: any = survey();
    c.pages.unshift({ id: 'p0', title: 'Screening', kind: 'questions', components: [{ id: 'q0', type: 'free_text', question: 'Name?', answer: 'optional' }] });
    const { db, runs } = publicDb(c);
    const service = new SurveyRunsService(db, {} as any);
    await expect(service.startPublic('pub')).rejects.toThrow(/can't be started yet.*Screening/);
    expect(runs).toHaveLength(0);
  });

  it('starts a survey that asks for consent first', async () => {
    const { db, runs } = publicDb(survey());
    const service = new SurveyRunsService(db, {} as any);
    await expect(service.startPublic('pub')).resolves.toEqual({ token: 't1' });
    expect(runs).toHaveLength(1);
  });

  it('keeps only the declined consent, not the other answers on its page', async () => {
    const c: any = survey();
    c.pages[0].components.push({ id: 'early', type: 'free_text', question: 'Anything to add?', answer: 'optional' });
    const { db, runs } = fakeDb();
    db.projectSurveyVersion.findUnique = async () => ({ content: c });
    const service = new SurveyRunsService(db, {} as any);
    const run = await db.surveyRun.create({
      data: { projectId: 'pr', projectSurveyId: 'ps', surveyVersion: 1, currentPageId: 'p1', history: ['p1'], status: 'IN_PROGRESS',
        events: { create: [{ type: 'opened' }] } },
    });
    await service.submit(run.token, 'p1', { consent: false, early: 'my address is …' }, false);
    expect(runs[0].outcome).toBe('declined_consent');
    expect(runs[0].answers).toEqual({ consent: false });
  });

  const started = async (db: any) =>
    db.surveyRun.create({
      data: { projectId: 'pr', projectSurveyId: 'ps', surveyVersion: 1, currentPageId: 'p1', history: ['p1'], status: 'IN_PROGRESS',
        events: { create: [{ type: 'opened' }] } },
    });

  it('declining after going Back keeps no later answers (sable, PR 1223)', async () => {
    const { db, runs } = fakeDb();
    const service = new SurveyRunsService(db, {} as any);
    const run = await started(db);
    await service.submit(run.token, 'p1', { consent: true }, false);
    await service.submit(run.token, 'p2', { used: 'no', age: 40 }, true);
    expect(runs[0].answers).toMatchObject({ used: 'no', age: 40 });
    await service.back(run.token);
    await service.back(run.token);
    expect(runs[0].currentPageId).toBe('p1');
    await service.submit(run.token, 'p1', { consent: false }, false);
    expect(runs[0].outcome).toBe('declined_consent');
    expect(runs[0].answers).toEqual({ consent: false });
  });

  it('declining a second, later consent keeps only the consent values', async () => {
    const c: any = survey();
    c.pages[1].components.push({ id: 'consent2', type: 'consent', text: 'Recording', checkboxLabel: 'I agree to be recorded.', offerPdf: false, consentVersion: 1 });
    const { db, runs } = fakeDb();
    db.projectSurveyVersion.findUnique = async () => ({ content: c });
    const service = new SurveyRunsService(db, {} as any);
    const run = await started(db);
    await service.submit(run.token, 'p1', { consent: true }, false);
    await service.submit(run.token, 'p2', { used: 'no', age: 40, consent2: false }, true);
    expect(runs[0].outcome).toBe('declined_consent');
    expect(runs[0].answers).toEqual({ consent: true, consent2: false });
  });
});
