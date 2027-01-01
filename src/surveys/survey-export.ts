/**
 * One CSV row per participant, with a codebook (#1189). Pure functions; the
 * service fetches each run's own survey version, its events and its session
 * metrics, and hands them to these.
 */
import {
  ComponentType,
  SESSION_ENDINGS,
  SurveyContent,
} from './survey-content.js';
import {
  Answers,
  AnswerValue,
  NO_ANSWER,
  SLIDER_NOT_MOVED,
} from './survey-logic.js';
import { answersOnPath } from './survey-run.js';

/** One answerable component: every question and the consent checkbox; a matrix is one column per row. */
export interface ExportColumn {
  key: string;
  pageId: string;
  question: string;
  type: ComponentType;
  /** Choice options or matrix point labels, for the codebook and for turning an id into its label. */
  values?: { id: string; label: string }[];
}

/** The columns this survey's content defines, in page then component order. */
export function columnsOf(content: SurveyContent): ExportColumn[] {
  const columns: ExportColumn[] = [];
  for (const page of content.pages) {
    for (const c of page.components) {
      if (c.type === 'consent') {
        columns.push({
          key: c.id,
          pageId: page.id,
          question: 'Consent',
          type: 'consent',
          values: [
            { id: 'true', label: 'Agreed' },
            { id: 'false', label: 'Declined' },
          ],
        });
        continue;
      }
      switch (c.type) {
        case 'single_choice':
        case 'multiple_choice':
          columns.push({
            key: c.id,
            pageId: page.id,
            question: c.question,
            type: c.type,
            values: c.options.map((o) => ({ id: o.id, label: o.label })),
          });
          break;
        case 'matrix':
          for (const row of c.rows) {
            columns.push({
              key: `${c.id}.${row.id}`,
              pageId: page.id,
              question: `${c.question} — ${row.label}`,
              type: 'matrix',
              // Point labels: only the two ends are required; a blank middle label falls
              // back to its 1-based point number, the same as the results view shows it.
              values: c.pointLabels.map((label, i) => ({
                id: String(i),
                label: label || String(i + 1),
              })),
            });
          }
          break;
        case 'free_text':
        case 'number':
        case 'slider':
          columns.push({
            key: c.id,
            pageId: page.id,
            question: c.question,
            type: c.type,
          });
          break;
        // 'text' and 'image' carry no answer.
      }
    }
  }
  return columns;
}

/** Every column across several content versions, each kept once, in first-seen order. */
export function mergeColumns(columnSets: ExportColumn[][]): ExportColumn[] {
  const byKey = new Map<string, ExportColumn>();
  for (const columns of columnSets) {
    for (const column of columns)
      if (!byKey.has(column.key)) byKey.set(column.key, column);
  }
  return [...byKey.values()];
}

/** Every URL parameter name any of these content versions kept from the link (#1187), in first-seen order. */
export function urlParamKeysOf(contents: SurveyContent[]): string[] {
  const seen = new Set<string>();
  for (const content of contents)
    for (const name of content.settings.panel?.keepParams ?? []) seen.add(name);
  return [...seen];
}

/** One answer, as a CSV cell: blank for not reached, left unanswered, or a slider never touched. */
export function cellValue(
  column: ExportColumn,
  raw: AnswerValue | undefined,
): string {
  if (raw === undefined || raw === NO_ANSWER || raw === SLIDER_NOT_MOVED)
    return '';
  if (column.type === 'consent')
    return raw === true ? 'Agreed' : raw === false ? 'Declined' : '';
  if (Array.isArray(raw))
    return raw.map((id) => labelOf(column, id)).join('; ');
  if (column.type === 'single_choice' || column.type === 'matrix')
    return labelOf(column, String(raw));
  return String(raw);
}

function labelOf(column: ExportColumn, id: string): string {
  return column.values?.find((v) => v.id === id)?.label ?? id;
}

// ─── Fixed columns, the same on every export ───────────────────────────────

export interface FixedColumnDef {
  key: string;
  question: string;
  values?: string;
}

export const FIXED_COLUMNS: FixedColumnDef[] = [
  {
    key: 'participant_id',
    question:
      'A pseudonymous id for this run, unrelated to any name or code shown to the participant',
  },
  {
    key: 'status',
    question: 'Where the run is now',
    values: 'IN_PROGRESS; IN_SESSION; FINISHED',
  },
  {
    key: 'outcome',
    question: 'How the run ended',
    values: 'completed; screened_out; failed; dropped_out; declined_consent',
  },
  {
    key: 'stop_reason',
    question:
      "The participant's own reason for stopping, if a question asked and they answered it",
  },
  {
    key: 'session_ending',
    question: 'How the conversation itself ended, when there was one',
    values: SESSION_ENDINGS.join('; '),
  },
  {
    key: 'device_type',
    question: "The participant's device, from their browser",
    values: 'phone; tablet; desktop; unknown',
  },
  {
    key: 'started_at',
    question: 'When the participant opened the survey link (ISO 8601, UTC)',
  },
  {
    key: 'finished_at',
    question: 'When the run finished (ISO 8601, UTC); blank while still going',
  },
  {
    key: 'session_seconds',
    question:
      'How long the conversation lasted, in seconds; blank if there was none or it has not ended',
  },
  {
    key: 'message_count',
    question:
      'Number of messages exchanged in the conversation; blank if there was none',
  },
  {
    key: 'transcript_url',
    question: 'Link to the session, where the transcript can be read',
  },
  {
    key: 'participant_code',
    question:
      "The short code shown to the participant, for panels that ask for one (#1187); blank where the survey doesn't show one",
  },
];

