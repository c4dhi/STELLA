/**
 * One participant going through a survey (#1185): which page comes next, what
 * a page looks like to them, and whether their answers to it are acceptable.
 * Pure; SurveyRunsService fetches and saves around these.
 */
import {
  QUESTION_TYPES,
  SESSION_ENDING_KEY,
  SESSION_ENDINGS,
  SessionEnding,
  SurveyComponent,
  SurveyContent,
  SurveyPage,
} from './survey-content.js';
import {
  Answers,
  AnswerValue,
  NO_ANSWER,
  SLIDER_NOT_MOVED,
  canGoBack,
  evaluateCondition,
  shownOrder,
} from './survey-logic.js';

export { SESSION_ENDINGS };
export type { SessionEnding };

function pageIndex(content: SurveyContent, id: string): number {
  return content.pages.findIndex((p) => p.id === id);
}

function isVisible(page: SurveyPage, answers: Answers): boolean {
  return evaluateCondition(page.condition, answers);
}

/** The first page a participant sees, or null for a survey with no visible page. */
export function firstPageId(content: SurveyContent, answers: Answers = {}): string | null {
  return content.pages.find((p) => isVisible(p, answers))?.id ?? null;
}

/** The next visible page after `fromIndex` (exclusive), or null at the end. */
function nextVisibleFrom(content: SurveyContent, fromIndex: number, answers: Answers): string | null {
  for (let i = fromIndex + 1; i < content.pages.length; i++) {
    if (isVisible(content.pages[i], answers)) return content.pages[i].id;
  }
  return null;
}

/** Screening (#1187): this page ends the survey for these answers. */
export function screensOut(page: SurveyPage, answers: Answers): boolean {
  return page.kind === 'questions' && !!page.endSurveyIf && page.endSurveyIf.rules.length > 0 && evaluateCondition(page.endSurveyIf, answers);
}

/** The page after `currentId` for this participant, or null when the survey is done. */
export function nextPageId(content: SurveyContent, currentId: string, answers: Answers): string | null {
  return nextVisibleFrom(content, pageIndex(content, currentId), answers);
}

/**
 * Where a session ending sends the participant: the routed page, the next
 * page after the session ('next' or no route), or null for 'end'. A routed
 * page whose condition fails falls through to the next visible page after it.
 */
export function pageAfterSession(content: SurveyContent, ending: SessionEnding, answers: Answers): string | null {
  const s = content.pages.findIndex((p) => p.kind === 'session');
  if (s < 0) return null;
  const withEnding = { ...answers, [SESSION_ENDING_KEY]: ending };
  const target = content.pages[s].session?.routes?.[ending] ?? 'next';
  if (target === 'end') return null;
  if (target === 'next') return nextVisibleFrom(content, s, withEnding);
  const i = pageIndex(content, target);
  if (i < 0) return nextVisibleFrom(content, s, withEnding);
  return isVisible(content.pages[i], withEnding) ? target : nextVisibleFrom(content, i, withEnding);
}

/** The page Back goes to from the current one, or null when Back isn't allowed. */
export function backTarget(content: SurveyContent, history: string[]): string | null {
  if (history.length < 2) return null;
  const current = history[history.length - 1];
  const previous = history[history.length - 2];
  return canGoBack(content, current, previous) ? previous : null;
}

// ─── What the participant sees ─────────────────────────────────────────────

export type ShownOrders = Record<string, string[]>;

/**
 * The current page as the participant sees it: hidden components left out,
 * shuffled options and rows in this participant's order. The order shown is
 * returned too, so the caller can store it with the answers.
 */
