// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { SurveyTemplate } from '../../../lib/api-types'
import { emptySurveyContent } from './surveyContent'

const { api } = vi.hoisted(() => {
  // The theme store reads the system theme when it is created.
  window.matchMedia ??= ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  return {
  api: {
    updateSurveyTemplate: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    getSurveyTemplate: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    duplicateSurveyTemplate: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    uploadSurveyImage: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    surveyImageUrl: (id: string) => `http://api.test/survey-images/${id}`,
  },
  }
})
vi.mock('../../../services/ApiClient', () => ({ apiClient: api }))

import SurveyEditorModal, { friendlyError } from './SurveyEditorModal'

afterEach(cleanup)
beforeEach(() => {
  api.updateSurveyTemplate.mockReset()
  api.getSurveyTemplate.mockReset()
})

function template(over: Partial<SurveyTemplate> = {}): SurveyTemplate {
  const content = emptySurveyContent()
  content.pages = [{ id: 'p1', title: 'About you', kind: 'questions', components: [] }]
  return {
    id: 't1',
    ownerId: 'u1',
    owner: { id: 'u1', name: 'Felix', email: 'felix@x.test' },
    name: 'Turn-taking study',
    description: null,
    content,
    version: 3,
    updatedById: 'u1',
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-10T10:00:00Z',
    myRole: 'owner',
    shares: [
      {
        id: 's1', templateId: 't1', userId: 'u2', role: 'EDIT', createdAt: '2026-12-10T10:00:00Z',
        user: { id: 'u2', name: 'Alex R.', email: 'alex@x.test' },
      },
    ],
    ...over,
  }
}

const open = (t = template()) =>
  render(<SurveyEditorModal template={t} onClose={() => {}} onSaved={() => {}} />)

describe('SurveyEditorModal', () => {
  it('shows the conflict banner when a save is refused with 409', async () => {
    api.updateSurveyTemplate.mockRejectedValue({
      statusCode: 409,
      message: 'Someone saved version 4 while you were editing',
      path: '/survey-templates/t1',
      timestamp: '',
    })
    const latest = template({ version: 4, updatedById: 'u2', name: 'Turn-taking study · wave 2' })
    api.getSurveyTemplate.mockResolvedValue(latest)
    open()

    fireEvent.change(screen.getByLabelText('Template name'), { target: { value: 'My edit' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    const banner = await screen.findByText('Alex R. saved a newer version while you were editing')
    expect(banner).toBeTruthy()
    expect(api.updateSurveyTemplate).toHaveBeenCalledWith('t1', expect.objectContaining({ baseVersion: 3, name: 'My edit' }))
    expect(api.getSurveyTemplate).toHaveBeenCalledWith('t1')

    // Keep my changes next to the reloaded version.
    fireEvent.click(screen.getByRole('button', { name: 'Copy my changes first' }))
    await waitFor(() => expect(screen.getByRole('region', { name: 'Your unsaved edit' })).toBeTruthy())
    expect((screen.getByLabelText('Template name') as HTMLInputElement).value).toBe('Turn-taking study · wave 2')
    expect(screen.getByText('✓ Saved · version 4')).toBeTruthy()
    expect(screen.queryByText(/saved a newer version/)).toBeNull()
  })

  it('"Load version N" reloads and discards local edits', async () => {
    api.updateSurveyTemplate.mockRejectedValue({ statusCode: 409, message: 'Someone saved version 4 while you were editing' })
    api.getSurveyTemplate.mockResolvedValue(template({ version: 4, updatedById: 'u9' }))
    open()
    fireEvent.change(screen.getByLabelText('Template name'), { target: { value: 'My edit' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Load version 4' }))
    await waitFor(() => expect(screen.getByText('✓ Saved · version 4')).toBeTruthy())
    expect((screen.getByLabelText('Template name') as HTMLInputElement).value).toBe('Turn-taking study')
    expect(screen.queryByRole('region', { name: 'Your unsaved edit' })).toBeNull()
  })

  it('adds a palette component as optional, with nothing chosen', () => {
    open()
    fireEvent.click(screen.getByTitle('Add single choice'))
    const answer = screen.getByRole('radiogroup', { name: 'Answer' })
    expect(within(answer).getByRole('radio', { name: 'Optional' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText('No options yet')).toBeTruthy()
  })

  it('checks the survey before saving and does not send an invalid one', () => {
    const t = template()
    t.content.pages[0].condition = { match: 'all', rules: [{ questionId: 'nope', op: 'answered' }] }
    open(t)
    fireEvent.change(screen.getByLabelText('Template name'), { target: { value: 'Edited' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByText('Fix these before saving')).toBeTruthy()
    expect(api.updateSurveyTemplate).not.toHaveBeenCalled()
  })

  it('opens read-only for a user who can only use the template', () => {
    open(template({ myRole: 'use', shares: [] }))
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Duplicate' })).toBeTruthy()
    expect(screen.queryByTitle('Add single choice')).toBeNull()
  })
})

describe('friendlyError', () => {
  it('names pages and items the way the builder shows them', () => {
    expect(friendlyError('content.pages[1].components[0].question: must be text')).toBe('Page 2, item 1 › question: must be text')
  })
})
