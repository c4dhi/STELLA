/**
 * Frontend mirror of src/surveys/survey-content.ts (#1184): the survey JSON
 * document, the neutral defaults for new components and the validator, so the
 * builder can check a survey before saving it.
 *
 * KEEP THE TWO IN STEP. The backend validates every write, so a drift shows up
 * as a save refused by the server; fix it here when the backend file changes.
 *
 * Neutral by default: a new question is optional, nothing is pre-selected, a
 * slider has no value until touched, options keep the order the researcher
 * entered, the progress bar is off and the agent sees no answers.
 */

export const SURVEY_SCHEMA_VERSION = 1;

/** Longest retention a survey can set (#1191): ten years. */
export const MAX_RETENTION_DAYS = 3650;

/** Optional: no prompt. Reminder: asks once, then lets them go on. Required: must answer. */
export type AnswerRule = 'optional' | 'reminder' | 'required';

/** As entered keeps validated scales intact; shuffle is a per-question choice. */
export type ItemOrder = 'as_entered' | 'shuffle';

export interface ChoiceOption {
  id: string;
  label: string;
}

export type ConditionOp =
  | 'equals'
  | 'not_equals'
  | 'includes'
  | 'not_includes'
  | 'answered'
  | 'not_answered'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte';

/**
 * A condition on how the session ended, for pages after the session page:
 * `{ questionId: SESSION_ENDING_KEY, op: 'equals' | 'not_equals', value: <ending> }`.
 */
export const SESSION_ENDING_KEY = 'session.ending';

export interface ConditionRule {
  /** Component id of an earlier question; `questionId.rowId` for a matrix row; or SESSION_ENDING_KEY. */
  questionId: string;
  op: ConditionOp;
  value?: string | number;
}

export interface Condition {
  match: 'all' | 'any';
  rules: ConditionRule[];
}

interface ComponentBase {
  id: string;
  condition?: Condition;
}

interface QuestionBase extends ComponentBase {
  question: string;
  help?: string;
  answer: AnswerRule;
  /**
   * This question asks why the participant stopped (#1186). Its answer is kept
   * on the participant's record as their reason. At most one per survey, on a
   * page after the session; single choice, multiple choice or free text.
   */
  stopReason?: boolean;
}

/** Question types that can be marked as the reason for stopping. */
export const STOP_REASON_TYPES = ['single_choice', 'multiple_choice', 'free_text'] as const;

export interface TextComponent extends ComponentBase {
  type: 'text';
  /** Markdown. */
  body: string;
}

export interface ImageComponent extends ComponentBase {
  type: 'image';
  /** A SurveyImage id. */
  imageId: string | null;
  alt: string;
  caption?: string;
}

export interface ConsentComponent extends ComponentBase {
  type: 'consent';
  /** Markdown. */
  text: string;
  checkboxLabel: string;
  offerPdf: boolean;
  /** Bumped by the builder whenever the text changes; stored with each consent. */
  consentVersion: number;
}

export interface SingleChoiceComponent extends QuestionBase {
  type: 'single_choice';
  options: ChoiceOption[];
  order: ItemOrder;
}

export interface MultipleChoiceComponent extends QuestionBase {
  type: 'multiple_choice';
  options: ChoiceOption[];
  order: ItemOrder;
  minSelected?: number;
  maxSelected?: number;
}

export interface MatrixComponent extends QuestionBase {
  type: 'matrix';
  rows: ChoiceOption[];
  /** Number of scale points, 2 to 11. */
  points: number;
  /** One label per point; only the two ends are required, the rest may be "". */
  pointLabels: string[];
  rowOrder: ItemOrder;
}

export interface FreeTextComponent extends QuestionBase {
  type: 'free_text';
  multiline: boolean;
  maxLength?: number;
}

export interface NumberComponent extends QuestionBase {
  type: 'number';
  min?: number;
  max?: number;
  integer: boolean;
  unit?: string;
}

export interface SliderComponent extends QuestionBase {
  type: 'slider';
  min: number;
  max: number;
  step: number;
  minLabel: string;
  maxLabel: string;
}