export const FIXED_KEYS: string[] = FIXED_COLUMNS.map((c) => c.key);

// ─── One row ────────────────────────────────────────────────────────────────

export interface RunForExport {
  id: string;
  status: string;
  outcome: string | null;
  sessionEnding: string | null;
  deviceType: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  answers: Answers;
  urlParams: Record<string, string>;
  participantCode: string | null;
  stopReason: string | null;
  sessionSeconds: number | null;
  messageCount: number | null;
  transcriptUrl: string | null;
}

/**
 * One export row. `content` is this run's own survey version, so only the
 * questions it actually defines are read from `run.answers`, and each is
 * labelled with that version's own wording — never the merged list's, which
 * may come from a different version with a renamed option. `columns` is the
 * full, merged column list this row is placed into (keys absent from this
 * run's own version stay blank).
 */
export function rowOf(
  content: SurveyContent,
  columns: ExportColumn[],
  urlParamKeys: string[],
  run: RunForExport,
): Record<string, string> {
  const onPath = answersOnPath(content, run.answers);
  const ownColumns = new Map(columnsOf(content).map((c) => [c.key, c]));
  const row: Record<string, string> = {
    participant_id: run.id,
    status: run.status,
    outcome: run.outcome ?? '',
    stop_reason: run.stopReason ?? '',
    session_ending: run.sessionEnding ?? '',
    device_type: run.deviceType ?? '',
    started_at: run.startedAt.toISOString(),
    finished_at: run.finishedAt ? run.finishedAt.toISOString() : '',
    session_seconds:
      run.sessionSeconds === null ? '' : String(run.sessionSeconds),
    message_count: run.messageCount === null ? '' : String(run.messageCount),
    transcript_url: run.transcriptUrl ?? '',
    participant_code: run.participantCode ?? '',
  };
  for (const name of urlParamKeys)
    row[`url_${name}`] = run.urlParams[name] ?? '';
  for (const column of columns)
    row[column.key] = cellValue(
      ownColumns.get(column.key) ?? column,
      onPath[column.key],
    );
  return row;
}

/** The last session_ended event's recorded duration, or null with none or it hasn't ended. */
export function sessionSecondsOf(
  events: { type: string; data: unknown }[],
): number | null {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type !== 'session_ended') continue;
    const d = (events[i].data ?? {}) as { durationSeconds?: unknown };
    return typeof d.durationSeconds === 'number' ? d.durationSeconds : null;
  }
  return null;
}

// ─── CSV ────────────────────────────────────────────────────────────────────

// Participants control free-text answers and the kept URL parameters,
// so a cell starting with one of these can be read as a formula by a
// spreadsheet (OWASP "CSV injection"). A leading "'" defuses it there;
// a plain CSV reader just sees it as the first character of the cell.
const FORMULA_PREFIX = /^[=+\-@\t\r]/;
// A signed or unsigned plain number never starts a formula, so "-5" and
// "+2.5" (session metrics, numeric answers) are left alone.
const PLAIN_NUMBER = /^[+-]?\d+(\.\d+)?$/;

function escapeCell(value: string): string {
  const risky = FORMULA_PREFIX.test(value) && !PLAIN_NUMBER.test(value);
  const safe = risky ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** A CSV document: a header row, then one row per item, CRLF-terminated for spreadsheet apps. */
export function toCsv(
  headers: string[],
  rows: Record<string, string>[],
): string {
  const lines = [headers.map(escapeCell).join(',')];
  for (const row of rows)
    lines.push(headers.map((h) => escapeCell(row[h] ?? '')).join(','));
  return lines.join('\r\n') + '\r\n';
}

export interface CodebookRow {
  column: string;
  question: string;
  type: string;
  values: string;
}

/** One row per column this export can produce: the fixed ones, then every question. */
export function codebookRows(
  columns: ExportColumn[],
  urlParamKeys: string[],
): CodebookRow[] {
  const fixed: CodebookRow[] = FIXED_COLUMNS.map((c) => ({
    column: c.key,
    question: c.question,
    type: 'fixed',
    values: c.values ?? '',
  }));
  const urlParams: CodebookRow[] = urlParamKeys.map((name) => ({
    column: `url_${name}`,
    question: `The "${name}" URL parameter kept from the survey link, if this survey keeps it`,
    type: 'fixed',
    values: '',
  }));
  const questions: CodebookRow[] = columns.map((c) => ({
    column: c.key,
    question: c.question,
    type: c.type,
    values: c.values
      ? c.values.map((v) => `${v.id}=${v.label}`).join('; ')
      : '',
  }));
  return [...fixed, ...urlParams, ...questions];
}

export function codebookCsv(
  columns: ExportColumn[],
  urlParamKeys: string[],
): string {
  const rows = codebookRows(columns, urlParamKeys).map((r) => ({
    column: r.column,
    question: r.question,
    type: r.type,
    values: r.values,
  }));
  return toCsv(['column', 'question', 'type', 'values'], rows);
}
