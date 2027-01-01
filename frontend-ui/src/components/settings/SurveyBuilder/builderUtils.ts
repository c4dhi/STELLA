/**
 * Builder helpers for survey templates (#1184): ids, new pages and components,
 * labels, counts and the list of questions a condition may refer to. Pure, so
 * the editor and its tests share them.
 */
import {
  newComponent,
  QUESTION_TYPES,
  SESSION_ENDING_KEY,
  SESSION_ENDINGS,
  type ComponentType,
  type ConditionOp,
  type ConsentComponent,
  type PageKind,
  type SessionEnding,
  type SurveyComponent,
  type SurveyContent,
  type SurveyPage,
} from './surveyContent'

/** A short random id that passes the validator's id rule. */
export function newId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8)
  return `${prefix}_${rand}${Date.now().toString(36).slice(-3)}`
}

/** A component from the palette: the neutral defaults with a fresh id. */
export function paletteComponent(type: ComponentType): SurveyComponent {
  return newComponent(type, newId(type === 'single_choice' || type === 'multiple_choice' ? 'q' : type))
}

export function newPage(kind: PageKind): SurveyPage {
  const id = newId('page')
  if (kind === 'fulltext') return { id, title: 'New page', kind, components: [], body: '' }
  if (kind === 'session') {
    return {
      id,
      title: 'Conversation',
      kind,
      components: [],
      session: { intro: '', routes: {}, allowResume: true },
    }
  }
  return { id, title: 'New page', kind, components: [] }
}

/**
 * A ready-made "Why did you stop?" page (#1186), shown when the conversation
 * didn't complete or hit its time limit. One optional question, marked as the
 * reason for stopping, with neutral reasons. They keep the order entered, so
 * "Something else" stays last (shuffling would move it); the researcher can
 * switch to shuffled, and edits the page like any other.
 */
export function stopReasonPage(): SurveyPage {
  return {
    id: newId('page'),
    title: 'Why did you stop?',
    kind: 'questions',
    condition: {
      match: 'all',
      rules: [
        { questionId: SESSION_ENDING_KEY, op: 'not_equals', value: 'completed' },
        { questionId: SESSION_ENDING_KEY, op: 'not_equals', value: 'time_limit' },
      ],
    },
    components: [
      {
        ...(newComponent('single_choice', newId('q')) as Extract<SurveyComponent, { type: 'single_choice' }>),
        question: 'The conversation ended early. Could you tell us why? This is optional.',
        options: [
          { id: 'uncomfortable', label: "I didn't feel comfortable" },
          { id: 'not_understood', label: "The assistant didn't understand me" },
          { id: 'connection', label: 'The connection dropped' },
          { id: 'other', label: 'Something else' },
        ],
        order: 'as_entered',
        stopReason: true,
      },
    ],
  }
}

export const COMPONENT_LABELS: Record<ComponentType, string> = {
  text: 'Text',
  image: 'Image',
  consent: 'Consent',
  single_choice: 'Single choice',
  multiple_choice: 'Multiple choice',
  matrix: 'Rating / matrix',
  free_text: 'Free text',
  number: 'Number',
  slider: 'Slider',
}

export const PAGE_KIND_LABELS: Record<PageKind, string> = {
  questions: 'Component page',
  fulltext: 'Full-text page',
  session: 'Session page',
}

export const ENDING_LABELS: Record<SessionEnding, string> = {
  completed: 'Completed',
  time_limit: 'Time limit reached',
  connection_lost: 'Connection lost',
  agent_error: 'Agent error',
  left: 'Participant left',
}

export const ENDINGS = SESSION_ENDINGS

/** Short labels for "How the session ended" in a condition (#1185). */
export const CONDITION_ENDING_LABELS: Record<SessionEnding, string> = {
  completed: 'Completed',
  time_limit: 'Time limit',
  connection_lost: 'Connection lost',
  agent_error: 'Agent error',
  left: 'Left',
}

/** The condition target for how the session ended; offered only after the session page. */
export const SESSION_ENDING_TARGET: ConditionTarget = {
  id: SESSION_ENDING_KEY,
  label: 'How the session ended',
  kind: 'session_ending',
  choices: SESSION_ENDINGS.map((e) => ({ value: e, label: CONDITION_ENDING_LABELS[e] })),
}

export function isQuestion(c: SurveyComponent): boolean {
  return QUESTION_TYPES.includes(c.type)
}

export function countQuestions(content: SurveyContent): number {
  return content.pages.reduce((n, p) => n + p.components.filter(isQuestion).length, 0)
}

export function hasSessionPage(content: SurveyContent): boolean {
  return content.pages.some((p) => p.kind === 'session')
}

/** Something a condition can refer to: a question, a consent, or one matrix row. */
export interface ConditionTarget {
  /** The id used in a rule: component id, or `questionId.rowId` for a matrix row. */
  id: string
  label: string
  kind: 'single_choice' | 'multiple_choice' | 'matrix_row' | 'free_text' | 'number' | 'slider' | 'consent' | 'session_ending'
  /** Choices for equals/includes; for a matrix row, the point index as value. */
  choices?: { value: string | number; label: string }[]
}

/** Question numbers in participant order (Q1, Q2 …), keyed by component id. */
export function questionNumbers(content: SurveyContent): Map<string, number> {
  const out = new Map<string, number>()
  let n = 0
  for (const p of content.pages) for (const c of p.components) if (isQuestion(c)) out.set(c.id, ++n)
  return out
}

