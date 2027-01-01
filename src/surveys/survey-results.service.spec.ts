import { jest } from '@jest/globals';
import { NotFoundException } from '@nestjs/common';
import { SurveyResultsService } from './survey-results.service.js';
import { fullSurvey } from './survey-fixture.js';

describe('SurveyResultsService (#1188)', () => {
  const v1 = fullSurvey();
  const v2 = fullSurvey();
  v2.pages[1].title = 'About you (v2)';
  const run = {
    id: 'run-1', status: 'IN_PROGRESS', outcome: null, surveyVersion: 1, answers: { consent: true, used: 'yes' },
    sessionEnding: null, stopReason: null, sessionId: null, startedAt: new Date('2026-12-17T14:00:00Z'), finishedAt: null,
    projectSurveyId: 'ps1', deviceType: 'phone', invitation: null,
    urlParams: { PROLIFIC_PID: '5f1a', STUDY_ID: 'st9' }, participantCode: 'k7p2q9xa',
    events: [
      { type: 'opened', pageId: null, at: new Date('2026-12-17T14:00:00Z'), data: null },
      { type: 'page', pageId: 'p1', at: new Date('2026-12-17T14:00:01Z'), data: null },
      { type: 'consented', pageId: 'p1', at: new Date('2026-12-17T14:00:20Z'), data: null },
      { type: 'page', pageId: 'p2', at: new Date('2026-12-17T14:00:21Z'), data: null },
    ],
  };

  function make() {
    const prisma: any = {
      projectSurvey: {
        findFirst: jest.fn(async ({ where }: any) =>
          where.projectId === 'proj' && (!where.id || where.id === 'ps1') ? { id: 'ps1', content: v2, version: 2 } : null),
        findMany: jest.fn(async () => [
          { id: 'ps1', scope: 'PROJECT', createdAt: new Date(), invitations: [], _count: { runs: 1 } },
          { id: 'ps2', scope: 'INVITATION', createdAt: new Date(), invitations: [{ participantName: 'Ana' }], _count: { runs: 1 } },
          { id: 'ps3', scope: 'INVITATION', createdAt: new Date(), invitations: [{ participantName: 'Ben' }], _count: { runs: 0 } },
        ]),
      },
      projectSurveyVersion: {
        findMany: jest.fn(async ({ where }: any) => where.version.in.map((version: number) => ({ version, content: version === 1 ? v1 : v2 }))),
      },
      surveyRun: {
        findMany: jest.fn(async () => [run]),
        findFirst: jest.fn(async ({ where }: any) => (where.projectId === 'proj' && where.id === 'run-1' ? run : null)),
      },
      message: { findMany: jest.fn(async () => []) },
      agentInstance: { count: jest.fn(async () => 0) },
    };
    return { service: new SurveyResultsService(prisma), prisma };
  }

  it('lists the public link and the invitations somebody started', async () => {
    const { service } = make();
    expect(await service.surveys('proj')).toEqual([
      { id: 'ps1', scope: 'PROJECT', label: 'Public link', runs: 1 },
      { id: 'ps2', scope: 'INVITATION', label: 'Invitation: Ana', runs: 1 },
    ]);
  });

  it('filters runs by survey and start date, and names pages as each participant saw them', async () => {
    const { service, prisma } = make();
    const r = await service.results('proj', { from: '2026-12-01', to: '2026-12-31' });
    expect(prisma.surveyRun.findMany.mock.calls[0][0].where).toEqual({
      projectId: 'proj', projectSurveyId: 'ps1', startedAt: { gte: new Date('2026-12-01'), lte: new Date('2026-12-31') },
    });
    expect(r.participants[0]).toMatchObject({ id: 'run-1', outcome: 'in_progress', lastStep: '2 · About you' });
    expect(r.overview.opened).toBe(1);
    // Panel parameters kept from the link (#1187): one column per name.
    expect(r.paramNames).toEqual(['PROLIFIC_PID', 'STUDY_ID']);
    expect(r.participants[0]).toMatchObject({ params: { PROLIFIC_PID: '5f1a' }, participantCode: 'k7p2q9xa' });
  });

  it("refuses a survey or participant from another project", async () => {
    const { service } = make();
    await expect(service.results('other', {})).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.results('proj', { surveyId: 'ps9' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.participant('other', 'run-1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('gives one participant their journey and answers, and no session numbers without a session', async () => {
    const { service, prisma } = make();
    const p = await service.participant('proj', 'run-1');
    expect(p.journey.map((s) => s.label)).toEqual(['Opened', 'Welcome & consent', 'Consented', 'About you']);
    expect(p.answers[1]).toMatchObject({ title: '2 · About you', items: [{ label: 'Used a voice assistant?', value: 'Yes' }] });
    expect(p.session).toBeNull();
    expect(prisma.message.findMany).not.toHaveBeenCalled();
  });

  it('adds the transcript, turns and agent errors when there was a session', async () => {
    const { service, prisma } = make();
    prisma.surveyRun.findFirst.mockResolvedValueOnce({ ...run, sessionId: 's1' });
    prisma.message.findMany.mockResolvedValueOnce([
      { role: 'assistant', messageType: 'agent_text', content: 'Hello', timestamp: new Date(), metadata: null },
      { role: 'user', messageType: 'transcript', content: 'Hi', timestamp: new Date(), metadata: null },
    ]);
    prisma.agentInstance.count.mockResolvedValueOnce(1);
    const p = await service.participant('proj', 'run-1');
    expect(p.session).toMatchObject({ sessionId: 's1', turns: 1, agentErrors: 1 });
    expect(p.session?.transcript).toHaveLength(2);
    expect(prisma.message.findMany.mock.calls[0][0].where.sessionId).toBe('s1');
  });
});
