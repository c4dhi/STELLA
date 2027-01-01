import { jest } from '@jest/globals';
import { SurveyExportService } from './survey-export.service.js';
import { fullSurvey } from './survey-fixture.js';
import { FIXED_KEYS } from './survey-export.js';

function make() {
  const runs = [
    {
      id: 'run-1',
      projectId: 'proj-1',
      projectSurveyId: 'ps-1',
      surveyVersion: 1,
      status: 'FINISHED',
      outcome: 'completed',
      sessionEnding: 'completed',
      deviceType: 'desktop',
      startedAt: new Date('2027-01-01T10:00:00.000Z'),
      finishedAt: new Date('2027-01-01T10:09:00.000Z'),
      answers: { consent: true, used: 'yes', which: ['a'], age: 21 },
      urlParams: { PROLIFIC_PID: 'abc123' },
      participantCode: 's-ABCD2345',
      stopReason: null,
      sessionId: 'sess-1',
      events: [{ type: 'session_ended', data: { durationSeconds: 90 } }],
    },
    {
      id: 'run-2',
      projectId: 'proj-1',
      projectSurveyId: 'ps-1',
      surveyVersion: 1,
      status: 'IN_PROGRESS',
      outcome: null,
      sessionEnding: null,
      deviceType: 'phone',
      startedAt: new Date('2027-01-02T10:00:00.000Z'),
      finishedAt: null,
      answers: {},
      urlParams: {},
      participantCode: null,
      stopReason: 'Got bored',
      sessionId: null,
      events: [],
    },
  ];
  const content = fullSurvey();
  content.settings.panel = {
    keepParams: ['PROLIFIC_PID'],
    redirects: {},
    showCode: false,
  };
  const prisma: any = {
    surveyRun: { findMany: jest.fn(async () => runs) },
    projectSurveyVersion: { findUnique: jest.fn(async () => ({ content })) },
    message: {
      groupBy: jest.fn(async () => [
        { sessionId: 'sess-1', _count: { _all: 6 } },
      ]),
    },
  };
  const config: any = { get: jest.fn(() => 'https://app.test') };
  return { service: new SurveyExportService(prisma, config), prisma, runs };
}

describe('SurveyExportService.build', () => {
  it("fetches only this project's runs, in order, with their journey events", async () => {
    const { service, prisma } = make();
    await service.build('proj-1');
    expect(prisma.surveyRun.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { projectId: 'proj-1' },
        orderBy: { startedAt: 'asc' },
      }),
    );
  });

  it('builds a header row with the fixed columns, kept URL parameters and every question', async () => {
    const { service } = make();
    const { csv } = await service.build('proj-1');
    const header = csv.split('\r\n')[0];
    expect(header).toBe(
      [
        ...FIXED_KEYS,
        'url_PROLIFIC_PID',
        'consent',
        'used',
        'which',
        'age',
        'sus.r1',
        'sus.r2',
        'sus.r3',
        'natural',
        'why',
      ].join(','),
    );
  });

  it('gives one row per run, with session metrics and the transcript link only where there is a session', async () => {
    const { service } = make();
    const { csv, rowCount } = await service.build('proj-1');
    const lines = csv.trim().split('\r\n');
    const headers = lines[0].split(',');
    const cell = (line: string, key: string) =>
      line.split(',')[headers.indexOf(key)];

    expect(rowCount).toBe(2);
    expect(lines).toHaveLength(3); // header + 2 rows

    const row1 = lines[1];
    expect(cell(row1, 'participant_id')).toBe('run-1');
    expect(cell(row1, 'transcript_url')).toBe(
      'https://app.test/session/sess-1',
    );
    expect(cell(row1, 'session_seconds')).toBe('90');
    expect(cell(row1, 'message_count')).toBe('6'); // from the grouped count
    expect(cell(row1, 'url_PROLIFIC_PID')).toBe('abc123');
    expect(cell(row1, 'participant_code')).toBe('s-ABCD2345');

    const row2 = lines[2];
    expect(cell(row2, 'participant_id')).toBe('run-2');
    expect(cell(row2, 'status')).toBe('IN_PROGRESS');
    expect(cell(row2, 'device_type')).toBe('phone');
    expect(cell(row2, 'transcript_url')).toBe(''); // no session yet
    expect(cell(row2, 'message_count')).toBe('');
    expect(cell(row2, 'participant_code')).toBe('');
    expect(cell(row2, 'stop_reason')).toBe('Got bored'); // SurveyRun.stopReason, not recomputed
  });

  it('never carries a participant name or email, even if the run row has one (#292/#294)', async () => {
    const { service, runs } = make();
    // A future join could add these to the raw row; the export must still
    // never surface them, since it identifies a participant only by the
    // run id, the participant code and the kept URL parameters.
    (runs[0] as unknown as Record<string, unknown>).participantName =
      'Jane Doe';
    (runs[0] as unknown as Record<string, unknown>).email = 'jane@example.com';
    const { csv, codebookCsv } = await service.build('proj-1');
    const header = csv.split('\r\n')[0].split(',');
    expect(header).not.toContain('participantName');
    expect(header).not.toContain('email');
    expect(csv).not.toContain('Jane Doe');
    expect(csv).not.toContain('jane@example.com');
    expect(codebookCsv).not.toContain('participantName');
    expect(codebookCsv).not.toContain('email');
  });

  it('skips the message count lookup when no run has a session yet', async () => {
    const { service, prisma, runs } = make();
    runs[0].sessionId = null;
    await service.build('proj-1');
    expect(prisma.message.groupBy).not.toHaveBeenCalled();
  });

  it('builds a codebook covering the same columns as the export', async () => {
    const { service } = make();
    const { csv, codebookCsv } = await service.build('proj-1');
    const header = csv.split('\r\n')[0].split(',');
    const codebookColumns = codebookCsv
      .trim()
      .split('\r\n')
      .slice(1)
      .map((line) => line.split(',')[0]);
    expect(codebookColumns).toEqual(header);
  });
});

describe('SurveyExportService.codebook', () => {
  it("asks only for each run's survey version, not the runs themselves", async () => {
    const { service, prisma } = make();
    await service.codebook('proj-1');
    expect(prisma.surveyRun.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { projectId: 'proj-1' },
        select: { projectSurveyId: true, surveyVersion: true },
        distinct: ['projectSurveyId', 'surveyVersion'],
      }),
    );
    expect(prisma.message.groupBy).not.toHaveBeenCalled();
  });

  it('matches the codebook build() would have produced, without building the rows', async () => {
    const { service } = make();
    const fromBuild = await service.build('proj-1');
    const { service: other } = make();
    const fromCodebook = await other.codebook('proj-1');
    expect(fromCodebook.codebookCsv).toBe(fromBuild.codebookCsv);
  });
});
