/** #1189: one row per participant, and the codebook that explains the columns. */
import { SESSION_ENDING_KEY } from './survey-content.js';
import { NO_ANSWER } from './survey-logic.js';
import { fullSurvey } from './survey-fixture.js';
import {
  cellValue,
  codebookRows,
  columnsOf,
  mergeColumns,
  rowOf,
  sessionSecondsOf,
  toCsv,
  urlParamKeysOf,
  FIXED_KEYS,
  type ExportColumn,
} from './survey-export.js';

describe('columnsOf', () => {
  it('has one column per question and the consent checkbox, matrix split by row, text and image left out', () => {
    const keys = columnsOf(fullSurvey()).map((c) => c.key);
    expect(keys).toEqual([
      'consent',
      'used',
      'which',
      'age',
      'sus.r1',
      'sus.r2',
      'sus.r3',
      'natural',
      'why',
    ]);
  });

  it('carries the question text and, for choices, the option labels', () => {
    const used = columnsOf(fullSurvey()).find((c) => c.key === 'used')!;
    expect(used.question).toBe('Used a voice assistant?');
    expect(used.values).toEqual([
      { id: 'yes', label: 'Yes' },
      { id: 'no', label: 'No' },
    ]);
  });

  it('a matrix row numbers an unlabelled point from 1, as the results view does', () => {
    const r1 = columnsOf(fullSurvey()).find((c) => c.key === 'sus.r1')!;
    expect(r1.question).toBe('How much do you agree? — Easy');
    expect(r1.values).toEqual([
      { id: '0', label: 'Strongly disagree' },
      { id: '1', label: '2' },
      { id: '2', label: '3' },
      { id: '3', label: '4' },
      { id: '4', label: 'Strongly agree' },
    ]);
  });
});

describe('mergeColumns', () => {
  it('keeps each column once, in first-seen order, across several survey versions', () => {
    const a: ExportColumn = {
      key: 'q1',
      pageId: 'p1',
      question: 'Q1',
      type: 'free_text',
    };
    const b: ExportColumn = {
      key: 'q2',
      pageId: 'p1',
      question: 'Q2',
      type: 'free_text',
    };
    const bRelabelled: ExportColumn = {
      key: 'q2',
      pageId: 'p1',
      question: 'Q2 (edited)',
      type: 'free_text',
    };
    expect(
      mergeColumns([
        [a, b],
        [bRelabelled, a],
      ]),
    ).toEqual([a, b]);
  });
});

describe('urlParamKeysOf', () => {
  it('merges the panel parameters several survey versions keep, each name once', () => {
    const v1 = {
      ...fullSurvey(),
      settings: {
        ...fullSurvey().settings,
        panel: { keepParams: ['PROLIFIC_PID'], redirects: {}, showCode: false },
      },
    };
    const v2 = {
      ...fullSurvey(),
      settings: {
        ...fullSurvey().settings,
        panel: {
          keepParams: ['PROLIFIC_PID', 'STUDY_ID'],
          redirects: {},
          showCode: false,
        },
      },
    };
    expect(urlParamKeysOf([v1, v2])).toEqual(['PROLIFIC_PID', 'STUDY_ID']);
  });

  it('is empty when no version uses a panel', () => {
    expect(urlParamKeysOf([fullSurvey()])).toEqual([]);
  });
});

describe('cellValue', () => {
  const used = columnsOf(fullSurvey()).find((c) => c.key === 'used')!;
  const which = columnsOf(fullSurvey()).find((c) => c.key === 'which')!;
  const r1 = columnsOf(fullSurvey()).find((c) => c.key === 'sus.r1')!;
  const consent = columnsOf(fullSurvey()).find((c) => c.key === 'consent')!;
  const why = columnsOf(fullSurvey()).find((c) => c.key === 'why')!;

  it('is blank for an answer not reached, explicitly "no answer", or a slider never touched', () => {
    expect(cellValue(used, undefined)).toBe('');
    expect(cellValue(used, NO_ANSWER)).toBe('');
    expect(cellValue(used, '__not_moved__')).toBe('');
  });

  it('turns a single choice id into its label', () => {
    expect(cellValue(used, 'no')).toBe('No');
  });

  it('joins multiple choice labels with "; "', () => {
    expect(cellValue(which, ['a', 'b'])).toBe('A; B');
  });

  it('turns a matrix point index into its label, or its 1-based point number where there is none', () => {
    expect(cellValue(r1, 0)).toBe('Strongly disagree');
    expect(cellValue(r1, 2)).toBe('3'); // the third point (0-based index 2), numbered as the results view does
  });

  it('reads consent as Agreed or Declined', () => {
    expect(cellValue(consent, true)).toBe('Agreed');
    expect(cellValue(consent, false)).toBe('Declined');
  });

  it('passes free text through as given', () => {
    expect(cellValue(why, "didn't understand me")).toBe("didn't understand me");
  });
});

