import { COMPONENT_TYPES, newComponent, QUESTION_TYPES, validateSurveyContent, emptySurveyContent } from './survey-content.js';
import { fullSurvey } from './survey-fixture.js';

describe('survey content: neutral defaults', () => {
  it('a new question is optional, has no default value and keeps entered order', () => {
    for (const type of QUESTION_TYPES) {
      const c = newComponent(type, 'q') as any;
      expect(c.answer).toBe('optional');
      for (const k of ['default', 'defaultValue', 'initial', 'initialValue', 'value', 'selected']) {
        expect(c).not.toHaveProperty(k);
      }
      if ('order' in c) expect(c.order).toBe('as_entered');
      if ('rowOrder' in c) expect(c.rowOrder).toBe('as_entered');
    }
  });

  it('a new survey has no progress bar, a No answer choice, back within a part, and hides answers from the agent', () => {
    const s = emptySurveyContent().settings;
    expect(s.progressBar).toBe(false);
    expect(s.showNoAnswer).toBe(true);
    expect(s.backNavigation).toBe('within_part');
    expect(s.agentSeesAnswers).toBe(false);
  });

  it('every component type has a factory that validates once filled in', () => {
    expect(COMPONENT_TYPES).toHaveLength(9);
    expect(validateSurveyContent(fullSurvey())).toEqual([]);
  });
});

describe('survey content: validation', () => {
  it('rejects a slider with a start value', () => {
    const c = fullSurvey();
    (c.pages[4].components[0] as any).initialValue = 50;
    expect(validateSurveyContent(c).join()).toMatch(/no start value/);
  });

  it('rejects a condition on a question shown later', () => {
    const c = fullSurvey();
    c.pages[0].condition = { match: 'all', rules: [{ questionId: 'age', op: 'gt', value: 30 }] };
    expect(validateSurveyContent(c).join()).toMatch(/shown before/);
  });

  it('accepts a condition on a matrix row shown earlier', () => {
    const c = fullSurvey();
    c.pages[4].condition = { match: 'any', rules: [{ questionId: 'sus.r1', op: 'gte', value: 3 }] };
    expect(validateSurveyContent(c)).toEqual([]);
  });

  it('allows one session page only, without a condition', () => {
    const c = fullSurvey();
    c.pages.push({ ...c.pages[3], id: 'p7' });
    expect(validateSurveyContent(c).join()).toMatch(/at most one session page/);
    const d = fullSurvey();
    d.pages[3].condition = { match: 'all', rules: [{ questionId: 'used', op: 'answered' }] };
    expect(validateSurveyContent(d).join()).toMatch(/always shown/);
  });

  it('routes a session ending only to a page after the session', () => {
    const c = fullSurvey();
    c.pages[3].session!.routes.time_limit = 'p2';
    expect(validateSurveyContent(c).join()).toMatch(/after the session/);
  });

  it('rejects duplicate ids, unknown types and a bad matrix', () => {
    const c = fullSurvey();
    (c.pages[1].components[1] as any).id = 'age';
    expect(validateSurveyContent(c).join()).toMatch(/duplicate id "age"/);
    const d = fullSurvey();
    (d.pages[1].components[0] as any).type = 'video';
    expect(validateSurveyContent(d).join()).toMatch(/unknown component type/);
    const e = fullSurvey();
    (e.pages[1].components[4] as any).points = 12;
    expect(validateSurveyContent(e).join()).toMatch(/2 to 11/);
  });

  it('rejects empty tool texts and non-objects', () => {
    const c = fullSurvey();
    c.settings.texts.noAnswer = ' ';
    expect(validateSurveyContent(c).join()).toMatch(/texts.noAnswer/);
    expect(validateSurveyContent([])).toEqual(['content: must be an object']);
  });
});