export type SurveyComponent =
  | TextComponent
  | ImageComponent
  | ConsentComponent
  | SingleChoiceComponent
  | MultipleChoiceComponent
  | MatrixComponent
  | FreeTextComponent
  | NumberComponent
  | SliderComponent;

export type ComponentType = SurveyComponent['type'];

export const COMPONENT_TYPES: ComponentType[] = [
  'text',
  'image',
  'consent',
  'single_choice',
  'multiple_choice',
  'matrix',
  'free_text',
  'number',
  'slider',
];

/** Components that collect an answer. Consent is answered too, but has its own rule. */
export const QUESTION_TYPES: ComponentType[] = [
  'single_choice',
  'multiple_choice',
  'matrix',
  'free_text',
  'number',
  'slider',
];

/** How a STELLA session ended (#1185, #1186). */
export const SESSION_ENDINGS = [
  'completed',
  'time_limit',
  'connection_lost',
  'agent_error',
  'left',
] as const;
export type SessionEnding = (typeof SESSION_ENDINGS)[number];

/** A page id, 'next' for the page after the session, or 'end' to finish. */
export type PageTarget = string;

export interface SessionPageConfig {
  /** Markdown shown before the participant starts the conversation. */
  intro: string;
  /** Where each ending sends the participant. Missing endings go to 'next'. */
  routes: Partial<Record<SessionEnding, PageTarget>>;
  /** The same link resumes an unfinished session. */
  allowResume: boolean;
}

export type PageKind = 'questions' | 'fulltext' | 'session';

export interface SurveyPage {
  id: string;
  title: string;
  kind: PageKind;
  /** For 'questions' pages. */
  components: SurveyComponent[];
  /** Markdown, for 'fulltext' pages. */
  body?: string;
  /** For the single 'session' page. */
  session?: SessionPageConfig;
  condition?: Condition;
  /** Screening (#1187): on a questions page before the session, the survey ends here when this holds. */
  endSurveyIf?: Condition;
}

export interface SurveySettings {
  /** Optional questions show a "No answer" choice, on every matrix row too. */
  showNoAnswer: boolean;
  /** Off by default, and never shown as a page count when conditions can hide pages. */
  progressBar: boolean;
  /** Within the part before the session and the part after it; never across it. */
  backNavigation: 'within_part' | 'never';
  /** The agent never sees survey answers unless this is turned on. */
  agentSeesAnswers: boolean;
  /** Short, neutral, editable texts the tool shows by itself. */
  texts: {
    reminder: string;
    required: string;
    noAnswer: string;
    continue: string;
    back: string;
  };
  /** Panels such as Prolific (#1187): parameters kept, redirects, codes. Absent means none. */
  panel?: PanelSettings;
  /** Days a participant's record is kept after they finish or stop (#1191); absent or null keeps it. */
  retentionDays?: number | null
}