describe('rowOf', () => {
  function run(overrides: Partial<Parameters<typeof rowOf>[3]> = {}) {
    return {
      id: 'run-1',
      status: 'FINISHED',
      outcome: 'completed',
      sessionEnding: 'completed',
      deviceType: 'desktop',
      startedAt: new Date('2027-01-01T10:00:00.000Z'),
      finishedAt: new Date('2027-01-01T10:09:00.000Z'),
      answers: {},
      urlParams: {},
      participantCode: 'WXYZ2345',
      stopReason: null,
      sessionSeconds: 120,
      messageCount: 8,
      transcriptUrl: 'http://app.test/session/s1',
      ...overrides,
    };
  }

  it('fills the fixed columns, the kept URL parameters, and every answer on the path taken', () => {
    const content = fullSurvey();
    const columns = columnsOf(content);
    const answers = {
      consent: true,
      used: 'no',
      which: ['a'], // not on the path: "used" was "no", so this never showed
      age: 34,
      'sus.r1': 3,
      'sus.r2': NO_ANSWER,
      'sus.r3': 1,
      [SESSION_ENDING_KEY]: 'completed',
      natural: 55,
    };
    const row = rowOf(
      content,
      columns,
      ['PROLIFIC_PID'],
      run({ answers, urlParams: { PROLIFIC_PID: 'abc123' } }),
    );

    expect(row.participant_id).toBe('run-1');
    expect(row.status).toBe('FINISHED');
    expect(row.outcome).toBe('completed');
    expect(row.stop_reason).toBe('');
    expect(row.session_ending).toBe('completed');
    expect(row.device_type).toBe('desktop');
    expect(row.started_at).toBe('2027-01-01T10:00:00.000Z');
    expect(row.finished_at).toBe('2027-01-01T10:09:00.000Z');
    expect(row.session_seconds).toBe('120');
    expect(row.message_count).toBe('8');
    expect(row.transcript_url).toBe('http://app.test/session/s1');
    expect(row.participant_code).toBe('WXYZ2345');
    expect(row.url_PROLIFIC_PID).toBe('abc123');

    expect(row.consent).toBe('Agreed');
    expect(row.used).toBe('No');
    expect(row.which).toBe(''); // hidden by its condition, even though an answer was stored
    expect(row.age).toBe('34');
    expect(row['sus.r1']).toBe('4'); // the 4th point (0-based index 3) has no label of its own
    expect(row['sus.r2']).toBe(''); // explicit "no answer"
    expect(row['sus.r3']).toBe('2'); // the 2nd point (0-based index 1)
    expect(row.natural).toBe('55');
    expect(row.why).toBe(''); // the page after the session that asks why was never reached
  });

  it("carries the run's own stop reason, stored rather than recomputed", () => {
    const content = fullSurvey();
    const columns = columnsOf(content);
    const answers = {
      consent: true,
      used: 'no',
      [SESSION_ENDING_KEY]: 'left',
      why: 'Got bored',
    };
    const row = rowOf(
      content,
      columns,
      [],
      run({
        answers,
        sessionEnding: 'left',
        outcome: 'dropped_out',
        stopReason: 'Got bored',
      }),
    );
    expect(row.stop_reason).toBe('Got bored');
    expect(row.why).toBe('Got bored'); // the free-text answer itself, a separate column
  });

  it('blanks out a fixed metric that has no value yet', () => {
    const row = rowOf(
      fullSurvey(),
      [],
      [],
      run({
        finishedAt: null,
        sessionSeconds: null,
        messageCount: null,
        transcriptUrl: null,
        participantCode: null,
      }),
    );
    expect(row.finished_at).toBe('');
    expect(row.session_seconds).toBe('');
    expect(row.message_count).toBe('');
    expect(row.participant_code).toBe('');
    expect(row.transcript_url).toBe('');
  });

  it("labels a run with its own version's wording, even where the merged header kept an earlier one", () => {
    function relabel(content: ReturnType<typeof fullSurvey>, label: string) {
      for (const page of content.pages) {
        const i = page.components.findIndex((c) => c.id === 'used');
        if (i === -1) continue;
        const used = page.components[i] as {
          options: { id: string; label: string }[];
        };
        page.components[i] = {
          ...page.components[i],
          options: used.options.map((o) =>
            o.id === 'yes' ? { ...o, label } : o,
          ),
        } as (typeof page.components)[number];
      }
      return content;
    }
    const v1 = fullSurvey(); // 'yes' labelled "Yes"
    const v2 = relabel(fullSurvey(), 'Rather yes');
    const merged = mergeColumns([columnsOf(v1), columnsOf(v2)]); // keeps v1's "Yes", first-seen

    const row = rowOf(v2, merged, [], run({ answers: { used: 'yes' } }));

    expect(row.used).toBe('Rather yes'); // v2's own wording, not the merged header's "Yes"
  });
});

