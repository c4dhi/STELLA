/**
 * Pure survey rules (#1184): conditions, which pages a participant sees, the
 * order they see options in, and where Back may go. No I/O here; the
 * participant flow (#1185) and the builder's preview both call these.
 */
import type {
  Condition,
  ConditionRule,
  ItemOrder,
  SurveyContent,
  SurveyPage,
} from './survey-content.js';

/**
 * A participant's answer to one question. Skipped questions have no entry.
 * - single choice: option id; multiple choice: option ids
 * - matrix: stored per row under `questionId.rowId`, as the point index (0-based)
 * - free text: string; number: number; consent: true/false
 * - slider: a number once moved, or SLIDER_NOT_MOVED, never a made-up number
 * - NO_ANSWER when the participant chose "No answer"
 */
export type AnswerValue = string | number | boolean | string[];
export type Answers = Record<string, AnswerValue>;

export const SLIDER_NOT_MOVED = '__not_moved__';
export const NO_ANSWER = '__no_answer__';

function isAnswered(v: AnswerValue | undefined): boolean {
  if (v === undefined || v === NO_ANSWER || v === SLIDER_NOT_MOVED) return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'string') return v.trim() !== '';
  return true;
}

export function evaluateRule(rule: ConditionRule, answers: Answers): boolean {
  const v = answers[rule.questionId];
  switch (rule.op) {
    case 'answered':
      return isAnswered(v);
    case 'not_answered':
      return !isAnswered(v);
    case 'equals':
      return isAnswered(v) && !Array.isArray(v) && String(v) === String(rule.value);
    case 'not_equals':
      return !(isAnswered(v) && !Array.isArray(v) && String(v) === String(rule.value));
    case 'includes':
      return Array.isArray(v) && v.includes(String(rule.value));
    case 'not_includes':
      return !(Array.isArray(v) && v.includes(String(rule.value)));
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (typeof v !== 'number' || typeof rule.value !== 'number') return false;
      const r = rule.value;
      return rule.op === 'gt' ? v > r : rule.op === 'gte' ? v >= r : rule.op === 'lt' ? v < r : v <= r;
    }
  }
}

export function evaluateCondition(cond: Condition | undefined, answers: Answers): boolean {
  if (!cond || cond.rules.length === 0) return true;
  return cond.match === 'all'
    ? cond.rules.every((r) => evaluateRule(r, answers))
    : cond.rules.some((r) => evaluateRule(r, answers));
}

/** The pages this participant sees, in order, given their answers so far. */
export function visiblePages(content: SurveyContent, answers: Answers): SurveyPage[] {
  return content.pages.filter((p) => evaluateCondition(p.condition, answers));
}

/** True when a condition can hide a page, so a page count would be wrong. */
export function hasConditionalPages(content: SurveyContent): boolean {
  return content.pages.some((p) => !!p.condition);
}

/**
 * Where a page sits relative to the session: 'before', 'session' or 'after'.
 * A survey without a session page is all 'before'.
 */
export function pagePart(content: SurveyContent, pageId: string): 'before' | 'session' | 'after' {
  const s = content.pages.findIndex((p) => p.kind === 'session');
  const i = content.pages.findIndex((p) => p.id === pageId);
  if (s < 0 || i < s) return 'before';
  return i === s ? 'session' : 'after';
}

/**
 * Whether Back may go from one page to another. Only within the part before
 * the session or the part after it, never across or into the session, so the
 * conversation can't change earlier answers.
 */
export function canGoBack(content: SurveyContent, fromPageId: string, toPageId: string): boolean {
  if (content.settings.backNavigation === 'never') return false;
  const from = content.pages.findIndex((p) => p.id === fromPageId);
  const to = content.pages.findIndex((p) => p.id === toPageId);
  if (from < 0 || to < 0 || to >= from) return false;
  const a = pagePart(content, fromPageId);
  const b = pagePart(content, toPageId);
  return a === b && a !== 'session';
}

/** A small seeded PRNG (mulberry32), so a participant's shuffle is stable on reload. */
function rng(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The order a participant sees items in. 'as_entered' keeps the researcher's
 * order; 'shuffle' is a Fisher–Yates shuffle seeded by participant and
 * question, so the same participant sees the same order after a reload. The
 * returned id list is what gets stored with the answers for the export.
 */
export function shownOrder<T extends { id: string }>(
  items: T[],
  order: ItemOrder,
  seed: string,
): T[] {
  if (order !== 'shuffle' || items.length < 2) return [...items];
  const out = [...items];
  const rand = rng(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Shuffle a list the tool itself supplies (such as "why did you stop?" reasons). Always random. */
export function shuffleToolList<T extends { id: string }>(items: T[], seed: string): T[] {
  return shownOrder(items, 'shuffle', seed);
}
