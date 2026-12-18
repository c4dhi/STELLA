import { jest } from '@jest/globals';
import { ConflictException } from '@nestjs/common';
import { PublicProjectsService } from './public-projects.service.js';

/** #1185: with a survey, the conversation starts only from the survey's session page. */
describe('public link with a survey', () => {
  const project = {
    id: 'p1', isPublic: true, publicEnabled: true, publicExpiresAt: null,
    publicAgentTypeId: 'at1', publicAgentType: { id: 'at1' }, memberships: [],
  };
  function make(surveys: number) {
    jest.useFakeTimers();
    // No owner: the first step after the survey check fails, which shows the check let it through.
    const prisma: any = {
      project: { findUnique: async () => project },
      projectSurvey: { count: async () => surveys },
    };
    return new PublicProjectsService(prisma, {} as any, {} as any, {} as any);
  }
  afterEach(() => jest.useRealTimers());

  it('refuses to start the conversation directly', async () => {
    await expect(make(1).startJoinPublicProject('tok')).rejects.toBeInstanceOf(ConflictException);
    await expect(make(1).joinPublicProject('tok')).rejects.toBeInstanceOf(ConflictException);
  });

  it('lets the survey start it', async () => {
    await expect(make(1).startJoinPublicProject('tok', { viaSurvey: true })).rejects.toThrow('Project has no owner');
  });

  it('changes nothing without a survey', async () => {
    await expect(make(0).startJoinPublicProject('tok')).rejects.toThrow('Project has no owner');
  });
});