describe('sessionSecondsOf', () => {
  it('reads the duration off the last session_ended event', () => {
    const events = [
      { type: 'opened', data: null },
      { type: 'session_ended', data: { durationSeconds: 45 } },
      { type: 'finished', data: null },
    ];
    expect(sessionSecondsOf(events)).toBe(45);
  });

  it('is null with no session_ended event, or one without a number', () => {
    expect(sessionSecondsOf([{ type: 'opened', data: null }])).toBeNull();
    expect(
      sessionSecondsOf([
        { type: 'session_ended', data: { durationSeconds: 'oops' } },
      ]),
    ).toBeNull();
  });
});

describe('toCsv', () => {
  it('quotes a cell that holds a comma, a quote or a newline', () => {
    const csv = toCsv(
      ['a', 'b'],
      [
        { a: 'x,y', b: 'say "hi"' },
        { a: 'line1\nline2', b: 'plain' },
      ],
    );
    expect(csv).toBe('a,b\r\n"x,y","say ""hi"""\r\n"line1\nline2",plain\r\n');
  });

  it('is just the header row with no rows', () => {
    expect(toCsv(['a', 'b'], [])).toBe('a,b\r\n');
  });

  it('defuses a cell a spreadsheet would read as a formula (CSV injection)', () => {
    const csv = toCsv(
      ['a'],
      [
        { a: '=1+1' },
        { a: '+SUM(A1)' },
        { a: '-HYPERLINK("http://evil")' },
        { a: '@SUM(A1)' },
        { a: '=HYPERLINK("http://evil")' },
        { a: 'plain text' },
      ],
    );
    const rows = csv.trim().split('\r\n').slice(1);
    expect(rows).toEqual([
      "'=1+1",
      "'+SUM(A1)",
      '"\'-HYPERLINK(""http://evil"")"',
      "'@SUM(A1)",
      '"\'=HYPERLINK(""http://evil"")"',
      'plain text',
    ]);
  });

  it('leaves a plain signed or decimal number alone, even though it starts with + or -', () => {
    const csv = toCsv(['a'], [{ a: '-5' }, { a: '+5' }, { a: '-5.25' }, { a: '5' }]);
    const rows = csv.trim().split('\r\n').slice(1);
    expect(rows).toEqual(['-5', '+5', '-5.25', '5']);
  });
});

describe('codebookRows', () => {
  it('lists the fixed columns, then the URL parameters kept, then every question', () => {
    const columns = columnsOf(fullSurvey());
    const rows = codebookRows(columns, ['PROLIFIC_PID']);
    expect(rows.map((r) => r.column)).toEqual([
      ...FIXED_KEYS,
      'url_PROLIFIC_PID',
      ...columns.map((c) => c.key),
    ]);
  });

  it("spells out a choice column's values as id=label", () => {
    const rows = codebookRows(columnsOf(fullSurvey()), []);
    const used = rows.find((r) => r.column === 'used')!;
    expect(used.values).toBe('yes=Yes; no=No');
  });

  it('numbers an unlabelled matrix point from 1, not its 0-based stored index', () => {
    const rows = codebookRows(columnsOf(fullSurvey()), []);
    const r1 = rows.find((r) => r.column === 'sus.r1')!;
    expect(r1.values).toBe(
      '0=Strongly disagree; 1=2; 2=3; 3=4; 4=Strongly agree',
    );
  });
});
