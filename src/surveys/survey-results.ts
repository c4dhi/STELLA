/**
 * The results of one survey (#1188): where participants dropped out, how their
 * sessions ended and why they stopped, what they answered per question, and
 * one participant's journey and answers. Pure; SurveyResultsService fetches
 * the runs and their journey events (#1186) and hands them to these.
 */
import { QUESTION_TYPES, SESSION_ENDINGS, SessionEnding, SurveyComponent, SurveyContent, SurveyPage } from './survey-content.js';
import { Answers, AnswerValue, NO_ANSWER, SLIDER_NOT_MOVED } from './survey-logic.js';
import { pathPageIds } from './survey-run.js';

export interface ResultEvent {
  type: string;
  pageId: string | null;
  at: Date;
  data: unknown;
}

/** One participant's run, as the results read it. */
export interface ResultRun {
  id: string;
  status: 'IN_PROGRESS' | 'IN_SESSION' | 'FINISHED';
  outcome: string | null;
  surveyVersion: number;
  answers: Answers;
  sessionEnding: string | null;
  stopReason: string | null;
  sessionId: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  /** In time order. */
  events: ResultEvent[];
}

const EARLY_ENDINGS: SessionEnding[] = ['connection_lost', 'agent_error', 'left'];
const NOT_FINISHING: string[] = ['screened_out', 'declined_consent'];

const sessionPage = (content: SurveyContent) => content.pages.find((p) => p.kind === 'session') ?? null;
const hasConsent = (content: SurveyContent) => content.pages.some((p) => p.components.some((c) => c.type === 'consent'));
const has = (run: ResultRun, type: string) => run.events.some((e) => e.type === type);

/** Reached the end of the survey, whatever happened in the session, and wasn't stopped before it. */
export function finishedSurvey(run: ResultRun): boolean {
  return run.status === 'FINISHED' && !NOT_FINISHING.includes(run.outcome ?? '');
}

/** How long the conversation lasted, from the last session_ended event; null if it hasn't ended. */
export function sessionSeconds(run: ResultRun): number | null {
  for (let i = run.events.length - 1; i >= 0; i--) {
    const e = run.events[i];
    if (e.type !== 'session_ended') continue;
    const d = (e.data ?? {}) as { durationSeconds?: unknown };
    return typeof d.durationSeconds === 'number' ? d.durationSeconds : null;
  }
  return null;
}

// ─── Overview and funnel ────────────────────────────────────────────────────

export interface FunnelRow {
  key: 'opened' | 'consented' | 'pre_survey' | 'session_started' | 'session_completed' | 'finished';
  label: string;
  count: number;
}

export interface Funnel {
  rows: FunnelRow[];
  /** Finished the survey after a session that ended early (they still answered what came after). */
  finishedAfterEarlyEnd: number;
  screenedOut: number;
  declinedConsent: number;
  /** Stopped before the conversation without being screened out: closed the tab, or still on a page. */
  leftBeforeSession: number;
}

/** The funnel's steps for this survey, in order, each with whether a run got that far. */
function funnelSteps(content: SurveyContent): { key: FunnelRow['key']; label: string; reached: (r: ResultRun) => boolean }[] {
  const session = sessionPage(content);
  const started = (r: ResultRun) => has(r, 'session_started');
  const steps: { key: FunnelRow['key']; label: string; reached: (r: ResultRun) => boolean }[] = [
    { key: 'opened', label: 'Opened the link', reached: () => true },
  ];
  if (hasConsent(content)) steps.push({ key: 'consented', label: 'Consented', reached: (r) => has(r, 'consented') });
  if (session) {
    steps.push(
      {
        key: 'pre_survey',
        label: 'Finished pre-survey',
        reached: (r) => started(r) || r.events.some((e) => e.type === 'page' && e.pageId === session.id),
      },
      { key: 'session_started', label: 'Session started', reached: started },
      { key: 'session_completed', label: 'Session completed', reached: (r) => r.sessionEnding === 'completed' },
    );
  }
  steps.push({ key: 'finished', label: 'Finished survey', reached: finishedSurvey });
  return steps;
}

/**
 * The last funnel step a run reached before the first one it didn't. Steps
 * aren't strictly nested (a session that ended early can still finish the
 * survey), so this is where the participant first fell short.
 */
