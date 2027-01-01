/** #1187: URL parameters, redirects per outcome and participant codes for panels. */
import { jest } from '@jest/globals';
import {
  DEFAULT_PANEL, isRedirectUrl, keptParams, newParticipantCode, panelOf, panelOutcomeOf, participantCodeFor, redirectFor,
} from './survey-panel.js';
import { validateSurveyContent } from './survey-content.js';
import { fullSurvey } from './survey-fixture.js';
import { SurveyRunsService } from './survey-runs.service.js';

const prolific = {
  keepParams: ['PROLIFIC_PID', 'STUDY_ID', 'SESSION_ID'],
  redirects: {
    completed: 'https://app.prolific.com/submissions/complete?cc=C1',
    screened_out: 'https://app.prolific.com/submissions/complete?cc=S1',
    failed: 'https://panel.example/return?pid={PROLIFIC_PID}&code={code}',
  },
  showCode: false,
};

describe('panel settings (#1187)', () => {
  it('a survey without panel settings keeps nothing and redirects nowhere', () => {
    expect(panelOf(fullSurvey().settings)).toEqual(DEFAULT_PANEL);
    expect(validateSurveyContent(fullSurvey())).toEqual([]);
  });

  it('keeps only the named parameters, first value, trimmed and capped', () => {
    const kept = keptParams(prolific, {
      PROLIFIC_PID: ' 5f1a ', STUDY_ID: ['st1', 'st2'], SESSION_ID: 'x'.repeat(500), email: 'a@b.c', prolific_pid: 'wrong case',
    });
    expect(kept).toEqual({ PROLIFIC_PID: '5f1a', STUDY_ID: 'st1', SESSION_ID: 'x'.repeat(200) });
    expect(keptParams(prolific, undefined)).toEqual({});
    expect(keptParams(prolific, { PROLIFIC_PID: '  ' })).toEqual({});
  });

  it('maps every run outcome to a panel outcome', () => {
    expect(panelOutcomeOf('completed')).toBe('completed');
    expect(panelOutcomeOf('screened_out')).toBe('screened_out');
    expect(panelOutcomeOf('declined_consent')).toBe('screened_out');
    expect(panelOutcomeOf('failed')).toBe('failed');
    expect(panelOutcomeOf('dropped_out')).toBe('failed');
    expect(panelOutcomeOf(null)).toBeNull();
  });

  it('codes carry the outcome prefix STELLA session codes use', () => {
    expect(participantCodeFor('ABCD2345', 'completed')).toBe('ABCD2345');
    expect(participantCodeFor('ABCD2345', 'screened_out')).toBe('s-ABCD2345');
    expect(participantCodeFor('ABCD2345', 'failed')).toBe('f-ABCD2345');
    expect(newParticipantCode()).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
  });

  it('each outcome redirects to its own URL, placeholders filled and encoded', () => {
    expect(redirectFor(prolific, 'completed', {}, 'X')).toBe('https://app.prolific.com/submissions/complete?cc=C1');
    expect(redirectFor(prolific, 'screened_out', {}, 'X')).toBe('https://app.prolific.com/submissions/complete?cc=S1');
    expect(redirectFor(prolific, 'failed', { PROLIFIC_PID: 'a&b' }, 'f-X')).toBe('https://panel.example/return?pid=a%26b&code=f-X');
    expect(redirectFor({ ...prolific, redirects: {} }, 'completed', {}, 'X')).toBeNull();
    expect(redirectFor(prolific, 'failed', {}, 'X')).toBe('https://panel.example/return?pid={PROLIFIC_PID}&code=X');
  });

  it('validates panel settings', () => {
    expect(isRedirectUrl('https://a.b/c?x={PROLIFIC_PID}')).toBe(true);
    expect(isRedirectUrl('javascript:alert(1)')).toBe(false);
    expect(isRedirectUrl('/relative')).toBe(false);
    const c = fullSurvey();
    (c.settings as any).panel = prolific;
    expect(validateSurveyContent(c)).toEqual([]);
    (c.settings as any).panel = { keepParams: ['ok', 'bad name', 'ok'], redirects: { completed: 'ftp://x', returned: 'https://x' }, showCode: 'yes' };
    expect(validateSurveyContent(c).map((e) => e.split(":")[0]).sort()).toEqual([
      'settings.panel.keepParams', 'settings.panel.keepParams[1]', 'settings.panel.redirects.completed',
      'settings.panel.redirects.returned', 'settings.panel.showCode',
    ]);
  });
});

