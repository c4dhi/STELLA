import { newComponent, validateSurveyContent } from './survey-content.js';
import { fullSurvey } from './survey-fixture.js';
import { consentProblem, imageIdsIn, retentionCutoff, unusedImageIds } from './survey-privacy.js';

const question = (id: string) => ({ ...newComponent('free_text', id), question: 'Why?' }) as any;
const consent = (id = 'c') => ({ ...newComponent('consent', id), text: 'Info' }) as any;

describe('consentProblem (#1191)', () => {
  it('accepts consent before the first question, on the same page, or after pages that store nothing', () => {
    expect(consentProblem(fullSurvey())).toBeNull();
    const same = fullSurvey();
    same.pages[0].components.push(question('early'));
    expect(consentProblem(same)).toBeNull();
    const late = fullSurvey();
    late.pages.unshift({ id: 'info', title: 'Info', kind: 'fulltext', components: [], body: 'Hi' });
    expect(consentProblem(late)).toBeNull();
  });

  it('refuses a question or the conversation before consent', () => {
    const q = fullSurvey();
    q.pages.unshift({ id: 'p0', title: 'Screening', kind: 'questions', components: [question('age0')] });
    expect(consentProblem(q)).toMatch(/Screening.*before the participant has given consent/);
    const s = fullSurvey();
    s.pages = s.pages.filter((p) => p.id !== 'p1');
    s.pages.unshift(...s.pages.splice(s.pages.findIndex((p) => p.kind === 'session'), 1));
    expect(consentProblem(s)).toMatch(/conversation starts before/);
    const none = fullSurvey();
    none.pages = none.pages.filter((p) => p.id !== 'p1');
    expect(consentProblem(none)).not.toBeNull();
  });

  it('does not count a consent that a condition can hide', () => {
    const c = fullSurvey();
    c.pages[0].components = [{ ...consent(), condition: { match: 'all', rules: [] } }];
    expect(consentProblem(c)).not.toBeNull();
    const p = fullSurvey();
    p.pages[0].condition = { match: 'all', rules: [] } as any;
    expect(consentProblem(p)).not.toBeNull();
  });
});

describe('retention (#1191)', () => {
  it('keeps records without a setting and counts days back from now', () => {
    const now = new Date('2027-01-31T00:00:00Z');
    expect(retentionCutoff(undefined, now)).toBeNull();
    expect(retentionCutoff(null, now)).toBeNull();
    expect(retentionCutoff(30, now)?.toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });

  it('validates settings.retentionDays as whole days from 1 to 3650, or null', () => {
    const at = (d: unknown) => {
      const c = fullSurvey();
      (c.settings as any).retentionDays = d;
      return validateSurveyContent(c).filter((e) => e.startsWith('settings.retentionDays'));
    };
    expect(at(undefined)).toEqual([]);
    expect(at(null)).toEqual([]);
    expect(at(1)).toEqual([]);
    expect(at(3650)).toEqual([]);
    for (const bad of [0, -1, 1.5, 3651, '30']) expect(at(bad)).toHaveLength(1);
  });
});

describe('unused survey images (#1191)', () => {
  it('finds every image a survey places', () => {
    expect(imageIdsIn(fullSurvey())).toEqual(['img-1']);
    expect(imageIdsIn(null)).toEqual([]);
    expect(imageIdsIn({ pages: 'x' })).toEqual([]);
  });

  it('deletes only images nobody refers to, after the grace period', () => {
    const now = new Date('2027-01-10T00:00:00Z');
    const old = new Date('2027-01-01T00:00:00Z');
    const fresh = new Date('2027-01-09T00:00:00Z');
    const images = [
      { id: 'used', createdAt: old },
      { id: 'orphan', createdAt: old },
      { id: 'just-uploaded', createdAt: fresh },
    ];
    expect(unusedImageIds(images, ['used'], now)).toEqual(['orphan']);
  });
});
