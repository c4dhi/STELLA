import { fullSurvey } from './survey-fixture.js';
import { NO_ANSWER, SLIDER_NOT_MOVED } from './survey-logic.js';
import {
  answerGroups,
  funnel,
  histogram,
  journey,
  overview,
  participantRow,
  questionSummaries,
  ResultRun,
  sessionEndings,
  stats,
  stopReasons,
  transcriptLines,
} from './survey-results.js';

const T0 = new Date('2026-12-17T14:00:00Z').getTime();
const at = (s: number) => new Date(T0 + s * 1000);

/** A run built from the journey it took; status, outcome and ending follow from it. */
function run(id: string, steps: [string, (string | null)?, Record<string, unknown>?][], answers: Record<string, any> = {}, extra: Partial<ResultRun> = {}): ResultRun {
  const events = steps.map(([type, pageId = null, data], i) => ({ type, pageId, at: at(i * 60), data: data ?? null }));
  const ended = events.find((e) => e.type === 'session_ended');
  const finished = events.find((e) => e.type === 'finished');
  const started = events.some((e) => e.type === 'session_started');
  return {
    id,
    status: finished ? 'FINISHED' : started && !ended ? 'IN_SESSION' : 'IN_PROGRESS',
    outcome: finished ? ((finished.data as any)?.outcome ?? 'completed') : null,
    surveyVersion: 1,
    // The ending is stored with the answers, as conditions after the session read it.
    answers: ended ? { ...answers, 'session.ending': (ended.data as any).ending } : answers,
    sessionEnding: ended ? (ended.data as any).ending : null,
    stopReason: null,
    sessionId: started ? `s-${id}` : null,
    startedAt: at(0),
    finishedAt: finished ? finished.at : null,
    events,
    ...extra,
  };
}

const pre = [['opened'], ['page', 'p1'], ['consented'], ['page', 'p2'], ['page', 'p3'], ['page', 'p4']] as [string, string?][];
const session = (ending: string, durationSeconds: number) =>
  [['session_started', 'p4'], ['session_ended', 'p4', { ending, durationSeconds, source: 'participant' }]] as [string, string, any?][];
const about = { consent: true, used: 'yes', which: ['a', 'b'], age: 30, 'sus.r1': 4, 'sus.r2': 3, 'sus.r3': NO_ANSWER };

/** Ten participants: 4 complete, 1 time limit, 2 lost, 1 left, 1 screened out, 1 declined, 1 still on page 2. */
function seed(): ResultRun[] {
  return [
    run('aaaa1', [...pre, ...session('completed', 600), ['page', 'p5'], ['finished', null, { outcome: 'completed' }]], { ...about, natural: 70 }),
    run('aaaa2', [...pre, ...session('completed', 540), ['page', 'p5'], ['finished', null, { outcome: 'completed' }]], { ...about, used: 'no', natural: 50 }),
    run('aaaa3', [...pre, ...session('completed', 580), ['page', 'p5'], ['finished', null, { outcome: 'completed' }]], { ...about, natural: SLIDER_NOT_MOVED }),
    run('aaaa4', [...pre, ...session('completed', 620), ['page', 'p5'], ['finished', null, { outcome: 'completed' }]], { ...about, natural: 90 }),
    run('aaaa5', [...pre, ...session('time_limit', 900), ['page', 'p5'], ['finished', null, { outcome: 'completed' }]], { ...about, natural: 40 }),
    run('aaaa6', [...pre, ...session('connection_lost', 250), ['page', 'p6'], ['finished', null, { outcome: 'failed' }]], { ...about, why: 'It broke up' }),
    run('aaaa7', [...pre, ...session('connection_lost', 100), ['page', 'p6']], { ...about }),
    run('aaaa8', [...pre, ...session('left', 95), ['page', 'p6'], ['finished', null, { outcome: 'dropped_out' }]], { ...about, why: NO_ANSWER }),
    run('aaaa9', [['opened'], ['page', 'p1'], ['consented'], ['page', 'p2'], ['finished', null, { outcome: 'screened_out' }]], { consent: true, used: 'no', age: 17 }),
    run('aaab0', [['opened'], ['page', 'p1'], ['declined_consent', 'p1'], ['finished', null, { outcome: 'declined_consent' }]], { consent: false }),
    run('aaab1', [['opened'], ['page', 'p1'], ['consented'], ['page', 'p2']], { consent: true }),
  ];
}