export function furthestStep(content: SurveyContent, run: ResultRun): FunnelRow['key'] {
  const steps = funnelSteps(content);
  const miss = steps.findIndex((s) => !s.reached(run));
  return steps[miss < 0 ? steps.length - 1 : Math.max(0, miss - 1)].key;
}

export function funnel(content: SurveyContent, runs: ResultRun[]): Funnel {
  const session = sessionPage(content);
  const rows = funnelSteps(content).map((s) => ({ key: s.key, label: s.label, count: runs.filter(s.reached).length }));
  return {
    rows,
    finishedAfterEarlyEnd: runs.filter((r) => finishedSurvey(r) && EARLY_ENDINGS.includes(r.sessionEnding as SessionEnding)).length,
    screenedOut: runs.filter((r) => r.outcome === 'screened_out').length,
    declinedConsent: runs.filter((r) => r.outcome === 'declined_consent').length,
    leftBeforeSession: session ? runs.filter((r) => r.status !== 'FINISHED' && !has(r, 'session_started')).length : 0,
  };
}

export interface Overview {
  opened: number;
  finished: number;
  sessionsStarted: number;
  sessionsCompleted: number;
  medianSessionSeconds: number | null;
}

export function overview(runs: ResultRun[]): Overview {
  const durations = runs.map(sessionSeconds).filter((s): s is number => s !== null);
  return {
    opened: runs.length,
    finished: runs.filter(finishedSurvey).length,
    sessionsStarted: runs.filter((r) => has(r, 'session_started')).length,
    sessionsCompleted: runs.filter((r) => r.sessionEnding === 'completed').length,
    medianSessionSeconds: durations.length ? median(durations) : null,
  };
}

// ─── Session endings and reasons ────────────────────────────────────────────

export interface SessionEndings {
  started: number;
  /** Per ending, plus `running` for sessions that haven't ended. */
  counts: Record<SessionEnding | 'running', number>;
}

export function sessionEndings(runs: ResultRun[]): SessionEndings {
  const counts = Object.fromEntries([...SESSION_ENDINGS, 'running'].map((k) => [k, 0])) as SessionEndings['counts'];
  const started = runs.filter((r) => has(r, 'session_started'));
  for (const r of started) {
    const k = (SESSION_ENDINGS as readonly string[]).includes(r.sessionEnding ?? '') ? (r.sessionEnding as SessionEnding) : 'running';
    counts[k]++;
  }
  return { started: started.length, counts };
}

export interface StopReasons {
  /** Participants whose session ended early: the ones the question is for. */
  endedEarly: number;
  answered: number;
  /** The reason question's summary over those participants; null when the survey has none. */
  question: QuestionSummary | null;
}

export function stopReasons(content: SurveyContent, runs: ResultRun[]): StopReasons {
  const early = runs.filter((r) => EARLY_ENDINGS.includes(r.sessionEnding as SessionEnding));
  const found = questions(content).find((q) => 'stopReason' in q.component && q.component.stopReason);
  const question = found ? summarise(found.component, found.page, early) : null;
  return { endedEarly: early.length, answered: question?.n ?? 0, question };
}

// ─── Answers per question ───────────────────────────────────────────────────

type Question = Exclude<SurveyComponent, { type: 'text' | 'image' | 'consent' }>;

function questions(content: SurveyContent): { component: Question; page: SurveyPage }[] {
  const out: { component: Question; page: SurveyPage }[] = [];
  for (const page of content.pages)
    for (const c of page.components) if (QUESTION_TYPES.includes(c.type)) out.push({ component: c as Question, page });
  return out;
}

const skipped = (v: AnswerValue | undefined) => v === NO_ANSWER || v === SLIDER_NOT_MOVED;
const given = (v: AnswerValue | undefined) =>
  v !== undefined && !skipped(v) && !(Array.isArray(v) && v.length === 0) && !(typeof v === 'string' && v.trim() === '');

export interface Stats {
  mean: number;
  sd: number | null;
  median: number;
  min: number;
  max: number;
}

export interface Bin {
  from: number;
  to: number;
  count: number;
}

interface SummaryBase {
  componentId: string;
  pageId: string;
  pageTitle: string;
  question: string;
  /** Participants who gave an answer. */
  n: number;
  /** Shown but skipped: "No answer", or a slider left untouched. */
  noAnswer: number;
  conditional: boolean;
}

