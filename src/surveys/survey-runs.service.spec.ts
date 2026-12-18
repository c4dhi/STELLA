import { jest } from '@jest/globals';
import { SurveyRunsService } from './survey-runs.service.js';
import { fullSurvey } from './survey-fixture.js';

/** #1185 review: two clicks on "Start the conversation" must start one session. */
describe('SurveyRunsService.startSession', () => {
  function make() {
    const run: any = {
      id: 'r1', token: 't1', projectSurveyId: 'ps1', surveyVersion: 1, status: 'IN_PROGRESS', currentPageId: 'p4',
      sessionId: null, invitation: null, project: { publicToken: 'pub' }, answers: {}, shownOrders: {}, history: ['p4'], outcome: null,
    };
    const prisma: any = {
      surveyRun: {
        findUnique: jest.fn(async () => ({ ...run })),
        // Atomic claim: only the first caller sees the run still IN_PROGRESS.
        updateMany: jest.fn(async ({ where, data }: any) => {
          if (run.status !== where.status) return { count: 0 };
          Object.assign(run, data);
          return { count: 1 };
        }),
        update: jest.fn(async ({ data }: any) => Object.assign(run, data)),
      },
      projectSurveyVersion: { findUnique: jest.fn(async () => ({ content: fullSurvey() })) },
      invitation: { findFirst: jest.fn(async () => null) },
      surveyRunEvent: { create: jest.fn(async () => ({})) },
    };
    let started = 0;
    const publicProjects: any = {
      startJoinPublicProject: jest.fn(async () => {
        started++;
        await new Promise((r) => setTimeout(r, 20));
        return { sessionId: `s${started}` };
      }),
    };
    return { service: new SurveyRunsService(prisma, publicProjects), run, publicProjects, prisma };
  }

  it('starts one session for two concurrent clicks, and both get it', async () => {
    const { service, run, publicProjects, prisma } = make();
    const [a, b] = await Promise.all([service.startSession('t1'), service.startSession('t1')]);
    expect(publicProjects.startJoinPublicProject).toHaveBeenCalledTimes(1);
    expect(prisma.surveyRunEvent.create).toHaveBeenCalledTimes(1); // one session_started
    expect(run.sessionId).toBe('s1');
    expect((a as any).sessionId).toBe('s1');
    expect((b as any).sessionId).toBe('s1');
  });

  it('gives the button back when the session could not be started', async () => {
    const { service, run, publicProjects } = make();
    publicProjects.startJoinPublicProject.mockRejectedValueOnce(new Error('no agent'));
    await expect(service.startSession('t1')).rejects.toThrow('no agent');
    expect(run.status).toBe('IN_PROGRESS');
    expect(run.sessionId).toBeNull();
  });
});
