import { describe, expect, it } from 'vitest'
import { consentProblem, emptySurveyContent, newComponent, validateSurveyContent, type SurveyContent } from './surveyContent'
import { COMPONENT_LABELS, conditionTargets, paletteComponent, withConsentVersion } from './builderUtils'
import { COMPONENT_TYPES, QUESTION_TYPES, type ConsentComponent } from './surveyContent'

/** Same shape as the backend's survey-fixture.ts: every component type and a session page. */
function fullSurvey(): SurveyContent {
  const c = emptySurveyContent()
  const consent = { ...newComponent('consent', 'consent'), text: 'Info' }
  const text = { ...newComponent('text', 'intro'), body: 'Hello' }
  const image = { ...newComponent('image', 'img'), imageId: 'img-1', alt: 'A sphere' }
  const used = {
    ...newComponent('single_choice', 'used'),
    question: 'Used a voice assistant?',
    options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }],
  }
  const which = {
    ...newComponent('multiple_choice', 'which'),
    question: 'Which ones?',
    options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
    condition: { match: 'all' as const, rules: [{ questionId: 'used', op: 'equals' as const, value: 'yes' }] },
  }
  const age = { ...newComponent('number', 'age'), question: 'Age', min: 18, max: 99 }
  const sus = {
    ...newComponent('matrix', 'sus'),
    question: 'How much do you agree?',
    rows: [{ id: 'r1', label: 'Easy' }, { id: 'r2', label: 'Fun' }],
    pointLabels: ['Strongly disagree', '', '', '', 'Strongly agree'],
  }
  const natural = { ...newComponent('slider', 'natural'), question: 'How natural?' }
  const why = { ...newComponent('free_text', 'why'), question: 'Why did you stop?' }
  c.pages = [
    { id: 'p1', title: 'Welcome', kind: 'questions', components: [text, consent] },
    { id: 'p2', title: 'About you', kind: 'questions', components: [image, used, which, age, sus] },
    { id: 'p3', title: 'How it works', kind: 'fulltext', components: [], body: '# Read this' },
    {
      id: 'p4', title: 'Conversation', kind: 'session', components: [],
      session: { intro: 'Start when ready', routes: { completed: 'p5', left: 'p6' }, allowResume: true },
    },
    { id: 'p5', title: 'After', kind: 'questions', components: [natural] },
    { id: 'p6', title: 'Why did you stop?', kind: 'questions', components: [why] },
  ] as SurveyContent['pages']
  return c
}

describe('validateSurveyContent (frontend mirror)', () => {
  it('accepts a full, valid survey and an empty one', () => {
    expect(validateSurveyContent(fullSurvey())).toEqual([])
    expect(validateSurveyContent(emptySurveyContent())).toEqual([])
  })

  it('reports each problem with its path', () => {
    const c = fullSurvey()
    // A condition on a question that comes later, a second session page,
    // a route back to a page before the session, and a slider start value.
    c.pages[0].condition = { match: 'all', rules: [{ questionId: 'age', op: 'answered' }] }
    c.pages.push({ id: 'p7', title: 'Again', kind: 'session', components: [], session: { intro: '', routes: {}, allowResume: false } })
    c.pages[3].session!.routes.time_limit = 'p1'
    ;(c.pages[4].components[0] as unknown as Record<string, unknown>).initialValue = 50
    const errors = validateSurveyContent(c)
    expect(errors).toContain('pages[0].condition.rules[0].questionId: must be a question shown before this one')
    expect(errors).toContain('pages: a survey has at most one session page')
    expect(errors).toContain('pages[3].session.routes.time_limit: must be a page after the session, "next" or "end"')
    expect(errors.some((e) => e.startsWith('pages[4].components[0].initialValue'))).toBe(true)
  })

  it('rejects duplicate ids and unknown types', () => {
    const c = fullSurvey()
    c.pages[1].components.push({ ...c.pages[1].components[1] })
    ;(c.pages[4].components as unknown[]).push({ id: 'x', type: 'video' })
    const errors = validateSurveyContent(c)
    expect(errors).toContain('pages[1].components[5].id: duplicate id "used"')
    expect(errors).toContain('pages[4].components[1].type: unknown component type "video"')
  })
})

describe('palette components are neutral', () => {
  it.each(COMPONENT_TYPES)('a new %s is optional, with nothing chosen in advance', (type) => {
    const c = paletteComponent(type) as unknown as Record<string, unknown>
    expect(c.answer).toBe(QUESTION_TYPES.includes(type) ? 'optional' : undefined)
    for (const k of ['value', 'default', 'defaultValue', 'initial', 'initialValue', 'selected']) {
      expect(c).not.toHaveProperty(k)
    }
    expect([c.order, c.rowOrder].filter((o) => o !== undefined && o !== 'as_entered')).toEqual([])
    // It is valid on a page as it is.
    const content = emptySurveyContent()
    content.pages = [{ id: 'p1', title: '', kind: 'questions', components: [c as never] }]
    expect(validateSurveyContent(content)).toEqual([])
    expect(COMPONENT_LABELS[type]).toBeTruthy()
  })

  it('gives a slider no start value', () => {
    const s = paletteComponent('slider')
    expect(Object.keys(s).sort()).toEqual(['answer', 'id', 'max', 'maxLabel', 'min', 'minLabel', 'question', 'step', 'type'])
  })
})