export function renderPage(
  page: SurveyPage,
  answers: Answers,
  runId: string,
  known: ShownOrders,
): { page: SurveyPage; shownOrders: ShownOrders; conditionAnswers: Answers } {
  const shown: ShownOrders = {};
  const components: (SurveyComponent & { liveCondition?: true })[] = [];
  const onPage = new Set(pageAnswerKeys(page));
  const conditionAnswers: Answers = {};
  for (const c of page.components) {
    // A condition on an answer given on this same page is checked in the
    // browser as the participant answers; the earlier answers it also needs
    // are sent along. Any other condition is settled here.
    const live = !!c.condition?.rules.some((r) => onPage.has(r.questionId));
    if (live) {
      for (const r of c.condition!.rules) {
        if (!onPage.has(r.questionId) && answers[r.questionId] !== undefined) conditionAnswers[r.questionId] = answers[r.questionId];
      }
    } else if (!evaluateCondition(c.condition, answers)) {
      continue;
    }
    const extra = live ? { liveCondition: true as const } : {};
    if ((c.type === 'single_choice' || c.type === 'multiple_choice') && c.order === 'shuffle') {
      const options = known[c.id] ? reorder(c.options, known[c.id]) : shownOrder(c.options, 'shuffle', `${runId}:${c.id}`);
      shown[c.id] = options.map((o) => o.id);
      components.push({ ...c, options, ...extra });
    } else if (c.type === 'matrix' && c.rowOrder === 'shuffle') {
      const rows = known[c.id] ? reorder(c.rows, known[c.id]) : shownOrder(c.rows, 'shuffle', `${runId}:${c.id}`);
      shown[c.id] = rows.map((r) => r.id);
      components.push({ ...c, rows, ...extra });
    } else {
      components.push({ ...c, ...extra });
    }
  }
  return { page: { ...page, components }, shownOrders: shown, conditionAnswers };
}

/** Puts items in a stored order; items the order doesn't name go last, as entered. */
function reorder<T extends { id: string }>(items: T[], order: string[]): T[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const out = order.map((id) => byId.get(id)).filter((i): i is T => !!i);
  for (const i of items) if (!order.includes(i.id)) out.push(i);
  return out;
}

// ─── Checking a page's answers ─────────────────────────────────────────────

export type AnswerProblem = 'required' | 'invalid';

export interface PageCheck {
  /** The answers to keep, for this page's visible questions only. */
  accepted: Answers;
  /** Per component (or matrix row key): what is wrong. Blocks Continue. */
  errors: Record<string, AnswerProblem>;
  /** Reminder questions left unanswered; Continue again goes on. */
  reminders: string[];
  /** The participant didn't agree to the consent on this page. */
  declinedConsent: boolean;
}

type Question = Exclude<SurveyComponent, { type: 'text' | 'image' | 'consent' }>;
function isQuestion(c: SurveyComponent): c is Question {
  return QUESTION_TYPES.includes(c.type);
}

function isUnanswered(v: AnswerValue | undefined): boolean {
  return v === undefined || v === NO_ANSWER || v === SLIDER_NOT_MOVED || (Array.isArray(v) && v.length === 0) || (typeof v === 'string' && v.trim() === '');
}

function checkValue(c: SurveyComponent, v: AnswerValue, allowNoAnswer: boolean): boolean {
  if (v === NO_ANSWER) return allowNoAnswer;
  switch (c.type) {
    case 'consent':
      return typeof v === 'boolean';
    case 'single_choice':
      return typeof v === 'string' && c.options.some((o) => o.id === v);
    case 'multiple_choice': {
      if (!Array.isArray(v) || new Set(v).size !== v.length) return false;
      if (!v.every((id) => c.options.some((o) => o.id === id))) return false;
      if (v.length === 0) return true;
      if (c.minSelected !== undefined && v.length < c.minSelected) return false;
      return c.maxSelected === undefined || v.length <= c.maxSelected;
    }
    case 'free_text':
      return typeof v === 'string' && (c.maxLength === undefined || v.length <= c.maxLength);
    case 'number':
      return (
        typeof v === 'number' && Number.isFinite(v) &&
        (!c.integer || Number.isInteger(v)) &&
        (c.min === undefined || v >= c.min) && (c.max === undefined || v <= c.max)
      );
    case 'slider': {
      if (v === SLIDER_NOT_MOVED) return true;
      if (typeof v !== 'number' || v < c.min || v > c.max) return false;
      const steps = (v - c.min) / c.step;
      return Math.abs(steps - Math.round(steps)) < 1e-9;
    }
    default:
      return false;
  }
}