function shortText(s: string, fallback: string): string {
  const t = s.trim()
  if (!t) return fallback
  return t.length > 48 ? `${t.slice(0, 47)}…` : t
}

function targetsOf(c: SurveyComponent, num: number | undefined): ConditionTarget[] {
  const prefix = num ? `Q${num}` : ''
  switch (c.type) {
    case 'single_choice':
    case 'multiple_choice':
      return [{
        id: c.id,
        label: `${prefix} · ${shortText(c.question, 'Untitled question')}`,
        kind: c.type,
        choices: c.options.map((o) => ({ value: o.id, label: o.label || o.id })),
      }]
    case 'matrix': {
      const points = c.pointLabels.map((l, i) => ({ value: i, label: l ? `${i + 1} · ${l}` : String(i + 1) }))
      return c.rows.map((r) => ({
        id: `${c.id}.${r.id}`,
        label: `${prefix} · ${shortText(r.label, r.id)}`,
        kind: 'matrix_row' as const,
        choices: points,
      }))
    }
    case 'free_text':
    case 'number':
    case 'slider':
      return [{ id: c.id, label: `${prefix} · ${shortText(c.question, 'Untitled question')}`, kind: c.type }]
    case 'consent':
      return [{
        id: c.id,
        label: 'Consent',
        kind: 'consent',
        choices: [{ value: 'true', label: 'Agreed' }, { value: 'false', label: 'Did not agree' }],
      }]
    default:
      return []
  }
}

/**
 * What a condition may refer to: questions on earlier pages and, for a
 * component, questions earlier on the same page. Mirrors the validator's rule
 * that a participant's path never depends on something they haven't seen.
 */
export function conditionTargets(
  content: SurveyContent,
  pageId: string,
  componentId?: string,
): ConditionTarget[] {
  const nums = questionNumbers(content)
  const out: ConditionTarget[] = []
  for (const p of content.pages) {
    if (p.kind !== 'questions') {
      if (p.id === pageId) break
      // Pages and components after the session page may depend on how it ended.
      if (p.kind === 'session') out.push(SESSION_ENDING_TARGET)
      continue
    }
    for (const c of p.components) {
      if (p.id === pageId && (!componentId || c.id === componentId)) return out
      out.push(...targetsOf(c, nums.get(c.id)))
    }
    if (p.id === pageId) break
  }
  return out
}

/** Screening (#1187): only a questions page before the session page can end the survey. */
export function canScreen(content: SurveyContent, pageId: string): boolean {
  const i = content.pages.findIndex((p) => p.id === pageId)
  const session = content.pages.findIndex((p) => p.kind === 'session')
  return i >= 0 && session > i && content.pages[i].kind === 'questions'
}

/** What a page can screen on: the questions before it and on it. */
export function screeningTargets(content: SurveyContent, pageId: string): ConditionTarget[] {
  const nums = questionNumbers(content)
  const page = content.pages.find((p) => p.id === pageId)
  return [...conditionTargets(content, pageId), ...(page?.components ?? []).flatMap((c) => targetsOf(c, nums.get(c.id)))]
}

export const OP_LABELS: Record<ConditionOp, string> = {
  equals: 'is',
  not_equals: 'is not',
  includes: 'includes',
  not_includes: 'does not include',
  answered: 'is answered',
  not_answered: 'is not answered',
  gt: 'is more than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
}

export function opsFor(kind: ConditionTarget['kind']): ConditionOp[] {
  switch (kind) {
    case 'single_choice':
    case 'free_text':
      return ['equals', 'not_equals', 'answered', 'not_answered']
    case 'multiple_choice':
      return ['includes', 'not_includes', 'answered', 'not_answered']
    case 'consent':
      return ['equals', 'answered', 'not_answered']
    case 'session_ending':
      return ['equals', 'not_equals']
    case 'matrix_row':
    case 'number':
    case 'slider':
      return ['equals', 'not_equals', 'gt', 'gte', 'lt', 'lte', 'answered', 'not_answered']
  }
}

/**
 * The consent version for an edited consent block: one more than the saved
 * version when its text differs from the saved text, else the saved version.
 * So typing bumps it once per save, not once per keystroke.
 */
export function withConsentVersion(
  edited: ConsentComponent,
  saved: SurveyComponent | undefined,
): ConsentComponent {
  if (!saved || saved.type !== 'consent') return edited
  const consentVersion = edited.text !== saved.text ? saved.consentVersion + 1 : saved.consentVersion
  return consentVersion === edited.consentVersion ? edited : { ...edited, consentVersion }
}

export function findComponent(content: SurveyContent, id: string): SurveyComponent | undefined {
  for (const p of content.pages) for (const c of p.components) if (c.id === id) return c
  return undefined
}

/** Resize a matrix scale, keeping the two end labels at the ends. */
export function resizePointLabels(labels: string[], points: number): string[] {
  if (points < 2) return labels
  const first = labels[0] ?? ''
  const last = labels[labels.length - 1] ?? ''
  const out = Array.from({ length: points }, (_, i) => (i > 0 && i < points - 1 ? labels[i] ?? '' : ''))
  out[0] = first
  out[points - 1] = last
  return out
}

/** "3 min ago", "2 h ago", "yesterday", or a date. */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return ''
  const mins = Math.round((now - t) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours} h ago`
  if (hours < 48) return 'yesterday'
  return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

export function initials(name: string | null | undefined, email: string): string {
  const src = (name || email).trim()
  const parts = src.split(/[\s.@_-]+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '?'
}