describe('builder helpers', () => {
  it('only offers questions shown earlier to a condition', () => {
    const c = fullSurvey()
    const forAge = conditionTargets(c, 'p2', 'age').map((t) => t.id)
    expect(forAge).toEqual(['consent', 'used', 'which'])
    const forPage5 = conditionTargets(c, 'p5').map((t) => t.id)
    // After the session page, how it ended is a target too (#1185).
    expect(forPage5).toEqual(['consent', 'used', 'which', 'age', 'sus.r1', 'sus.r2', 'session.ending'])
  })

  it('bumps the consent version once when the text changes, and back when restored', () => {
    const saved: ConsentComponent = { ...(newComponent('consent', 'c') as ConsentComponent), text: 'v1 text', consentVersion: 3 }
    const edited = { ...saved, text: 'new text' }
    expect(withConsentVersion(edited, saved).consentVersion).toBe(4)
    expect(withConsentVersion({ ...edited, text: 'newer', consentVersion: 4 }, saved).consentVersion).toBe(4)
    expect(withConsentVersion({ ...saved, consentVersion: 4 }, saved).consentVersion).toBe(3)
  })
})

describe('panel settings in the mirror (#1187)', () => {
  it('accepts Prolific settings and refuses a bad redirect, the same as the server', () => {
    const c = emptySurveyContent()
    c.settings.panel = {
      keepParams: ['PROLIFIC_PID', 'STUDY_ID', 'SESSION_ID'],
      redirects: { completed: 'https://app.prolific.com/submissions/complete?cc=C1' },
      showCode: false,
    }
    expect(validateSurveyContent(c)).toEqual([])
    c.settings.panel = { keepParams: ['bad name'], redirects: { failed: 'javascript:alert(1)' }, showCode: false }
    expect(validateSurveyContent(c).map((e) => e.split(':')[0]).sort()).toEqual([
      'settings.panel.keepParams[0]', 'settings.panel.redirects.failed',
    ])
  })
})

describe('screening in the builder (#1187)', () => {
  it('only a questions page before the session can screen, on its own questions and earlier ones', async () => {
    const { canScreen, screeningTargets } = await import('./builderUtils')
    const c = fullSurvey()
    const session = c.pages.findIndex((p) => p.kind === 'session')
    const qs = c.pages.slice(0, session).filter((p) => p.kind === 'questions')
    const before = qs[qs.length - 1]
    expect(canScreen(c, before.id)).toBe(true)
    expect(canScreen(c, c.pages[session].id)).toBe(false)
    expect(canScreen(c, c.pages[session + 1].id)).toBe(false)
    const ids = screeningTargets(c, before.id).map((t) => t.id)
    for (const comp of before.components) if (comp.type !== 'text' && comp.type !== 'image') expect(ids.join()).toContain(comp.id)
  })

  it('the mirror refuses screening after the session, as the server does', () => {
    const c = fullSurvey()
    const session = c.pages.findIndex((p) => p.kind === 'session')
    const q = c.pages[0].components.find((x) => x.type !== 'text' && x.type !== 'image')!
    c.pages[session + 1].endSurveyIf = { match: 'all', rules: [{ questionId: q.id, op: 'answered' }] }
    expect(validateSurveyContent(c).join()).toContain('only a questions page before the session')
  })
})

describe('privacy settings (#1191)', () => {
  it('finds a question or the conversation before consent, as the backend does', () => {
    expect(consentProblem(fullSurvey())).toBeNull()
    const early = fullSurvey()
    early.pages = early.pages.filter((p) => p.id !== 'p1')
    expect(consentProblem(early)).toMatch(/Page "About you" asks questions before/)
    const hidden = fullSurvey()
    hidden.pages[0].condition = { match: 'all', rules: [] }
    expect(consentProblem(hidden)).not.toBeNull()
  })

  it('accepts retention as whole days from 1 to 3650, or none', () => {
    const at = (d: unknown) => {
      const c = fullSurvey()
      ;(c.settings as unknown as Record<string, unknown>).retentionDays = d
      return validateSurveyContent(c).filter((e) => e.startsWith('settings.retentionDays'))
    }
    expect(at(undefined)).toEqual([])
    expect(at(null)).toEqual([])
    expect(at(30)).toEqual([])
    expect([0, 1.5, 3651, '30'].map((bad) => at(bad).length)).toEqual([1, 1, 1, 1])
  })
})
