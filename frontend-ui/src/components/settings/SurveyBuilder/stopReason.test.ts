/** #1186: the ready-made "Why did you stop?" page and the one-reason rule. */
import { describe, expect, it } from 'vitest'
import { emptySurveyContent, validateSurveyContent } from './surveyContent'
import { newPage, stopReasonPage } from './builderUtils'

function withSession() {
  const c = emptySurveyContent()
  c.pages = [{ ...newPage('questions'), title: 'Before' }, newPage('session')]
  return c
}

describe('stop reason', () => {
  it('the ready-made page is valid after the session, optional, and asks once', () => {
    const c = withSession()
    const page = stopReasonPage()
    c.pages.push(page)
    expect(validateSurveyContent(c)).toEqual([])
    const q = page.components[0] as any
    expect(q).toMatchObject({ type: 'single_choice', answer: 'optional', stopReason: true })
    expect(page.condition?.rules.map((r) => r.value)).toEqual(['completed', 'time_limit'])
  })

  it('only one question can be the reason', () => {
    const c = withSession()
    c.pages.push(stopReasonPage(), stopReasonPage())
    expect(validateSurveyContent(c).join()).toMatch(/only one question/)
  })

  it('the reason is asked after the session', () => {
    const c = emptySurveyContent()
    c.pages = [stopReasonPage()]
    expect(validateSurveyContent(c).join()).toMatch(/after the session|session/)
  })
})