/**
 * Checks what a participant sent for one page. Nothing is shown as an error
 * before they press Continue: this runs only then. Required questions must
 * be answered; reminder questions are pointed out once (acknowledged=false)
 * and let through after that; optional questions may stay empty.
 */
export function checkPage(
  content: SurveyContent,
  page: SurveyPage,
  answersSoFar: Answers,
  submitted: Record<string, unknown>,
  acknowledged: boolean,
): PageCheck {
  const accepted: Answers = {};
  const errors: Record<string, AnswerProblem> = {};
  const reminders: string[] = [];
  let declinedConsent = false;
  // Conditions on the same page see the answers given on it so far.
  const live: Answers = { ...answersSoFar };

  for (const c of page.components) {
    if (!evaluateCondition(c.condition, live)) continue;
    if (c.type === 'consent') {
      const v = submitted[c.id];
      if (v === true) {
        accepted[c.id] = true;
      } else if (v === false) {
        accepted[c.id] = false;
        declinedConsent = true;
      } else {
        errors[c.id] = 'required';
      }
      live[c.id] = accepted[c.id];
      continue;
    }
    if (!isQuestion(c)) continue;
    const allowNoAnswer = c.answer !== 'required' && content.settings.showNoAnswer;
    const keys = c.type === 'matrix' ? c.rows.map((r) => `${c.id}.${r.id}`) : [c.id];
    for (const key of keys) {
      const v = submitted[key] as AnswerValue | undefined;
      if (v !== undefined) {
        const ok =
          c.type === 'matrix'
            ? v === NO_ANSWER ? allowNoAnswer : Number.isInteger(v) && (v as number) >= 0 && (v as number) < c.points
            : checkValue(c, v, allowNoAnswer);
        if (!ok) {
          errors[key] = 'invalid';
          continue;
        }
        accepted[key] = v;
        live[key] = v;
      }
      if (isUnanswered(v)) {
        // A slider nobody touched is stored as such, never as a number.
        if (c.type === 'slider' && v === undefined) accepted[key] = SLIDER_NOT_MOVED;
        if (c.answer === 'required') errors[key] = 'required';
        else if (c.answer === 'reminder' && v !== NO_ANSWER && !acknowledged) reminders.push(key);
      }
    }
  }
  // Not agreeing ends the survey, whatever else on the page is unanswered.
  if (declinedConsent) return { accepted, errors: {}, reminders: [], declinedConsent };
  return { accepted, errors, reminders: Object.keys(errors).length ? [] : reminders, declinedConsent };
}

/** Removes stored answers to components on this page that are now hidden or no longer exist. */
export function pageAnswerKeys(page: SurveyPage): string[] {
  const keys: string[] = [];
  for (const c of page.components) {
    if (c.type === 'matrix') for (const r of c.rows) keys.push(`${c.id}.${r.id}`);
    else keys.push(c.id);
  }
  return keys;
}

/** Phone, tablet or desktop, from the browser's user agent, so analysis can control for it. */
export function deviceTypeFrom(userAgent: string | undefined): 'phone' | 'tablet' | 'desktop' | 'unknown' {
  if (!userAgent) return 'unknown';
  if (/iPad|Tablet|Android(?!.*Mobile)/i.test(userAgent)) return 'tablet';
  if (/Mobi|iPhone|Android/i.test(userAgent)) return 'phone';
  return 'desktop';
}

// ─── Journey, ending and outcome (#1186) ──────────────────────────────────

/** Why the server ended a session (Session.endReason), or agent_error. */
export type ServerEnding = 'completed' | 'time_limit' | 'agent_error' | 'closed_by_researcher' | 'everyone_left';