describe('survey runs with a panel (#1187)', () => {
  function setup(panel: any) {
    const content: any = fullSurvey();
    content.settings.panel = panel;
    const runs: any[] = [];
    const db: any = {
      project: { findUnique: async () => ({ id: 'pr', isPublic: true, publicEnabled: true, publicExpiresAt: null }) },
      projectSurvey: { findFirst: async () => ({ id: 'ps', version: 1 }) },
      projectSurveyVersion: { findUnique: async () => ({ content }) },
      surveyRun: {
        create: jest.fn(async ({ data }: any) => {
          const { events, ...rest } = data;
          const r = { id: `r${runs.length + 1}`, token: `t${runs.length + 1}`, ...rest, events: events.create };
          runs.push(r);
          return r;
        }),
        findUnique: async ({ where }: any) => {
          const r = runs.find((x) => x.token === where.token);
          return r && { ...r, invitation: null, project: { publicToken: 'pub' } };
        },
      },
    };
    return { service: new SurveyRunsService(db, {} as any), runs };
  }

  it('stores the Prolific parameters on the participant, and nothing else', async () => {
    const { service, runs } = setup(prolific);
    await service.startPublic('pub', 'Mozilla', { PROLIFIC_PID: 'pid1', STUDY_ID: 'st', SESSION_ID: 'se', utm: 'x' });
    expect(runs[0].urlParams).toEqual({ PROLIFIC_PID: 'pid1', STUDY_ID: 'st', SESSION_ID: 'se' });
    expect(runs[0].participantCode).toMatch(/^[A-Z2-9]{8}$/);
    expect(runs[0].events[0].data.params).toEqual(['PROLIFIC_PID', 'STUDY_ID', 'SESSION_ID']);
  });

  it.each([
    ['completed', 'https://app.prolific.com/submissions/complete?cc=C1'],
    ['screened_out', 'https://app.prolific.com/submissions/complete?cc=S1'],
    ['declined_consent', 'https://app.prolific.com/submissions/complete?cc=S1'],
    ['dropped_out', 'https://panel.example/return?pid=pid1&code=f-CODE2345'],
    ['failed', 'https://panel.example/return?pid=pid1&code=f-CODE2345'],
  ])('%s redirects to its own URL', async (outcome, url) => {
    const { service, runs } = setup(prolific);
    const { token } = await service.startPublic('pub', undefined, { PROLIFIC_PID: 'pid1' });
    Object.assign(runs[0], { status: 'FINISHED', outcome, participantCode: 'CODE2345' });
    expect(await service.view(token)).toMatchObject({ step: 'finished', outcome, redirectUrl: url, participantCode: null });
  });

  it('shows the code with its prefix when the survey shows codes, with no redirect set', async () => {
    const { service, runs } = setup({ keepParams: [], redirects: {}, showCode: true });
    const { token } = await service.startPublic('pub');
    Object.assign(runs[0], { status: 'FINISHED', outcome: 'screened_out', participantCode: 'CODE2345' });
    expect(await service.view(token)).toMatchObject({ redirectUrl: null, participantCode: 's-CODE2345' });
  });
});

describe('screening rule validation (#1187)', () => {
  const rule = { match: 'all', rules: [{ questionId: 'used', op: 'equals', value: 'no' }] };
  it('a questions page before the session may end the survey on its own questions', () => {
    const c: any = fullSurvey();
    c.pages[1].endSurveyIf = rule;
    expect(validateSurveyContent(c)).toEqual([]);
  });
  it('not after the session, not on a full-text page, not without rules, not without a session', () => {
    const after: any = fullSurvey();
    after.pages[4].endSurveyIf = { match: 'all', rules: [{ questionId: 'used', op: 'equals', value: 'no' }] };
    expect(validateSurveyContent(after).join()).toContain('only a questions page before the session');
    const text: any = fullSurvey();
    text.pages[2].endSurveyIf = rule;
    expect(validateSurveyContent(text).join()).toContain('only a questions page before the session');
    const empty: any = fullSurvey();
    empty.pages[1].endSurveyIf = { match: 'all', rules: [] };
    expect(validateSurveyContent(empty).join()).toContain('needs at least one rule');
    const none: any = fullSurvey();
    none.pages = none.pages.filter((p: any) => p.kind !== 'session');
    for (const p of none.pages) for (const k of ['condition']) if (p[k]?.rules?.some((r: any) => r.questionId === 'session.ending')) delete p[k];
    none.pages[1].endSurveyIf = rule;
    expect(validateSurveyContent(none).join()).toContain('only a survey with a session page');
  });
});