export type QuestionSummary =
  | (SummaryBase & { type: 'single_choice' | 'multiple_choice'; options: { id: string; label: string; count: number }[] })
  | (SummaryBase & {
      type: 'matrix';
      points: number;
      pointLabels: string[];
      rows: { id: string; label: string; n: number; counts: number[]; mean: number | null }[];
    })
  | (SummaryBase & { type: 'number' | 'slider'; stats: Stats | null; bins: Bin[]; min: number | null; max: number | null })
  | (SummaryBase & { type: 'free_text'; texts: string[] });

/** At most this many free-text answers are sent; the count says how many there are. */
export const MAX_TEXTS = 100;

function summarise(c: Question, page: SurveyPage, runs: ResultRun[]): QuestionSummary {
  const base = {
    componentId: c.id,
    pageId: page.id,
    pageTitle: page.title,
    question: c.question,
    conditional: !!c.condition || !!page.condition,
  };
  if (c.type === 'matrix') {
    const rows = c.rows.map((row) => {
      const values = runs.map((r) => r.answers[`${c.id}.${row.id}`]);
      const points = values.filter((v): v is number => typeof v === 'number' && v >= 0 && v < c.points);
      const counts = Array.from({ length: c.points }, (_, i) => points.filter((v) => v === i).length);
      return { id: row.id, label: row.label, n: points.length, counts, mean: points.length ? round(mean(points) + 1) : null };
    });
    const anyGiven = runs.filter((r) => c.rows.some((row) => given(r.answers[`${c.id}.${row.id}`]))).length;
    const anySkipped = runs.filter(
      (r) => !c.rows.some((row) => given(r.answers[`${c.id}.${row.id}`])) && c.rows.some((row) => skipped(r.answers[`${c.id}.${row.id}`])),
    ).length;
    return { ...base, type: 'matrix', n: anyGiven, noAnswer: anySkipped, points: c.points, pointLabels: c.pointLabels, rows };
  }
  const values = runs.map((r) => r.answers[c.id]);
  const n = values.filter(given).length;
  const noAnswer = values.filter(skipped).length;
  switch (c.type) {
    case 'single_choice':
    case 'multiple_choice': {
      const picked = values.filter(given).flatMap((v) => (Array.isArray(v) ? v : [String(v)]));
      const options = c.options.map((o) => ({ id: o.id, label: o.label, count: picked.filter((p) => p === o.id).length }));
      return { ...base, type: c.type, n, noAnswer, options };
    }
    case 'number':
    case 'slider': {
      const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      const lo = c.type === 'slider' ? c.min : (c.min ?? (nums.length ? Math.min(...nums) : null));
      const hi = c.type === 'slider' ? c.max : (c.max ?? (nums.length ? Math.max(...nums) : null));
      return {
        ...base,
        type: c.type,
        n: nums.length,
        noAnswer,
        stats: nums.length ? stats(nums) : null,
        bins: lo !== null && hi !== null ? histogram(nums, lo, hi, c.type === 'slider' ? c.step : c.integer ? 1 : 0) : [],
        min: lo,
        max: hi,
      };
    }
    case 'free_text': {
      const texts = values.filter(given).map(String).reverse();
      return { ...base, type: 'free_text', n, noAnswer, texts: texts.slice(0, MAX_TEXTS) };
    }
  }
}

/** One summary per question, in survey order, over every participant who was shown it. */
export function questionSummaries(content: SurveyContent, runs: ResultRun[]): QuestionSummary[] {
  return questions(content).map(({ component, page }) => summarise(component, page, runs));
}

// ─── Participants ───────────────────────────────────────────────────────────

/** A short, stable label for a participant in the list; the run id stays the real key. */
export const participantLabel = (runId: string) => `p-${runId.replace(/-/g, '').slice(0, 4)}`;

function pageLabel(content: SurveyContent, pageId: string | null): string | null {
  if (!pageId) return null;
  const i = content.pages.findIndex((p) => p.id === pageId);
  return i < 0 ? null : `${i + 1} · ${content.pages[i].title}`;
}

export interface ParticipantRow {
  id: string;
  label: string;
  /** The outcome of a finished run; in_session or in_progress otherwise. */
  outcome: string;
  sessionEnding: string | null;
  sessionSeconds: number | null;
  stopReason: string | null;
  /** The last page they were on, or "End" once they got through the survey. */
  lastStep: string | null;
  /** The funnel step where they first fell short; the funnel's bars list participants by it. */
  stoppedAt: FunnelRow['key'];
  startedAt: string;
  sessionId: string | null;
}