/**
 * How a session ended, from both sources. The server is certain about the
 * plan reaching its end, the time limit and a failed agent, so those win.
 * Otherwise the participant's report stands (they left, or their connection
 * dropped); with no report, the participant simply never came back, which
 * counts as connection_lost.
 */
export function resolveEnding(reported: SessionEnding | null, server: ServerEnding | null): SessionEnding {
  if (server === 'completed' || server === 'time_limit' || server === 'agent_error') return server;
  return reported ?? 'connection_lost';
}

/** What the server knows about a session's end, from its end reason and its agents. */
export function serverEndingOf(endReason: string | null, agentFailed: boolean): ServerEnding | null {
  if (endReason === 'completed' || endReason === 'time_limit') return endReason;
  if (agentFailed) return 'agent_error';
  if (endReason === 'closed_by_researcher' || endReason === 'everyone_left') return endReason;
  return null;
}

export type RunOutcome = 'completed' | 'screened_out' | 'failed' | 'dropped_out' | 'declined_consent';

/**
 * A finished run's outcome, as the results view and the per-outcome redirects
 * (#1187) use it. A survey that has a conversation but finished before it was
 * screened out by a condition; after it, the ending decides.
 */
export function outcomeOf(content: SurveyContent, sessionEnding: SessionEnding | null): RunOutcome {
  if (!content.pages.some((p) => p.kind === 'session')) return 'completed';
  switch (sessionEnding) {
    case null:
      return 'screened_out';
    case 'completed':
    case 'time_limit':
      return 'completed';
    case 'left':
      return 'dropped_out';
    default:
      return 'failed';
  }
}

/**
 * The pages this participant's final answers lead through, in order: page
 * conditions, and the session ending's route. Answers on any other page were
 * given on a path they later left with Back, and are not part of the record.
 */
export function pathPageIds(content: SurveyContent, answers: Answers): string[] {
  const path: string[] = [];
  let id = firstPageId(content, answers);
  const ending = answers[SESSION_ENDING_KEY] as SessionEnding | undefined;
  while (id && !path.includes(id)) {
    path.push(id);
    const page = content.pages[pageIndex(content, id)];
    if (page.kind === 'session') {
      if (!ending) break;
      id = pageAfterSession(content, ending, answers);
    } else if (screensOut(page, answers)) {
      break;
    } else {
      id = nextPageId(content, id, answers);
    }
  }
  return path;
}

/** Only the answers on the path taken, from components shown on it. */
export function answersOnPath(content: SurveyContent, answers: Answers): Answers {
  const keep: Answers = {};
  if (SESSION_ENDING_KEY in answers) keep[SESSION_ENDING_KEY] = answers[SESSION_ENDING_KEY];
  for (const id of pathPageIds(content, answers)) {
    const page = content.pages[pageIndex(content, id)];
    for (const c of page.components) {
      if (!evaluateCondition(c.condition, answers)) continue;
      const keys = c.type === 'matrix' ? c.rows.map((r) => `${c.id}.${r.id}`) : [c.id];
      for (const k of keys) if (k in answers) keep[k] = answers[k];
    }
  }
  return keep;
}

/**
 * The participant's reason for stopping, as text: the answer to the question
 * marked as the reason, with choice ids turned into their labels. Null when
 * there is no such question, or it wasn't answered.
 */
export function stopReasonOf(content: SurveyContent, answers: Answers): string | null {
  for (const page of content.pages) {
    for (const c of page.components) {
      if (!('stopReason' in c) || !c.stopReason) continue;
      const a = answers[c.id];
      if (a === undefined || a === NO_ANSWER || a === '') return null;
      if (c.type === 'free_text') return String(a);
      if (c.type === 'single_choice' || c.type === 'multiple_choice') {
        const label = (v: string) => c.options.find((o) => o.id === v)?.label ?? v;
        return Array.isArray(a) ? a.map(label).join('; ') : label(String(a));
      }
      return String(a);
    }
  }
  return null;
}
