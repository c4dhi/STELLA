import { jest } from '@jest/globals';
import { NotFoundException } from '@nestjs/common';
import { SurveyDataService } from './survey-data.service.js';
import { SurveyImagesService } from './survey-images.service.js';
import { fullSurvey } from './survey-fixture.js';

/**
 * #1191: deleting a participant deletes their answers and their session, and
 * retention deletes old records. The session cascade itself is the schema's
 * (SurveyRun.session onDelete: Cascade); here the service's choices.
 */
function make(opts: { run?: any; otherRuns?: number; otherInvites?: number } = {}) {
  const run = opts.run === undefined
    ? { id: 'run-1', sessionId: 's1', invitation: { id: 'inv-1', sessionId: 's1', participantId: 'pa-1' } }
    : opts.run;
  const prisma: any = {
    surveyRun: {
      findFirst: jest.fn(async ({ where }: any) => (run && where.id === run.id && where.projectId === 'p1' ? run : null)),
      count: jest.fn(async () => opts.otherRuns ?? 0),
      deleteMany: jest.fn(async () => ({ count: 1 })),
    },
    invitation: {
      count: jest.fn(async () => opts.otherInvites ?? 0),
      deleteMany: jest.fn(async () => ({ count: 1 })),
    },
    projectSurvey: { findMany: jest.fn(async () => [] as any[]) },
  };
  const sessions: any = { delete: jest.fn(async () => ({ message: 'Session deleted successfully' })) };
  return { service: new SurveyDataService(prisma, sessions), prisma, sessions };
}

describe('SurveyDataService.deleteParticipant (#1191)', () => {
  it("deletes the participant's own session, which takes transcript, invitation and answers with it", async () => {
    const { service, prisma, sessions } = make();
    await expect(service.deleteParticipant('p1', 'run-1')).resolves.toEqual({ deleted: true, sessionDeleted: true });
    expect(sessions.delete).toHaveBeenCalledWith('s1');
    expect(prisma.surveyRun.deleteMany).toHaveBeenCalledWith({ where: { id: 'run-1' } });
  });

  it('uses the invitation\'s session when the participant never reached the conversation', async () => {
    const { service, sessions } = make({ run: { id: 'run-1', sessionId: null, invitation: { id: 'inv-1', sessionId: 's9', participantId: null } } });
    await service.deleteParticipant('p1', 'run-1');
    expect(sessions.delete).toHaveBeenCalledWith('s9');
  });

  it('keeps a session other participants share, and deletes only this record and its unused invitation', async () => {
    const { service, prisma, sessions } = make({
      run: { id: 'run-1', sessionId: 's1', invitation: { id: 'inv-1', sessionId: 's1', participantId: null } },
      otherInvites: 2,
    });
    const out = await service.deleteParticipant('p1', 'run-1');
    expect(out).toMatchObject({ deleted: true, sessionDeleted: false, sessionKept: expect.stringMatching(/share this session/) });
    expect(sessions.delete).not.toHaveBeenCalled();
    expect(prisma.surveyRun.deleteMany).toHaveBeenCalledWith({ where: { id: 'run-1' } });
    expect(prisma.invitation.deleteMany).toHaveBeenCalledWith({ where: { id: 'inv-1' } });
  });

  it('deletes a public-link participant without a session', async () => {
    const { service, prisma, sessions } = make({ run: { id: 'run-1', sessionId: null, invitation: null } });
    await expect(service.deleteParticipant('p1', 'run-1')).resolves.toEqual({ deleted: true, sessionDeleted: false });
    expect(sessions.delete).not.toHaveBeenCalled();
    expect(prisma.surveyRun.deleteMany).toHaveBeenCalledTimes(1);
  });

  it("refuses a participant of another project and deletes nothing", async () => {
    const { service, prisma, sessions } = make();
    await expect(service.deleteParticipant('p2', 'run-1')).rejects.toBeInstanceOf(NotFoundException);
    expect(sessions.delete).not.toHaveBeenCalled();
    expect(prisma.surveyRun.deleteMany).not.toHaveBeenCalled();
  });
});

