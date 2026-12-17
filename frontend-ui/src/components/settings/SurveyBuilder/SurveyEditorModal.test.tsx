// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ProjectSurvey, SurveyTemplate } from '../../../lib/api-types'
import { emptySurveyContent, newComponent, type SurveyContent } from './surveyContent'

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
    updateProjectSurvey: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    getProjectSurvey: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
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
  api.updateProjectSurvey.mockReset()
  api.getProjectSurvey.mockReset()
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

describe('SurveyEditorModal in project mode', () => {
  function projectSurvey(): ProjectSurvey {
    const base: SurveyContent = emptySurveyContent()
    base.pages = [{ id: 'p1', title: 'About you', kind: 'questions', components: [{ ...newComponent('free_text', 'q1'), question: 'Age?' } as never] }]
    const copy: SurveyContent = JSON.parse(JSON.stringify(base))
    copy.pages[0].components[0] = { ...copy.pages[0].components[0], question: 'Your age?' } as never
    return {
      id: 's1', projectId: 'proj', templateId: 't1', templateVersion: 3, baseContent: base, content: copy, version: 5,
      template: { id: 't1', name: 'Wave 2', version: 3 }, changes: [], templateHasNewerVersion: false,
    }
  }

  it('saves through the project endpoint with the copy version, without Share or a name field', async () => {
    const s = projectSurvey()
    api.updateProjectSurvey.mockImplementation(async (...args: unknown[]) => ({ ...s, content: args[2], version: 6 }))
    render(<SurveyEditorModal project={{ projectId: 'proj', survey: s }} onClose={() => {}} />)
    expect(screen.getByText('Project copy')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull()
    expect(screen.queryByLabelText('Template name')).toBeNull()

    // The changed question is marked; reset puts the template's text back.
    expect(screen.getByText(/Changed in this project/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reset to template' }))
    expect(screen.queryByText(/Changed in this project/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByText('✓ Saved · version 6')).toBeTruthy())
    const [projectId, baseVersion, content] = api.updateProjectSurvey.mock.calls[0] as [string, number, SurveyContent]
    expect(projectId).toBe('proj')
    expect(baseVersion).toBe(5)
    expect((content.pages[0].components[0] as { question: string }).question).toBe('Age?')
    expect(api.updateSurveyTemplate).not.toHaveBeenCalled()
  })

  it('shows the conflict banner on 409 and re-reads the project copy', async () => {
    const s = projectSurvey()
    api.updateProjectSurvey.mockRejectedValue({ statusCode: 409, message: 'Someone saved version 6 of this project\'s survey while you were editing' })
    api.getProjectSurvey.mockResolvedValue({ ...s, version: 7 })
    render(<SurveyEditorModal project={{ projectId: 'proj', survey: s }} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reset to template' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Someone saved a newer version while you were editing')).toBeTruthy()
    expect(api.getProjectSurvey).toHaveBeenCalledWith('proj')
    expect(screen.getByRole('button', { name: 'Load version 7' })).toBeTruthy()
  })
})

describe('friendlyError', () => {
  it('names pages and items the way the builder shows them', () => {
    expect(friendlyError('content.pages[1].components[0].question: must be text')).toBe('Page 2, item 1 › question: must be text')
  })
})
