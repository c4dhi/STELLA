import { validateSurveyContent, SESSION_ENDING_KEY } from './survey-content.js';
import { NO_ANSWER, SLIDER_NOT_MOVED } from './survey-logic.js';
import { backTarget, checkPage, deviceTypeFrom, firstPageId, nextPageId, pageAfterSession, renderPage } from './survey-run.js';
import { fullSurvey } from './survey-fixture.js';

/** The fixture, with "Why did you stop?" shown only when the session didn't complete. */
function survey() {
  const s = fullSurvey();
  s.pages[5].condition = { match: 'all', rules: [{ questionId: SESSION_ENDING_KEY, op: 'not_equals', value: 'completed' }] };
  return s;
}

describe('survey run: pages in order', () => {
  it('validates a condition on how the session ended, only after the session page', () => {
    expect(validateSurveyContent(survey())).toEqual([]);
    const bad = survey();
    bad.pages[1].condition = { match: 'all', rules: [{ questionId: SESSION_ENDING_KEY, op: 'equals', value: 'completed' }] };
    expect(validateSurveyContent(bad).join()).toMatch(/shown before/);
    const badValue = survey();
    badValue.pages[5].condition!.rules[0].value = 'crashed';
    expect(validateSurveyContent(badValue).join()).toMatch(/session ending/);
  });

  it('goes page by page, skipping pages whose condition fails', () => {
    const s = survey();
    s.pages[2].condition = { match: 'all', rules: [{ questionId: 'used', op: 'equals', value: 'yes' }] };
    expect(firstPageId(s)).toBe('p1');
    expect(nextPageId(s, 'p2', { used: 'no' })).toBe('p4');
    expect(nextPageId(s, 'p2', { used: 'yes' })).toBe('p3');
  });

  it('sends each session ending where the session page routes it', () => {
    const s = survey();
    expect(pageAfterSession(s, 'completed', {})).toBe('p5');
    expect(pageAfterSession(s, 'left', {})).toBe('p6');
    // No route for time_limit: the next page after the session that applies.
    expect(pageAfterSession(s, 'time_limit', {})).toBe('p5');
    s.pages[3].session!.routes.agent_error = 'end';
    expect(pageAfterSession(s, 'agent_error', {})).toBeNull();
  });

  it('after a completed session, skips "why did you stop?"', () => {
    const s = survey();
    expect(nextPageId(s, 'p5', { [SESSION_ENDING_KEY]: 'completed' })).toBeNull();
    expect(nextPageId(s, 'p5', { [SESSION_ENDING_KEY]: 'time_limit' })).toBe('p6');
  });

  it('goes back only within one part, never across the session', () => {
    const s = survey();
    expect(backTarget(s, ['p1', 'p2', 'p3'])).toBe('p2');
    expect(backTarget(s, ['p1'])).toBeNull();
    expect(backTarget(s, ['p3', 'p5'])).toBeNull();
    expect(backTarget(s, ['p5', 'p6'])).toBe('p5');
  });
});

describe('survey run: what the participant sees', () => {
  it('leaves out components hidden by earlier pages, and leaves same-page conditions to the browser', () => {
    const page = survey().pages[1];
    // "which" depends on "used", asked on the same page: sent, marked live.
    const which = renderPage(page, {}, 'run1', {}).page.components.find((c) => c.id === 'which') as any;
    expect(which.liveCondition).toBe(true);
    const later = survey().pages[4];
    later.components[0].condition = { match: 'all', rules: [{ questionId: 'used', op: 'equals', value: 'yes' }] };
    expect(renderPage(later, { used: 'no' }, 'run1', {}).page.components).toHaveLength(0);
    expect(renderPage(later, { used: 'yes' }, 'run1', {}).page.components).toHaveLength(1);
  });

  it('sends the earlier answers a same-page condition also needs', () => {
    const page = survey().pages[1];
    const which = page.components.find((c) => c.id === 'which')!;
    which.condition = { match: 'all', rules: [{ questionId: 'used', op: 'equals', value: 'yes' }, { questionId: 'consent', op: 'equals', value: 'true' }] };
    const r = renderPage(page, { consent: true, other: 'x' }, 'run1', {});
    expect(r.conditionAnswers).toEqual({ consent: true });
  });

  it('shuffles per participant, returns the order shown, and keeps a stored order', () => {
    const page = survey().pages[1];
    const sus = page.components.find((c) => c.id === 'sus') as any;
    sus.rowOrder = 'shuffle';
    sus.rows = Array.from({ length: 8 }, (_, i) => ({ id: `r${i}`, label: `Row ${i}` }));
    const a = renderPage(page, {}, 'run1', {});
    const again = renderPage(page, {}, 'run1', {});
    const other = renderPage(page, {}, 'run2', {});
    expect(a.shownOrders.sus).toHaveLength(8);
    expect(again.shownOrders.sus).toEqual(a.shownOrders.sus);
    expect(other.shownOrders.sus).not.toEqual(a.shownOrders.sus);
    const stored = renderPage(page, {}, 'run1', { sus: ['r7', 'r6', 'r5', 'r4', 'r3', 'r2', 'r1', 'r0'] });
    expect((stored.page.components.find((c) => c.id === 'sus') as any).rows[0].id).toBe('r7');
    // Unshuffled questions record nothing.
    expect(a.shownOrders).not.toHaveProperty('used');
  });
});

