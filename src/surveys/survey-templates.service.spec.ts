import { jest } from '@jest/globals';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { SurveyTemplatesService } from './survey-templates.service.js';
import { fullSurvey } from './survey-fixture.js';

function setup() {
  const row: any = {
    id: 't1',
    ownerId: 'owner',
    name: 'Turn-taking study',
    description: null,
    content: fullSurvey(),
    version: 3,
    updatedById: 'owner',
    shares: [
      { userId: 'ed', role: 'EDIT', user: { id: 'ed' } },
      { userId: 'us', role: 'USE', user: { id: 'us' } },
    ],
    owner: { id: 'owner' },
  };
  const prisma: any = {
    surveyTemplate: {
      findUnique: jest.fn(async () => row),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (where.version !== row.version) return { count: 0 };
        row.version += 1;
        if (data.content) row.content = data.content;
        return { count: 1 };
      }),
      delete: jest.fn(async () => row),
      create: jest.fn(async ({ data }: any) => ({ ...data, id: 't2', version: 1, shares: [] })),
    },
    surveyTemplateShare: {
      upsert: jest.fn(async () => ({})),
      deleteMany: jest.fn(async () => ({ count: 1 })),
    },
    user: {
      findUnique: jest.fn(async () => ({ id: 'lea' })),
      findFirst: jest.fn(async () => null),
    },
  };
  return { svc: new SurveyTemplatesService(prisma), prisma, row };
}

describe('SurveyTemplatesService roles', () => {
  it('owner: edits, shares and deletes; sees the share list', async () => {
    const { svc, prisma } = setup();
    expect((await svc.get('t1', 'owner')).shares).toHaveLength(2);
    await svc.update('t1', 'owner', { baseVersion: 3, name: 'x' });
    await svc.share('t1', 'owner', { email: 'lea@example.org', role: 'EDIT' });
    await svc.remove('t1', 'owner');
    expect(prisma.surveyTemplate.delete).toHaveBeenCalled();
  });

  it('can edit: edits and duplicates, but may not share or delete; sees no share list', async () => {
    const { svc } = setup();
    const t = await svc.get('t1', 'ed');
    expect(t.myRole).toBe('edit');
    expect(t.shares).toEqual([]);
    await expect(svc.update('t1', 'ed', { baseVersion: 3, name: 'x' })).resolves.toBeTruthy();
    await expect(svc.duplicate('t1', 'ed')).resolves.toBeTruthy();
    await expect(svc.share('t1', 'ed', { email: 'a@b.c', role: 'USE' })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.remove('t1', 'ed')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('can use: reads and duplicates, may not edit', async () => {
    const { svc } = setup();
    await expect(svc.get('t1', 'us')).resolves.toBeTruthy();
    await expect(svc.duplicate('t1', 'us')).resolves.toBeTruthy();
    await expect(svc.update('t1', 'us', { baseVersion: 3, name: 'x' })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.load('t1', 'us', 'use')).resolves.toBeTruthy();
  });

  it('no access: the template does not exist for them', async () => {
    const { svc } = setup();
    await expect(svc.get('t1', 'stranger')).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.duplicate('t1', 'stranger')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a shared user can remove themself', async () => {
    const { svc, prisma } = setup();
    await svc.unshare('t1', 'us', 'us');
    expect(prisma.surveyTemplateShare.deleteMany).toHaveBeenCalledWith({ where: { templateId: 't1', userId: 'us' } });
    await expect(svc.unshare('t1', 'us', 'ed')).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('SurveyTemplatesService save conflict', () => {
  it('refuses a save on a stale version and reports the current one', async () => {
    const { svc } = setup();
    await svc.update('t1', 'ed', { baseVersion: 3, content: fullSurvey() as any }); // now version 4
    const stale = svc.update('t1', 'owner', { baseVersion: 3, name: 'mine' });
    await expect(stale).rejects.toBeInstanceOf(ConflictException);
    await expect(stale).rejects.toMatchObject({ response: { currentVersion: 4 } });
  });

  it('refuses invalid content before saving', async () => {
    const { svc, prisma } = setup();
    const bad = fullSurvey();
    (bad.pages[0] as any).kind = 'video';
    await expect(svc.update('t1', 'owner', { baseVersion: 3, content: bad as any })).rejects.toMatchObject({ status: 400 });
    expect(prisma.surveyTemplate.updateMany).not.toHaveBeenCalled();
  });
});

describe('SurveyTemplatesService.importLss (#1192)', () => {
  it('creates a template owned by the user from a LimeSurvey file, with the report', async () => {
    const { svc, prisma } = setup();
    const { readFileSync } = await import('fs');
    const file = readFileSync('src/surveys/fixtures/limesurvey6-after-call.lss');
    const out = await svc.importLss('lea', file);
    expect(prisma.surveyTemplate.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ name: 'After-call questionnaire', ownerId: 'lea' }) }),
    );
    expect(out.template).toMatchObject({ id: 't2', myRole: 'owner' });
    expect(out.report.skipped).toEqual([{ code: 'score', type: 'Equation', reason: 'STELLA has no computed questions' }]);
  });

  it('creates nothing for a file that is not a LimeSurvey survey, or is empty or too big', async () => {
    const { svc, prisma } = setup();
    await expect(svc.importLss('lea', Buffer.from('<html></html>'))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/not a LimeSurvey survey file/) });
    await expect(svc.importLss('lea', Buffer.alloc(0))).rejects.toMatchObject({ status: 400 });
    await expect(svc.importLss('lea', 'x'.repeat(10 * 1024 * 1024 + 1))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/10 MB/) });
    expect(prisma.surveyTemplate.create).not.toHaveBeenCalled();
  });

  const afterCall = async () => (await import('fs')).readFileSync('src/surveys/fixtures/limesurvey6-after-call.lss', 'utf8');

  it('imports a question text with an out-of-range character reference instead of failing with a 500 (sable, PR 1225)', async () => {
    const { svc } = setup();
    const file = (await afterCall()).replace('<![CDATA[Where do you live?]]>', '<![CDATA[Where do you live? &#99999999;]]>');
    const out = await svc.importLss('lea', file);
    expect(out.report.imported).toBe(7);
  });

  it('creates nothing and names the question when a text goes past STELLA\'s limits', async () => {
    const { svc, prisma } = setup();
    const file = (await afterCall()).replace('<![CDATA[Where do you live?]]>', `<![CDATA[${'x'.repeat(50_001)}]]>`);
    await expect(svc.importLss('lea', file)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/question country \(pages\[\d+\]\.components\[\d+\]\.question/) });
    expect(prisma.surveyTemplate.create).not.toHaveBeenCalled();
  });
});