export function participantRow(content: SurveyContent, run: ResultRun): ParticipantRow {
  const lastPage = [...run.events].reverse().find((e) => e.type === 'page' || e.type === 'back')?.pageId ?? null;
  const outcome = run.status === 'FINISHED' ? run.outcome ?? 'completed' : run.status === 'IN_SESSION' ? 'in_session' : 'in_progress';
  return {
    id: run.id,
    label: participantLabel(run.id),
    outcome,
    sessionEnding: run.sessionEnding,
    sessionSeconds: sessionSeconds(run),
    stopReason: run.stopReason,
    lastStep: finishedSurvey(run) ? 'End' : pageLabel(content, lastPage),
    stoppedAt: furthestStep(content, run),
    startedAt: run.startedAt.toISOString(),
    sessionId: run.sessionId,
  };
}

// ─── One participant ────────────────────────────────────────────────────────

export interface JourneyStep {
  kind: 'opened' | 'consented' | 'declined_consent' | 'page' | 'back' | 'session_started' | 'session_ended' | 'finished';
  label: string;
  at: string;
  /** Seconds until the next step, for pages. */
  seconds: number | null;
  ending?: string;
  /** More on a session ending: how long it lasted and who recorded it. */
  detail?: string;
}

const ENDING_LABELS: Record<string, string> = {
  completed: 'Session completed',
  time_limit: 'Time limit',
  connection_lost: 'Connection lost',
  agent_error: 'Agent error',
  left: 'Participant left',
};

export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;

export function journey(content: SurveyContent, run: ResultRun): JourneyStep[] {
  const session = sessionPage(content);
  const steps: JourneyStep[] = [];
  run.events.forEach((e, i) => {
    const next = run.events[i + 1];
    const at = e.at.toISOString();
    const data = (e.data ?? {}) as Record<string, unknown>;
    switch (e.type) {
      case 'opened':
        return steps.push({ kind: 'opened', label: 'Opened', at, seconds: null });
      case 'consented':
        return steps.push({ kind: 'consented', label: 'Consented', at, seconds: null });
      case 'declined_consent':
        return steps.push({ kind: 'declined_consent', label: 'Declined consent', at, seconds: null });
      case 'page':
      case 'back': {
        // The session page shows as "Session started" once they start it.
        if (session && e.pageId === session.id && next?.type === 'session_started') return;
        const title = content.pages.find((p) => p.id === e.pageId)?.title ?? 'A removed page';
        const seconds = next ? Math.round((next.at.getTime() - e.at.getTime()) / 1000) : null;
        return steps.push({ kind: e.type, label: e.type === 'back' ? `Back to ${title}` : title, at, seconds });
      }
      case 'session_started':
        return steps.push({ kind: 'session_started', label: 'Session started', at, seconds: null });
      case 'session_ended': {
        const ending = String(data.ending ?? '');
        const parts: string[] = [];
        if (typeof data.durationSeconds === 'number') parts.push(`after ${clock(data.durationSeconds)}`);
        if (data.serverCause === 'participant_gone') parts.push("didn't come back within 2 min");
        else if (data.source === 'server') parts.push('recorded by the server');
        return steps.push({ kind: 'session_ended', label: ENDING_LABELS[ending] ?? ending, at, seconds: null, ending, detail: parts.join(' · ') || undefined });
      }
      case 'finished':
        return steps.push({ kind: 'finished', label: 'End', at, seconds: null });
    }
  });
  return steps;
}

export interface AnswerItem {
  componentId: string;
  label: string;
  value: string;
}

export interface AnswerGroup {
  pageId: string;
  /** "2 · About you". */
  title: string;
  items: AnswerItem[];
  /** Why there are no answers: the page wasn't on their path, or they haven't got there. */
  notShown: 'not_on_path' | 'not_reached' | null;
}

function formatAnswer(c: SurveyComponent, v: AnswerValue, rowKey?: string): string {
  if (v === NO_ANSWER) return 'No answer';
  if (v === SLIDER_NOT_MOVED) return 'Not moved';
  switch (c.type) {
    case 'consent':
      return v === true ? `Agreed (version ${c.consentVersion})` : 'Declined';
    case 'single_choice':
    case 'multiple_choice': {
      const label = (id: string) => c.options.find((o) => o.id === id)?.label ?? id;
      return Array.isArray(v) ? (v.length ? v.map(label).join('; ') : 'None selected') : label(String(v));
    }
    case 'matrix':
      return rowKey && typeof v === 'number' ? `${v + 1} / ${c.points}` : String(v);
    case 'number':
      return c.unit ? `${v} ${c.unit}` : String(v);
    default:
      return String(v);
  }
}

