// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { emptySurveyContent, newComponent, SESSION_ENDING_KEY, validateSurveyContent, type Condition, type SurveyContent } from './surveyContent'
import { conditionTargets } from './builderUtils'

vi.hoisted(() => {
  // The theme store reads the system theme when it is created.
  window.matchMedia ??= ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})

import ConditionEditor from './ConditionEditor'

function survey(): SurveyContent {
  const c = emptySurveyContent()
  const used = {
    ...newComponent('single_choice', 'used'),
    question: 'Used a voice assistant?',
    options: [{ id: 'yes', label: 'Yes' }],
  }
  const natural = { ...newComponent('slider', 'natural'), question: 'How natural?' }
  const why = { ...newComponent('free_text', 'why'), question: 'Why?' }
  c.pages = [
    { id: 'before', title: 'Before', kind: 'questions', components: [used] },
    { id: 'conv', title: 'Conversation', kind: 'session', components: [], session: { intro: '', routes: {}, allowResume: true } },
    { id: 'after', title: 'After', kind: 'questions', components: [natural, why] },
  ]
  return c
}

describe('session ending in conditions (#1185)', () => {
  it('is offered only after the session page', () => {
    const c = survey()
    expect(conditionTargets(c, 'before', 'used').map((t) => t.id)).not.toContain(SESSION_ENDING_KEY)
    expect(conditionTargets(c, 'conv').map((t) => t.id)).not.toContain(SESSION_ENDING_KEY)
    expect(conditionTargets(c, 'after').map((t) => t.id)).toContain(SESSION_ENDING_KEY)
    expect(conditionTargets(c, 'after', 'why').map((t) => t.id)).toContain(SESSION_ENDING_KEY)
  })

  it('lets the editor pick how the session ended, with equals / not equals and the five endings', () => {
    const targets = conditionTargets(survey(), 'after', 'why')
    const onChange = vi.fn<(c: Condition | undefined) => void>()
    const condition: Condition = { match: 'all', rules: [{ questionId: SESSION_ENDING_KEY, op: 'equals', value: 'completed' }] }
    render(<ConditionEditor condition={condition} targets={targets} onChange={onChange} subject="question" />)

    const question = screen.getByLabelText('Question') as HTMLSelectElement
    expect(question.value).toBe(SESSION_ENDING_KEY)
    expect(within(question).getByRole('option', { name: 'How the session ended' })).toBeTruthy()
    const ops = within(screen.getByLabelText('Operator')).getAllByRole('option').map((o) => o.textContent)
    expect(ops).toEqual(['is', 'is not'])
    const values = within(screen.getByLabelText('Value')).getAllByRole('option').map((o) => o.textContent)
    expect(values).toEqual(['Completed', 'Time limit', 'Connection lost', 'Agent error', 'Left'])

    fireEvent.change(screen.getByLabelText('Value'), { target: { value: 'time_limit' } })
    expect(onChange).toHaveBeenLastCalledWith({
      match: 'all',
      rules: [{ questionId: SESSION_ENDING_KEY, op: 'equals', value: 'time_limit' }],
    })
  })

  it('is valid after the session page and refused before it (mirror of the backend validator)', () => {
    const ok = survey()
    ok.pages[2].condition = { match: 'all', rules: [{ questionId: SESSION_ENDING_KEY, op: 'not_equals', value: 'completed' }] }
    expect(validateSurveyContent(ok)).toEqual([])

    const before = survey()
    before.pages[0].condition = { match: 'all', rules: [{ questionId: SESSION_ENDING_KEY, op: 'equals', value: 'completed' }] }
    expect(validateSurveyContent(before).join('\n')).toMatch(/pages\[0\]\.condition\.rules\[0\]\.questionId/)

    const badOp = survey()
    badOp.pages[2].condition = { match: 'all', rules: [{ questionId: SESSION_ENDING_KEY, op: 'answered' }] }
    expect(validateSurveyContent(badOp).join('\n')).toMatch(/equals or not_equals/)

    const badValue = survey()
    badValue.pages[2].condition = { match: 'all', rules: [{ questionId: SESSION_ENDING_KEY, op: 'equals', value: 'crashed' }] }
    expect(validateSurveyContent(badValue).join('\n')).toMatch(/must be a session ending/)
  })
})