// ─── Panels (#1187), mirrors src/surveys/survey-panel.ts ─────────────────
export type PanelOutcome = 'completed' | 'screened_out' | 'failed';
export const PANEL_OUTCOMES: readonly PanelOutcome[] = ['completed', 'screened_out', 'failed'];
export interface PanelSettings {
  keepParams: string[];
  redirects: Partial<Record<PanelOutcome, string>>;
  showCode: boolean;
}
export const DEFAULT_PANEL: PanelSettings = { keepParams: [], redirects: {}, showCode: false };
export const PROLIFIC_PARAMS = ['PROLIFIC_PID', 'STUDY_ID', 'SESSION_ID'] as const;
export const PARAM_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
export const MAX_PARAMS = 10;
export function isRedirectUrl(v: string): boolean {
  if (v.length > 2000) return false;
  try {
    const u = new URL(v.replace(/\{[A-Za-z0-9_.-]{1,64}\}/g, 'x'));
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export interface SurveyContent {
  schemaVersion: number;
  settings: SurveySettings;
  pages: SurveyPage[];
}

export const DEFAULT_SETTINGS: SurveySettings = {
  showNoAnswer: true,
  progressBar: false,
  backNavigation: 'within_part',
  agentSeesAnswers: false,
  texts: {
    reminder: 'Some questions on this page have no answer. You can answer them or continue.',
    required: 'Please answer this question to continue.',
    noAnswer: 'No answer',
    continue: 'Continue',
    back: 'Back',
  },
};

export function emptySurveyContent(): SurveyContent {
  return {
    schemaVersion: SURVEY_SCHEMA_VERSION,
    settings: structuredClone(DEFAULT_SETTINGS),
    pages: [],
  };
}

/**
 * A new component of the given type, with neutral defaults: optional, nothing
 * pre-selected, entered order, a slider with no initial value.
 */
export function newComponent(type: ComponentType, id: string): SurveyComponent {
  const q = { id, question: '', answer: 'optional' as AnswerRule };
  switch (type) {
    case 'text':
      return { id, type, body: '' };
    case 'image':
      return { id, type, imageId: null, alt: '' };
    case 'consent':
      return {
        id,
        type,
        text: '',
        checkboxLabel: 'I have read the information above and agree to take part.',
        offerPdf: false,
        consentVersion: 1,
      };
    case 'single_choice':
      return { ...q, type, options: [], order: 'as_entered' };
    case 'multiple_choice':
      return { ...q, type, options: [], order: 'as_entered' };
    case 'matrix':
      return { ...q, type, rows: [], points: 5, pointLabels: ['', '', '', '', ''], rowOrder: 'as_entered' };
    case 'free_text':
      return { ...q, type, multiline: true };
    case 'number':
      return { ...q, type, integer: true };
    case 'slider':
      return { ...q, type, min: 0, max: 100, step: 1, minLabel: '', maxLabel: '' };
  }
}

// ─── Validation ────────────────────────────────────────────────────────────

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ANSWER_RULES: AnswerRule[] = ['optional', 'reminder', 'required'];
const ORDERS: ItemOrder[] = ['as_entered', 'shuffle'];
const OPS: ConditionOp[] = [
  'equals',
  'not_equals',
  'includes',
  'not_includes',
  'answered',
  'not_answered',
  'gt',
  'gte',
  'lt',
  'lte',
];
const MAX_PAGES = 100;
const MAX_COMPONENTS_PER_PAGE = 100;
const MAX_TEXT = 50_000;

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
const isStr = (v: unknown): v is string => typeof v === 'string';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';

/**
 * Checks a survey document and returns every problem found, each with the path
 * it is at. An empty list means the content is valid.
 *
 * Conditions may only refer to questions on earlier pages (or earlier on the
 * same page), so a participant's path never depends on something they have
 * not seen yet.
 */
export function validateSurveyContent(content: unknown): string[] {
  const errors: string[] = [];
  const err = (path: string, msg: string) => errors.push(`${path}: ${msg}`);

  if (!isObj(content)) return ['content: must be an object'];
  if (content.schemaVersion !== SURVEY_SCHEMA_VERSION) {
    err('schemaVersion', `must be ${SURVEY_SCHEMA_VERSION}`);
  }

  validateSettings(content.settings, err);

  if (!Array.isArray(content.pages)) {
    err('pages', 'must be a list');
    return errors;
  }
  if (content.pages.length > MAX_PAGES) err('pages', `at most ${MAX_PAGES} pages`);

  const ids = new Set<string>();
  const pageIds = new Set<string>();
  /** Answerable ids seen so far, in participant order, with their component. */
  const seen = new Map<string, SurveyComponent | 'row'>();
  let sessionPages = 0;
  let stopReasons = 0;

  const claimId = (path: string, id: unknown): id is string => {
    if (!isStr(id) || !ID_RE.test(id)) {
      err(path, 'id must be 1–64 letters, digits, _ or -');
      return false;
    }
    if (ids.has(id)) {
      err(path, `duplicate id "${id}"`);
      return false;
    }
    ids.add(id);
    return true;
  };

  content.pages.forEach((page: unknown, pi: number) => {
    const pp = `pages[${pi}]`;
    if (!isObj(page)) return err(pp, 'must be an object');
    if (claimId(`${pp}.id`, page.id)) pageIds.add(page.id as string);
    if (!isStr(page.title)) err(`${pp}.title`, 'must be text');
    if (page.condition !== undefined) validateCondition(page.condition, `${pp}.condition`, seen, err);

    const kind = page.kind;
    if (kind !== 'questions' && kind !== 'fulltext' && kind !== 'session') {
      return err(`${pp}.kind`, 'must be questions, fulltext or session');
    }
    if (!Array.isArray(page.components)) return err(`${pp}.components`, 'must be a list');

    if (kind === 'fulltext') {
      if (!isStr(page.body) || page.body.length > MAX_TEXT) err(`${pp}.body`, 'must be text');
      if (page.components.length) err(`${pp}.components`, 'a full-text page has no components');
    }
    if (kind === 'session') {
      sessionPages++;
      // Pages after this one may depend on how the session ended.
      seen.set(SESSION_ENDING_KEY, 'row');
      if (page.condition !== undefined) err(`${pp}.condition`, 'the session page is always shown');
      if (page.components.length) err(`${pp}.components`, 'the session page has no components');
      validateSessionConfig(page.session, `${pp}.session`, err);
    }
    if (kind === 'questions') {
      if (page.components.length > MAX_COMPONENTS_PER_PAGE) {
        err(`${pp}.components`, `at most ${MAX_COMPONENTS_PER_PAGE} components`);
      }
      page.components.forEach((c: unknown, ci: number) => {
        const cp = `${pp}.components[${ci}]`;
        if (!isObj(c)) return err(cp, 'must be an object');
        if (!claimId(`${cp}.id`, c.id)) return;
        if (c.condition !== undefined) validateCondition(c.condition, `${cp}.condition`, seen, err);
        validateComponent(c, cp, err);
        if (c.stopReason !== undefined) {
          if (!isBool(c.stopReason)) err(`${cp}.stopReason`, 'must be true or false');
          else if (c.stopReason) {
            stopReasons++;
            if (!(STOP_REASON_TYPES as readonly string[]).includes(c.type as string)) {
              err(`${cp}.stopReason`, 'only a single choice, multiple choice or free text question can be the reason for stopping');
            } else if (sessionPages === 0) {
              err(`${cp}.stopReason`, 'the reason for stopping is asked on a page after the session');
            }
          }
        }
        if (QUESTION_TYPES.includes(c.type as ComponentType) || c.type === 'consent') {
          seen.set(c.id as string, c as unknown as SurveyComponent);
          if (c.type === 'matrix' && Array.isArray(c.rows)) {
            for (const r of c.rows) if (isObj(r) && isStr(r.id)) seen.set(`${c.id}.${r.id}`, 'row');
          }
        }
      });
    }
    // After this page's questions are known: it may screen on them.
    if (page.endSurveyIf !== undefined) {
      if (kind !== 'questions' || sessionPages > 0) {
        err(`${pp}.endSurveyIf`, 'only a questions page before the session can end the survey');
      } else {
        validateCondition(page.endSurveyIf, `${pp}.endSurveyIf`, seen, err);
        if (isObj(page.endSurveyIf) && Array.isArray(page.endSurveyIf.rules) && page.endSurveyIf.rules.length === 0) {
          err(`${pp}.endSurveyIf`, 'needs at least one rule');
        }
      }
    }
  });
  if (sessionPages === 0) {
    content.pages.forEach((page: unknown, pi: number) => {
      if (isObj(page) && page.endSurveyIf !== undefined) err(`pages[${pi}].endSurveyIf`, 'only a survey with a session page can screen participants out');
    });
  }

  if (sessionPages > 1) err('pages', 'a survey has at most one session page');
  if (stopReasons > 1) err('pages', 'only one question can be the reason for stopping');

  // Session routes may only point at pages after the session page, or 'next'/'end'.
  const pages = content.pages as unknown[];
  const sessionIndex = pages.findIndex((p) => isObj(p) && p.kind === 'session');
  if (sessionIndex >= 0) {
    const after = new Set(
      pages.slice(sessionIndex + 1).filter(isObj).map((p) => p.id as string),
    );
    const routes = (pages[sessionIndex] as { session?: { routes?: unknown } }).session?.routes;
    if (isObj(routes)) {
      for (const [ending, target] of Object.entries(routes)) {
        if (target === 'next' || target === 'end') continue;
        if (!isStr(target) || !after.has(target)) {
          err(`pages[${sessionIndex}].session.routes.${ending}`, 'must be a page after the session, "next" or "end"');
        }
      }
    }
  }

  return errors;
}

function validateSettings(s: unknown, err: (p: string, m: string) => void) {
  if (!isObj(s)) return err('settings', 'must be an object');
  if (!isBool(s.showNoAnswer)) err('settings.showNoAnswer', 'must be true or false');
  if (!isBool(s.progressBar)) err('settings.progressBar', 'must be true or false');
  if (s.backNavigation !== 'within_part' && s.backNavigation !== 'never') {
    err('settings.backNavigation', 'must be within_part or never');
  }
  if (!isBool(s.agentSeesAnswers)) err('settings.agentSeesAnswers', 'must be true or false');
  if (!isObj(s.texts)) return err('settings.texts', 'must be an object');
  for (const k of Object.keys(DEFAULT_SETTINGS.texts)) {
    const v = s.texts[k];
    if (!isStr(v) || v.trim() === '' || v.length > 500) err(`settings.texts.${k}`, 'must be short, non-empty text');
  }
  if (s.panel !== undefined) validatePanel(s.panel, err);
  if (s.retentionDays !== undefined && s.retentionDays !== null) {
    const d = s.retentionDays;
    if (typeof d !== 'number' || !Number.isInteger(d) || d < 1 || d > MAX_RETENTION_DAYS) {
      err('settings.retentionDays', `must be a whole number of days from 1 to ${MAX_RETENTION_DAYS}, or null to keep records`);
    }
  }
}

function validatePanel(p: unknown, err: (p: string, m: string) => void) {
  if (!isObj(p)) return err('settings.panel', 'must be an object');
  if (!Array.isArray(p.keepParams)) {
    err('settings.panel.keepParams', 'must be a list of parameter names');
  } else {
    if (p.keepParams.length > MAX_PARAMS) err('settings.panel.keepParams', `at most ${MAX_PARAMS} parameters`);
    p.keepParams.forEach((n, i) => {
      if (!isStr(n) || !PARAM_NAME.test(n)) err(`settings.panel.keepParams[${i}]`, 'letters, digits, _ . - only, up to 64');
    });
    if (new Set(p.keepParams).size !== p.keepParams.length) err('settings.panel.keepParams', 'each parameter only once');
  }
  if (!isObj(p.redirects)) {
    err('settings.panel.redirects', 'must be an object');
  } else {
    for (const [k, v] of Object.entries(p.redirects)) {
      if (!(PANEL_OUTCOMES as readonly string[]).includes(k)) err(`settings.panel.redirects.${k}`, 'must be completed, screened_out or failed');
      else if (!isStr(v) || !isRedirectUrl(v)) err(`settings.panel.redirects.${k}`, 'must be an http(s) web address');
    }
  }
  if (!isBool(p.showCode)) err('settings.panel.showCode', 'must be true or false');
}

function validateSessionConfig(s: unknown, path: string, err: (p: string, m: string) => void) {
  if (!isObj(s)) return err(path, 'must be an object');
  if (!isStr(s.intro)) err(`${path}.intro`, 'must be text');
  if (!isBool(s.allowResume)) err(`${path}.allowResume`, 'must be true or false');
  if (!isObj(s.routes)) return err(`${path}.routes`, 'must be an object');
  for (const k of Object.keys(s.routes)) {
    if (!(SESSION_ENDINGS as readonly string[]).includes(k)) err(`${path}.routes.${k}`, 'unknown ending');
  }
}

function validateOptions(list: unknown, path: string, err: (p: string, m: string) => void) {
  if (!Array.isArray(list)) return err(path, 'must be a list');
  if (list.length > 200) err(path, 'at most 200 items');
  const ids = new Set<string>();
  list.forEach((o, i) => {
    if (!isObj(o) || !isStr(o.id) || !ID_RE.test(o.id) || !isStr(o.label)) {
      return err(`${path}[${i}]`, 'needs an id and a label');
    }
    if (ids.has(o.id)) err(`${path}[${i}].id`, `duplicate id "${o.id}"`);
    ids.add(o.id);
  });
}

function validateQuestionBase(c: Record<string, unknown>, path: string, err: (p: string, m: string) => void) {
  if (!isStr(c.question) || c.question.length > MAX_TEXT) err(`${path}.question`, 'must be text');
  if (c.help !== undefined && !isStr(c.help)) err(`${path}.help`, 'must be text');
  if (!ANSWER_RULES.includes(c.answer as AnswerRule)) err(`${path}.answer`, 'must be optional, reminder or required');
}

function validateComponent(c: Record<string, unknown>, path: string, err: (p: string, m: string) => void) {
  switch (c.type) {
    case 'text':
      if (!isStr(c.body) || c.body.length > MAX_TEXT) err(`${path}.body`, 'must be text');
      return;
    case 'image':
      if (c.imageId !== null && !isStr(c.imageId)) err(`${path}.imageId`, 'must be an image id or null');
      if (!isStr(c.alt)) err(`${path}.alt`, 'must be text');
      if (c.caption !== undefined && !isStr(c.caption)) err(`${path}.caption`, 'must be text');
      return;
    case 'consent':
      if (!isStr(c.text) || c.text.length > MAX_TEXT) err(`${path}.text`, 'must be text');
      if (!isStr(c.checkboxLabel) || !c.checkboxLabel.trim()) err(`${path}.checkboxLabel`, 'must be text');
      if (!isBool(c.offerPdf)) err(`${path}.offerPdf`, 'must be true or false');
      if (!isNum(c.consentVersion) || c.consentVersion < 1) err(`${path}.consentVersion`, 'must be 1 or more');
      return;
    case 'single_choice':
    case 'multiple_choice':
      validateQuestionBase(c, path, err);
      validateOptions(c.options, `${path}.options`, err);
      if (!ORDERS.includes(c.order as ItemOrder)) err(`${path}.order`, 'must be as_entered or shuffle');
      if (c.type === 'multiple_choice') {
        for (const k of ['minSelected', 'maxSelected'] as const) {
          if (c[k] !== undefined && (!Number.isInteger(c[k]) || (c[k] as number) < 0)) err(`${path}.${k}`, 'must be a whole number');
        }
        if (isNum(c.minSelected) && isNum(c.maxSelected) && c.minSelected > c.maxSelected) {
          err(`${path}.minSelected`, 'must not be more than maxSelected');
        }
      }
      return;
    case 'matrix':
      validateQuestionBase(c, path, err);
      validateOptions(c.rows, `${path}.rows`, err);
      if (!Number.isInteger(c.points) || (c.points as number) < 2 || (c.points as number) > 11) {
        err(`${path}.points`, 'must be 2 to 11');
      } else if (!Array.isArray(c.pointLabels) || c.pointLabels.length !== c.points || !c.pointLabels.every(isStr)) {
        err(`${path}.pointLabels`, 'needs one label per point');
      }
      if (!ORDERS.includes(c.rowOrder as ItemOrder)) err(`${path}.rowOrder`, 'must be as_entered or shuffle');
      return;
    case 'free_text':
      validateQuestionBase(c, path, err);
      if (!isBool(c.multiline)) err(`${path}.multiline`, 'must be true or false');
      if (c.maxLength !== undefined && (!Number.isInteger(c.maxLength) || (c.maxLength as number) < 1)) {
        err(`${path}.maxLength`, 'must be a positive whole number');
      }
      return;
    case 'number':
      validateQuestionBase(c, path, err);
      if (!isBool(c.integer)) err(`${path}.integer`, 'must be true or false');
      for (const k of ['min', 'max'] as const) if (c[k] !== undefined && !isNum(c[k])) err(`${path}.${k}`, 'must be a number');
      if (isNum(c.min) && isNum(c.max) && c.min > c.max) err(`${path}.min`, 'must not be more than max');
      if (c.unit !== undefined && !isStr(c.unit)) err(`${path}.unit`, 'must be text');
      return;
    case 'slider':
      validateQuestionBase(c, path, err);
      if (!isNum(c.min) || !isNum(c.max) || c.min >= c.max) err(`${path}.min`, 'min must be below max');
      if (!isNum(c.step) || c.step <= 0) err(`${path}.step`, 'must be above 0');
      if (!isStr(c.minLabel) || !isStr(c.maxLabel)) err(`${path}.minLabel`, 'end labels must be text');
      // A slider never carries a start value: that would anchor the answer.
      for (const k of ['initial', 'initialValue', 'default', 'defaultValue', 'value']) {
        if (k in c) err(`${path}.${k}`, 'a slider has no start value; it stays untouched until the participant moves it');
      }
      return;
    default:
      err(`${path}.type`, `unknown component type "${String(c.type)}"`);
  }
}

function validateCondition(
  cond: unknown,
  path: string,
  seen: Map<string, SurveyComponent | 'row'>,
  err: (p: string, m: string) => void,
) {
  if (!isObj(cond)) return err(path, 'must be an object');
  if (cond.match !== 'all' && cond.match !== 'any') err(`${path}.match`, 'must be all or any');
  if (!Array.isArray(cond.rules) || cond.rules.length === 0) return err(`${path}.rules`, 'needs at least one rule');
  cond.rules.forEach((r: unknown, i: number) => {
    const rp = `${path}.rules[${i}]`;
    if (!isObj(r)) return err(rp, 'must be an object');
    if (!isStr(r.questionId) || !seen.has(r.questionId)) {
      return err(`${rp}.questionId`, 'must be a question shown before this one');
    }
    if (!OPS.includes(r.op as ConditionOp)) return err(`${rp}.op`, 'unknown operator');
    const needsValue = r.op !== 'answered' && r.op !== 'not_answered';
    if (needsValue && !isStr(r.value) && !isNum(r.value)) err(`${rp}.value`, 'needs a value');
    if (['gt', 'gte', 'lt', 'lte'].includes(r.op as string) && !isNum(r.value)) err(`${rp}.value`, 'must be a number');
    if (r.questionId === SESSION_ENDING_KEY) {
      if (r.op !== 'equals' && r.op !== 'not_equals') err(`${rp}.op`, 'how the session ended takes equals or not_equals');
      else if (!(SESSION_ENDINGS as readonly string[]).includes(r.value as string)) err(`${rp}.value`, 'must be a session ending');
    }
  });
}

/**
 * Why this survey would store something before consent, or null (#1191).
 * Mirrors consentProblem in src/surveys/survey-privacy.ts: participants can't
 * start a survey with a problem here.
 */
export function consentProblem(content: SurveyContent): string | null {
  for (const page of content.pages) {
    const consent =
      page.kind === 'questions' &&
      page.condition === undefined &&
      page.components.some((c) => c.type === 'consent' && c.condition === undefined)
    if (consent) return null
    const stores =
      page.kind === 'session' || (page.kind === 'questions' && page.components.some((c) => QUESTION_TYPES.includes(c.type)))
    if (stores) {
      return page.kind === 'session'
        ? 'The conversation starts before the participant has given consent. Put a consent component on a page before it.'
        : `Page "${page.title || page.id}" asks questions before the participant has given consent. Put a consent component on this page or one before it, shown to everyone.`
    }
  }
  return null
}
