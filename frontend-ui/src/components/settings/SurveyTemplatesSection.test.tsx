// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { SurveyTemplate } from '../../lib/api-types'
import { emptySurveyContent } from './SurveyBuilder/surveyContent'

const { api } = vi.hoisted(() => {
  window.matchMedia ??= ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  return { api: { listSurveyTemplates: vi.fn<() => Promise<unknown>>(), importLimeSurvey: vi.fn<(f: File) => Promise<unknown>>() } }
})
vi.mock('../../services/ApiClient', () => ({ apiClient: api }))

import SurveyTemplatesSection from './SurveyTemplatesSection'

afterEach(cleanup)

const owner = { id: 'u1', name: 'Felix', email: 'felix@x.test' }
const other = { id: 'u2', name: 'Lea B.', email: 'lea@x.test' }

function tpl(id: string, name: string, myRole: SurveyTemplate['myRole']): SurveyTemplate {
  const content = emptySurveyContent()
  content.pages = [
    { id: 'p1', title: 'A', kind: 'questions', components: [] },
    { id: 'p2', title: 'Conversation', kind: 'session', components: [], session: { intro: '', routes: {}, allowResume: true } },
  ]
  return {
    id, name, myRole, content, description: null, version: 2, updatedById: null,
    ownerId: myRole === 'owner' ? owner.id : other.id,
    owner: myRole === 'owner' ? owner : other,
    createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', shares: [],
  }
}

describe('SurveyTemplatesSection', () => {
  it('counts mine and shared, and filters by tab', async () => {
    api.listSurveyTemplates.mockResolvedValue([
      tpl('a', 'Wave 2', 'owner'),
      tpl('b', 'ELIAS evaluation', 'edit'),
      tpl('c', 'Standard consent', 'use'),
    ])
    render(<SurveyTemplatesSection />)
    expect(await screen.findByText('Wave 2')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Mine 1' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Shared with me 2' })).toBeTruthy()
    expect(screen.getByText('Can edit')).toBeTruthy()
    expect(screen.getByText('Can use')).toBeTruthy()
    // Only the owner can share or delete; a "can use" template opens as View.
    expect(screen.getAllByRole('button', { name: 'Share' })).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'View' })).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: 'Mine 1' }))
    await waitFor(() => expect(screen.queryByText('ELIAS evaluation')).toBeNull())
  })

  it('imports a LimeSurvey file and lists what did not carry over (#1192)', async () => {
    api.listSurveyTemplates.mockResolvedValue([])
    api.importLimeSurvey.mockResolvedValue({
      template: tpl('n', 'After-call questionnaire', 'owner'),
      report: {
        imported: 7,
        skipped: [{ code: 'score', type: 'Equation', reason: 'STELLA has no computed questions' }],
        notes: [{ code: 'country', note: 'A dropdown list became radio buttons' }],
      },
    })
    render(<SurveyTemplatesSection />)
    const input = await screen.findByLabelText('Import LimeSurvey file')
    const file = new File(['<document/>'], 'after-call.lss', { type: 'application/xml' })
    fireEvent.change(input, { target: { files: [file] } })
    const dialog = await screen.findByRole('dialog', { name: 'LimeSurvey import' })
    expect(api.importLimeSurvey).toHaveBeenCalledWith(file)
    expect(dialog.textContent).toMatch(/7 questions on 2 pages/)
    expect(dialog.textContent).toMatch(/score · Equation: STELLA has no computed questions/)
    expect(dialog.textContent).toMatch(/country: A dropdown list became radio buttons/)
    expect(screen.getAllByText('After-call questionnaire').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'LimeSurvey import' })).toBeNull())
  })
})