describe('survey run: checking a page on Continue', () => {
  const s = survey();
  const about = s.pages[1];

  it('accepts an empty page of optional questions and stores an untouched slider as not moved', () => {
    const after = s.pages[4];
    const r = checkPage(s, after, {}, {}, false);
    expect(r.errors).toEqual({});
    expect(r.accepted).toEqual({ natural: SLIDER_NOT_MOVED });
  });

  it('accepts valid answers, and No answer on an optional question and matrix row', () => {
    const r = checkPage(s, about, {}, { used: 'yes', which: ['a', 'c'], age: 30, 'sus.r1': 4, 'sus.r2': NO_ANSWER }, false);
    expect(r.errors).toEqual({});
    expect(r.accepted).toMatchObject({ used: 'yes', which: ['a', 'c'], age: 30, 'sus.r1': 4, 'sus.r2': NO_ANSWER });
  });

  it('refuses answers that are not on offer', () => {
    const r = checkPage(s, about, {}, { used: 'maybe', age: 12, 'sus.r1': 5, which: ['a'] }, false);
    expect(r.errors).toMatchObject({ used: 'invalid', age: 'invalid', 'sus.r1': 'invalid' });
    // "which" is hidden: used wasn't a valid "yes", so its answer is dropped, not checked.
    expect(r.accepted).not.toHaveProperty('which');
  });

  it('blocks a required question until answered, and No answer does not count', () => {
    const req = survey();
    (req.pages[1].components.find((c) => c.id === 'age') as any).answer = 'required';
    expect(checkPage(req, req.pages[1], {}, {}, false).errors).toEqual({ age: 'required' });
    expect(checkPage(req, req.pages[1], {}, { age: NO_ANSWER }, false).errors).toEqual({ age: 'invalid' });
  });

  it('reminds once about a reminder question, then lets the participant go on', () => {
    const rem = survey();
    (rem.pages[1].components.find((c) => c.id === 'age') as any).answer = 'reminder';
    expect(checkPage(rem, rem.pages[1], {}, {}, false).reminders).toEqual(['age']);
    expect(checkPage(rem, rem.pages[1], {}, {}, true).reminders).toEqual([]);
    // Choosing No answer on purpose is an answer: no reminder.
    expect(checkPage(rem, rem.pages[1], {}, { age: NO_ANSWER }, false).reminders).toEqual([]);
  });

  it('hides No answer when the survey turns it off', () => {
    const off = survey();
    off.settings.showNoAnswer = false;
    expect(checkPage(off, off.pages[1], {}, { used: NO_ANSWER }, false).errors).toEqual({ used: 'invalid' });
  });

  it('needs the consent box answered, and records a decline', () => {
    const p1 = s.pages[0];
    expect(checkPage(s, p1, {}, {}, false).errors).toEqual({ consent: 'required' });
    expect(checkPage(s, p1, {}, { consent: false }, false).declinedConsent).toBe(true);
    expect(checkPage(s, p1, {}, { consent: true }, false)).toMatchObject({ declinedConsent: false, errors: {} });
  });

  it('lets a participant decline even when the page has a required question', () => {
    const req = survey();
    req.pages[0].components.push({ id: 'name', type: 'free_text', question: 'Name', answer: 'required' } as any);
    expect(checkPage(req, req.pages[0], {}, { consent: false }, false)).toMatchObject({ declinedConsent: true, errors: {} });
    expect(checkPage(req, req.pages[0], {}, { consent: true }, false).errors).toEqual({ name: 'required' });
  });

  it('checks a slider against its range and step', () => {
    const after = s.pages[4];
    expect(checkPage(s, after, {}, { natural: 0 }, false).errors).toEqual({});
    expect(checkPage(s, after, {}, { natural: 100.5 }, false).errors).toEqual({ natural: 'invalid' });
  });
});

describe('device type', () => {
  it('tells phone, tablet and desktop apart', () => {
    expect(deviceTypeFrom('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148')).toBe('phone');
    expect(deviceTypeFrom('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari')).toBe('phone');
    expect(deviceTypeFrom('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)')).toBe('tablet');
    expect(deviceTypeFrom('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Safari')).toBe('desktop');
    expect(deviceTypeFrom(undefined)).toBe('unknown');
  });
});