/** The participant's answers by page, with the labels of the survey version they saw. */
export function answerGroups(content: SurveyContent, run: ResultRun): AnswerGroup[] {
  const path = pathPageIds(content, run.answers);
  const furthest = run.status === 'FINISHED' ? Infinity : Math.max(-1, ...path.map((id) => content.pages.findIndex((p) => p.id === id)));
  const groups: AnswerGroup[] = [];
  content.pages.forEach((page, index) => {
    const answerable = page.components.filter((c) => c.type === 'consent' || QUESTION_TYPES.includes(c.type));
    if (page.kind !== 'questions' || !answerable.length) return;
    const title = `${index + 1} · ${page.title}`;
    if (!path.includes(page.id)) {
      groups.push({ pageId: page.id, title, items: [], notShown: index > furthest ? 'not_reached' : 'not_on_path' });
      return;
    }
    const items: AnswerItem[] = [];
    for (const c of answerable) {
      if (c.type === 'matrix') {
        for (const row of c.rows) {
          const v = run.answers[`${c.id}.${row.id}`];
          if (v !== undefined) items.push({ componentId: `${c.id}.${row.id}`, label: row.label, value: formatAnswer(c, v, row.id) });
        }
        continue;
      }
      const v = run.answers[c.id];
      if (v === undefined) continue;
      const label = c.type === 'consent' ? 'Consent' : (c as Question).question;
      items.push({ componentId: c.id, label, value: formatAnswer(c, v) });
    }
    groups.push({ pageId: page.id, title, items, notShown: null });
  });
  return groups;
}

// ─── Transcript ─────────────────────────────────────────────────────────────

export interface TranscriptLine {
  speaker: 'participant' | 'agent';
  text: string;
  at: string;
}

export interface StoredMessage {
  role: string | null;
  messageType: string;
  content: string;
  timestamp: Date;
  metadata: unknown;
}

/**
 * The lines of a conversation from its stored messages. Speech the agent
 * threw away (a barge-in it didn't answer) and empty lines are left out.
 */
export function transcriptLines(messages: StoredMessage[]): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  for (const m of messages) {
    const meta = (m.metadata ?? {}) as { envelope?: { data?: { discarded?: unknown } } };
    if (meta.envelope?.data?.discarded === true) continue;
    const text = m.content?.trim();
    if (!text) continue;
    const agent = m.messageType === 'agent_text' || m.role === 'assistant' || m.role === 'agent';
    lines.push({ speaker: agent ? 'agent' : 'participant', text, at: m.timestamp.toISOString() });
  }
  return lines;
}

// ─── Numbers ────────────────────────────────────────────────────────────────

const round = (x: number) => Math.round(x * 10) / 10;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function stats(xs: number[]): Stats {
  const m = mean(xs);
  const sd = xs.length > 1 ? Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1)) : null;
  return { mean: round(m), sd: sd === null ? null : round(sd), median: median(xs), min: Math.min(...xs), max: Math.max(...xs) };
}

/**
 * Counts per bin over [lo, hi]: one bin per possible value when there are at
 * most 20 of them (a slider's steps, whole numbers), else ten equal bins.
 */
export function histogram(xs: number[], lo: number, hi: number, step: number): Bin[] {
  if (hi < lo) return [];
  const discrete = step > 0 && (hi - lo) / step + 1 <= 20;
  const count = discrete ? Math.round((hi - lo) / step) + 1 : hi === lo ? 1 : 10;
  const width = discrete ? step : (hi - lo) / count || 1;
  const bins: Bin[] = Array.from({ length: count }, (_, i) => ({
    from: round(lo + i * width),
    to: round(discrete || hi === lo ? lo + i * width : lo + (i + 1) * width),
    count: 0,
  }));
  for (const x of xs) {
    if (x < lo || x > hi) continue;
    const i = discrete ? Math.round((x - lo) / step) : Math.min(count - 1, Math.floor((x - lo) / width));
    if (bins[i]) bins[i].count++;
  }
  return bins;
}