describe('SurveyDataService.applyRetention (#1191)', () => {
  it('deletes finished and abandoned records past each survey\'s retention, and leaves surveys without one', async () => {
    const { service, prisma } = make();
    const keep = fullSurvey();
    const month = fullSurvey();
    (month.settings as any).retentionDays = 30;
    prisma.projectSurvey.findMany.mockResolvedValue([{ id: 'keep', content: keep }, { id: 'month', content: month }]);
    prisma.surveyRun.deleteMany.mockResolvedValue({ count: 3 });
    const now = new Date('2027-01-31T00:00:00Z');
    await expect(service.applyRetention(now)).resolves.toBe(3);
    expect(prisma.surveyRun.deleteMany).toHaveBeenCalledTimes(1);
    const cutoff = new Date('2027-01-01T00:00:00Z');
    expect(prisma.surveyRun.deleteMany).toHaveBeenCalledWith({
      where: {
        projectSurveyId: 'month',
        OR: [
          { status: 'FINISHED', finishedAt: { lt: cutoff } },
          { status: { not: 'FINISHED' }, updatedAt: { lt: cutoff } },
        ],
      },
    });
  });
});

describe('SurveyImagesService.deleteUnused (#1191)', () => {
  it('deletes the file and row of an old image no template, copy or version places', async () => {
    const old = new Date('2026-12-01T00:00:00Z');
    const inVersion = fullSurvey();
    (inVersion.pages[1].components[0] as any).imageId = 'in-version';
    const prisma: any = {
      surveyImage: {
        findMany: jest.fn(async () => [
          { id: 'img-1', createdAt: old, storagePath: 'a' },
          { id: 'in-version', createdAt: old, storagePath: 'b' },
          { id: 'orphan', createdAt: old, storagePath: 'c' },
        ]),
        deleteMany: jest.fn(async () => ({ count: 1 })),
      },
      surveyTemplate: { findMany: jest.fn(async () => [{ content: fullSurvey() }]) },
      projectSurvey: { findMany: jest.fn(async () => [{ content: { pages: [] }, baseContent: null }]) },
      projectSurveyVersion: { findMany: jest.fn(async () => [{ content: inVersion }]) },
    };
    const storage: any = { delete: jest.fn(async () => undefined) };
    const images = new SurveyImagesService(prisma, storage);
    await expect(images.deleteUnused(new Date('2027-01-01T00:00:00Z'))).resolves.toBe(1);
    expect(storage.delete).toHaveBeenCalledWith('c');
    expect(prisma.surveyImage.deleteMany).toHaveBeenCalledWith({ where: { id: 'orphan' } });
  });

  it('goes on after one image fails, and counts only the ones deleted', async () => {
    const old = new Date('2026-12-01T00:00:00Z');
    const prisma: any = {
      surveyImage: {
        findMany: jest.fn(async () => [
          { id: 'a', createdAt: old, storagePath: 'a' },
          { id: 'b', createdAt: old, storagePath: 'b' },
        ]),
        deleteMany: jest.fn(async ({ where }: any) => {
          if (where.id === 'a') throw new Error('db down');
          return { count: 1 };
        }),
      },
      surveyTemplate: { findMany: jest.fn(async () => []) },
      projectSurvey: { findMany: jest.fn(async () => []) },
      projectSurveyVersion: { findMany: jest.fn(async () => []) },
    };
    const storage: any = { delete: jest.fn(async () => undefined) };
    const images = new SurveyImagesService(prisma, storage);
    await expect(images.deleteUnused(new Date('2027-01-01T00:00:00Z'))).resolves.toBe(1);
    expect(storage.delete).toHaveBeenCalledTimes(2);
  });
});
