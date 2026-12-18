/** #1186: endings from both sources, outcomes, the path taken and the reason for stopping. */
import { SESSION_ENDING_KEY, validateSurveyContent } from './survey-content.js';
import { NO_ANSWER } from './survey-logic.js';
import { answersOnPath, outcomeOf, pathPageIds, resolveEnding, serverEndingOf, stopReasonOf } from './survey-run.js';
import { fullSurvey } from './survey-fixture.js';

function withReason() {
  const c = fullSurvey();
  const p6 = c.pages.find((p) => p.id === 'p6')!;
  p6.components = [
    { id: 'why', type: 'single_choice', question: 'Why did you stop?', answer: 'optional', order: 'shuffle', stopReason: true,
      options: [{ id: 'understand', label: "The assistant didn't understand me" }, { id: 'net', label: 'The connection dropped' }] } as any,
  ];
  return c;
}

describe('survey journey: which ending stands', () => {
  it('the server wins where it is certain', () => {
    expect(resolveEnding('left', 'time_limit')).toBe('time_limit');
    expect(resolveEnding('connection_lost', 'completed')).toBe('completed');
    expect(resolveEnding('left', 'agent_error')).toBe('agent_error');
  });
  it("otherwise the participant's report stands", () => {
    expect(resolveEnding('left', 'everyone_left')).toBe('left');
    expect(resolveEnding('connection_lost', null)).toBe('connection_lost');
    expect(resolveEnding('left', 'closed_by_researcher')).toBe('left');
  });
  it('with no report the participant never came back: connection lost', () => {
    expect(resolveEnding(null, 'everyone_left')).toBe('connection_lost');
    expect(resolveEnding(null, null)).toBe('connection_lost');
  });
  it("the server's ending: end reason first, then a failed agent", () => {
    expect(serverEndingOf('time_limit', true)).toBe('time_limit');
    expect(serverEndingOf('everyone_left', true)).toBe('agent_error');
    expect(serverEndingOf('everyone_left', false)).toBe('everyone_left');
    expect(serverEndingOf(null, false)).toBeNull();
  });
});

describe('survey journey: outcome', () => {
  const c = fullSurvey();
  it.each([
    ['completed', 'completed'],
    ['time_limit', 'completed'],
    ['left', 'dropped_out'],
    ['connection_lost', 'failed'],
    ['agent_error', 'failed'],
  ] as const)('%s → %s', (ending, outcome) => expect(outcomeOf(c, ending)).toBe(outcome));
  it('finishing before the conversation is screened out', () => expect(outcomeOf(c, null)).toBe('screened_out'));
  it('a survey without a conversation is completed', () => {
    const s = fullSurvey();
    s.pages = s.pages.filter((p) => p.kind !== 'session');
    expect(outcomeOf(s, null)).toBe('completed');
  });
});

describe('survey journey: the path taken', () => {
  const c = fullSurvey();
  const base = { consent: true, used: 'no', age: 40 };
  it("follows the ending's route", () => {
    expect(pathPageIds(c, { ...base, [SESSION_ENDING_KEY]: 'left' })).toEqual(['p1', 'p2', 'p3', 'p4', 'p6']);
    expect(pathPageIds(c, { ...base, [SESSION_ENDING_KEY]: 'completed' })).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6']);
    expect(pathPageIds(c, base)).toEqual(['p1', 'p2', 'p3', 'p4']);
  });
  it('drops answers left behind by Back, and from hidden components', () => {
    // "Which ones?" was answered while "used" was yes; Back changed it to no.
    const kept = answersOnPath(c, { ...base, which: ['a'], natural: 70, why: 'x', [SESSION_ENDING_KEY]: 'left' });
    expect(kept).toEqual({ ...base, why: 'x', [SESSION_ENDING_KEY]: 'left' });
  });
});

describe('survey journey: the reason for stopping', () => {
  it('is the marked question, with labels', () => {
    expect(stopReasonOf(withReason(), { why: 'net' })).toBe('The connection dropped');
  });
  it('is null when skipped or not marked', () => {
    expect(stopReasonOf(withReason(), { why: NO_ANSWER })).toBeNull();
    expect(stopReasonOf(withReason(), {})).toBeNull();
    expect(stopReasonOf(fullSurvey(), { why: 'x' })).toBeNull();
  });
  it('free text is kept as written', () => {
    const c = fullSurvey();
    (c.pages[5].components[0] as any).stopReason = true;
    expect(stopReasonOf(c, { why: 'Too tired' })).toBe('Too tired');
  });
  it('validation: one question, after the session, a choice or free text', () => {
    expect(validateSurveyContent(withReason())).toEqual([]);
    const two = withReason();
    (two.pages[4].components[0] as any).stopReason = true;
    expect(validateSurveyContent(two).join()).toMatch(/only one question|only a single choice/);
    const before = withReason();
    (before.pages[1].components[1] as any).stopReason = true;
    expect(validateSurveyContent(before).join()).toMatch(/after the session/);
  });
});