function survey() {
  const c = fullSurvey();
  (c.pages[5].components[0] as any).stopReason = true;
  return c;
}

describe('survey results (#1188)', () => {
  it('counts the funnel from the journey', () => {
    const f = funnel(survey(), seed());
    expect(f.rows.map((r) => [r.key, r.count])).toEqual([
      ['opened', 11],
      ['consented', 10],
      ['pre_survey', 8],
      ['session_started', 8],
      ['session_completed', 4],
      ['finished', 7],
    ]);
    expect(f.finishedAfterEarlyEnd).toBe(2); // aaaa6 lost, aaaa8 left, both answered the follow-up
    expect(f.screenedOut).toBe(1);
    expect(f.declinedConsent).toBe(1);
    expect(f.leftBeforeSession).toBe(1); // aaab1, still on page 2
  });

  it('leaves out rows a survey has no step for', () => {
    const c = survey();
    c.pages = c.pages.filter((p) => p.kind !== 'session' && !p.components.some((x) => x.type === 'consent'));
    expect(funnel(c, seed()).rows.map((r) => r.key)).toEqual(['opened', 'finished']);
  });

  it('gives the overview cards, with the median session length', () => {
    expect(overview(seed())).toEqual({ opened: 11, finished: 7, sessionsStarted: 8, sessionsCompleted: 4, medianSessionSeconds: 560 });
  });

  it('counts how sessions ended, and why those that ended early stopped', () => {
    const e = sessionEndings(seed());
    expect(e.started).toBe(8);
    expect(e.counts).toEqual({ completed: 4, time_limit: 1, connection_lost: 2, agent_error: 0, left: 1, running: 0 });
    const s = stopReasons(survey(), seed());
    expect(s.endedEarly).toBe(3);
    expect(s.answered).toBe(1);
    expect(s.question?.type === 'free_text' && s.question.texts).toEqual(['It broke up']);
    expect(stopReasons(fullSurvey(), seed()).question).toBeNull();
  });

  it('summarises every question type', () => {
    const q = Object.fromEntries(questionSummaries(survey(), seed()).map((s) => [s.componentId, s]));
    const used = q.used as any;
    expect(used.n).toBe(10 - 1); // everyone with an answer
    expect(used.options.map((o: any) => [o.label, o.count])).toEqual([['Yes', 7], ['No', 2]]);
    const which = q.which as any;
    expect(which.conditional).toBe(true);
    expect(which.options.map((o: any) => o.count)).toEqual([8, 8, 0]);
    const sus = q.sus as any;
    expect(sus.rows.map((r: any) => [r.n, r.mean])).toEqual([[8, 5], [8, 4], [0, null]]);
    expect(sus.rows[0].counts).toEqual([0, 0, 0, 0, 8]);
    expect(sus.noAnswer).toBe(0); // they answered other rows
    const natural = q.natural as any;
    expect(natural.n).toBe(4);
    expect(natural.noAnswer).toBe(1);
    expect(natural.stats).toEqual({ mean: 62.5, sd: 22.2, median: 60, min: 40, max: 90 });
    expect(natural.bins).toHaveLength(10);
    expect(natural.bins.reduce((a: number, b: any) => a + b.count, 0)).toBe(4);
    const age = q.age as any;
    expect(age.stats.median).toBe(30);
    expect((q.why as any).texts).toEqual(['It broke up']);
  });

  it('lists each participant with outcome, session and last step', () => {
    const c = survey();
    const rows = Object.fromEntries(seed().map((r) => [r.id, participantRow(c, r)]));
    expect(rows.aaaa1).toMatchObject({ label: 'p-aaaa', outcome: 'completed', sessionEnding: 'completed', sessionSeconds: 600, lastStep: 'End' });
    expect(rows.aaaa7).toMatchObject({ outcome: 'in_progress', sessionEnding: 'connection_lost', sessionSeconds: 100, lastStep: '6 · Why did you stop?' });
    expect(rows.aaaa9).toMatchObject({ outcome: 'screened_out', sessionSeconds: null, lastStep: '2 · About you' });
    expect(rows.aaab0).toMatchObject({ outcome: 'declined_consent', lastStep: '1 · Welcome & consent' });
    expect(Object.values(rows).map((r) => r.stoppedAt)).toEqual([
      'finished', 'finished', 'finished', 'finished', // completed
      'session_started', // time limit: fell short of "session completed"
      'session_started', 'session_started', 'session_started', // lost or left
      'consented', 'opened', 'consented', // screened out, declined, still on page 2
    ]);
  });

  it("shows one participant's journey, with the session page folded into its start", () => {
    const steps = journey(survey(), seed()[5]);
    expect(steps.map((s) => s.label)).toEqual([
      'Opened', 'Welcome & consent', 'Consented', 'About you', 'How it works', 'Session started', 'Connection lost', 'Why did you stop?', 'End',
    ]);
    expect(steps[6]).toMatchObject({ kind: 'session_ended', ending: 'connection_lost', detail: 'after 4:10' });
    expect(steps[1].seconds).toBe(60);
    const gone = run('x', [...pre, ['session_started', 'p4'], ['session_ended', 'p4', { ending: 'connection_lost', durationSeconds: 61, source: 'server', serverCause: 'participant_gone' }]]);
    expect(journey(survey(), gone).at(-1)?.detail).toBe("after 1:01 · didn't come back within 2 min");
  });

  it("groups one participant's answers by page, with labels, and says which pages they didn't see", () => {
    const groups = answerGroups(survey(), seed()[5]);
    expect(groups.map((g) => [g.title, g.notShown])).toEqual([
      ['1 · Welcome & consent', null],
      ['2 · About you', null],
      ['5 · After', 'not_on_path'],
      ['6 · Why did you stop?', null],
    ]);
    expect(groups[0].items).toEqual([{ componentId: 'consent', label: 'Consent', value: 'Agreed (version 1)' }]);
    expect(groups[1].items.map((i) => [i.label, i.value])).toEqual([
      ['Used a voice assistant?', 'Yes'],
      ['Which ones?', 'A; B'],
      ['Age', '30'],
      ['Easy', '5 / 5'],
      ['Fun', '4 / 5'],
      ['Calm', 'No answer'],
    ]);
    const onPage2 = answerGroups(survey(), seed()[10]);
    expect(onPage2.map((g) => g.notShown)).toEqual([null, null, 'not_reached', 'not_reached']);
  });

  it('computes stats and bins', () => {
    expect(stats([1])).toEqual({ mean: 1, sd: null, median: 1, min: 1, max: 1 });
    expect(histogram([1, 2, 2, 5], 1, 5, 1).map((b) => b.count)).toEqual([1, 2, 0, 0, 1]);
    const ten = histogram([0, 100, 55], 0, 100, 0);
    expect(ten).toHaveLength(10);
    expect(ten[9].count).toBe(1); // the top value lands in the last bin
    expect(histogram([3], 3, 3, 0)).toEqual([{ from: 3, to: 3, count: 1 }]);
  });

  it('reads the transcript from stored messages, leaving out discarded and empty lines', () => {
    const m = (messageType: string, content: string, role: string | null, metadata: unknown = null, s = 0) =>
      ({ messageType, content, role, metadata, timestamp: at(s) });
    expect(
      transcriptLines([
        m('agent_text', 'Hello!', 'assistant', null, 2),
        m('transcript', 'Hi there', 'user', { envelope: { data: { discarded: false } } }, 9),
        m('transcript_chunk', 'uh', 'user', { envelope: { data: { discarded: true } } }, 10),
        m('user_text', '  ', 'user', null, 11),
      ]),
    ).toEqual([
      { speaker: 'agent', text: 'Hello!', at: at(2).toISOString() },
      { speaker: 'participant', text: 'Hi there', at: at(9).toISOString() },
    ]);
  });
});
