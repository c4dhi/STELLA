import { canGoBack, evaluateCondition, NO_ANSWER, shownOrder, SLIDER_NOT_MOVED, visiblePages } from './survey-logic.js';
import { fullSurvey } from './survey-fixture.js';

describe('conditions', () => {
  it('shows a component only when its condition holds', () => {
    const which = fullSurvey().pages[1].components[2];
    expect(evaluateCondition(which.condition, { used: 'yes' })).toBe(true);
    expect(evaluateCondition(which.condition, { used: 'no' })).toBe(false);
    expect(evaluateCondition(which.condition, {})).toBe(false);
  });

  it('treats No answer and an untouched slider as not answered, never as a value', () => {
    const answered = { match: 'all' as const, rules: [{ questionId: 'natural', op: 'answered' as const }] };
    expect(evaluateCondition(answered, { natural: SLIDER_NOT_MOVED })).toBe(false);
    expect(evaluateCondition(answered, { natural: NO_ANSWER })).toBe(false);
    expect(evaluateCondition(answered, { natural: 0 })).toBe(true);
    const low = { match: 'all' as const, rules: [{ questionId: 'natural', op: 'lt' as const, value: 50 }] };
    expect(evaluateCondition(low, { natural: SLIDER_NOT_MOVED })).toBe(false);
  });

  it('handles any/all and multiple choice includes', () => {
    const c = { match: 'any' as const, rules: [
      { questionId: 'which', op: 'includes' as const, value: 'b' },
      { questionId: 'age', op: 'gte' as const, value: 65 },
    ] };
    expect(evaluateCondition(c, { which: ['a'], age: 30 })).toBe(false);
    expect(evaluateCondition(c, { which: ['a', 'b'] })).toBe(true);
    expect(evaluateCondition(c, { age: 70 })).toBe(true);
  });

  it('hides a page whose condition fails', () => {
    const s = fullSurvey();
    s.pages[2].condition = { match: 'all', rules: [{ questionId: 'used', op: 'equals', value: 'yes' }] };
    expect(visiblePages(s, { used: 'no' }).map((p) => p.id)).not.toContain('p3');
    expect(visiblePages(s, { used: 'yes' }).map((p) => p.id)).toContain('p3');
  });
});

describe('order', () => {
  const items = Array.from({ length: 8 }, (_, i) => ({ id: `o${i}` }));

  it('keeps the entered order by default', () => {
    expect(shownOrder(items, 'as_entered', 'p-1:q').map((i) => i.id)).toEqual(items.map((i) => i.id));
  });

  it('shuffles per participant, stably, so the shown order can be stored', () => {
    const a1 = shownOrder(items, 'shuffle', 'p-1:q').map((i) => i.id);
    const a2 = shownOrder(items, 'shuffle', 'p-1:q').map((i) => i.id);
    const b = shownOrder(items, 'shuffle', 'p-2:q').map((i) => i.id);
    expect(a1).toEqual(a2);
    expect([...a1].sort()).toEqual(items.map((i) => i.id).sort());
    expect(a1).not.toEqual(b);
  });
});

describe('Back', () => {
  const s = fullSurvey();
  it('goes back within the part before the session', () => {
    expect(canGoBack(s, 'p3', 'p1')).toBe(true);
  });
  it('goes back within the part after the session', () => {
    expect(canGoBack(s, 'p6', 'p5')).toBe(true);
  });
  it('never crosses the session, nor enters it', () => {
    expect(canGoBack(s, 'p5', 'p3')).toBe(false);
    expect(canGoBack(s, 'p5', 'p4')).toBe(false);
    expect(canGoBack(s, 'p4', 'p3')).toBe(false);
  });
  it('is off everywhere when the survey says never', () => {
    const n = fullSurvey();
    n.settings.backNavigation = 'never';
    expect(canGoBack(n, 'p3', 'p1')).toBe(false);
  });
});
