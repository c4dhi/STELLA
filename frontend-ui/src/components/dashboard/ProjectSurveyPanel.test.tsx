// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { ProjectSurvey, SurveyTemplate } from '../../lib/api-types'
import { emptySurveyContent, newComponent, type SurveyContent } from '../settings/SurveyBuilder/surveyContent'

const { api } = vi.hoisted(() => {
  window.matchMedia ??= ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  const fn = () => vi.fn<(...args: unknown[]) => Promise<unknown>>()
  return {
    api: {
      getProjectSurvey: fn(),
      listSurveyTemplates: fn(),
      useSurveyTemplateInProject: fn(),
      pullProjectSurveyTemplate: fn(),
      saveProjectSurveyAsTemplate: fn(),
      removeProjectSurvey: fn(),
    },
  }
})
vi.mock('../../services/ApiClient', () => ({ apiClient: api }))

import ProjectSurveyPanel from './ProjectSurveyPanel'

afterEach(cleanup)
beforeEach(() => Object.values(api).forEach((f) => f.mockReset()))

function content(): SurveyContent {
  const c = emptySurveyContent()
  c.pages = [
    { id: 'p1', title: 'About you', kind: 'questions', components: [{ ...newComponent('free_text', 'q1'), question: 'How old are you?' } as never] },
  ]
  return c
}

function survey(over: Partial<ProjectSurvey> = {}): ProjectSurvey {
  const base = content()
  const copy = content()
  copy.pages[0].components[0] = { ...copy.pages[0].components[0], question: 'Your age?' } as never
  return {
    id: 's1', projectId: 'proj', templateId: 't1', templateVersion: 3, baseContent: base, content: copy, version: 2,
    template: { id: 't1', name: 'Turn-taking study', version: 4 },
    changes: [
      { kind: 'page', id: 'p1', change: 'changed' },
      { kind: 'component', id: 'q1', change: 'changed' },
    ],
    templateHasNewerVersion: true,
    ...over,
  }
}

const tpl = (id: string, name: string): SurveyTemplate => ({
  id, name, ownerId: 'u1', owner: { id: 'u1', name: 'Felix', email: 'f@x.test' }, description: null,
  content: content(), version: 1, updatedById: null, createdAt: '', updatedAt: '', myRole: 'owner', shares: [],
})

const show = () => render(<MemoryRouter><ProjectSurveyPanel projectId="proj" /></MemoryRouter>)

describe('ProjectSurveyPanel', () => {
  it('with no survey, picks one of my templates and gives the project a copy', async () => {
    api.getProjectSurvey.mockResolvedValue(null)
    api.listSurveyTemplates.mockResolvedValue([tpl('t1', 'Wave 2'), tpl('t2', 'Consent + SUS')])
    api.useSurveyTemplateInProject.mockResolvedValue(survey({ changes: [], templateHasNewerVersion: false }))
    show()
    const select = await screen.findByLabelText('Survey template')
    fireEvent.change(select, { target: { value: 't2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use template' }))
    await screen.findByText(/Based on template/)
    expect(api.useSurveyTemplateInProject).toHaveBeenCalledWith('proj', 't2')
  })

  it('shows the change count, lists the changes, and offers the newer template version', async () => {
    api.getProjectSurvey.mockResolvedValue(survey())
    show()
    expect(await screen.findByText('2 changes')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show changes' }))
    expect(screen.getByText('Page 1 · About you changed')).toBeTruthy()
    expect(screen.getByText('Page 1 · "Your age?" changed')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Template has version 4 · update copy…' })).toBeTruthy()
  })

  it("warns when participants can't start the survey because it asks before consent (#1191)", async () => {
    api.getProjectSurvey.mockResolvedValue(survey())
    show()
    expect((await screen.findByRole('alert')).textContent).toMatch(/can't start this survey yet: Page "About you" asks questions before/)
    cleanup()
    const ok = survey()
    ok.content.pages[0].components.unshift({ ...newComponent('consent', 'c1'), text: 'Info' } as never)
    api.getProjectSurvey.mockResolvedValue(ok)
    show()
    await screen.findByRole('link', { name: 'Results' })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it("links to the survey's results (#1188)", async () => {
    api.getProjectSurvey.mockResolvedValue(survey())
    show()
    const link = await screen.findByRole('link', { name: 'Results' })
    expect(link.getAttribute('href')).toBe('/project/proj/results')
  })

  it('after updating the copy, lists what was not carried over', async () => {
    api.getProjectSurvey.mockResolvedValue(survey())
    api.pullProjectSurveyTemplate.mockResolvedValue({
      ...survey({ templateVersion: 4, templateHasNewerVersion: false, version: 3 }),
      notCarriedOver: [{ kind: 'component', id: 'q1', reason: 'removed from the new template version' }],
    })
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Template has version 4 · update copy…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Update copy' }))
    expect(await screen.findByText('Not carried over to the new version')).toBeTruthy()
    expect(screen.getByText('Page 1 · "Your age?": removed from the new template version')).toBeTruthy()
    expect(api.pullProjectSurveyTemplate).toHaveBeenCalledWith('proj', 2)
    await waitFor(() => expect(screen.queryByRole('button', { name: /update copy…/ })).toBeNull())
  })
})
