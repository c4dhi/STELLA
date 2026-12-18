// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const { api } = vi.hoisted(() => {
  window.matchMedia ??= ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  return {
    api: {
      listSurveyTemplates: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      createInvitation: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
    },
  }
})
vi.mock('../../services/ApiClient', () => ({ apiClient: api }))

import InviteParticipantModal from './InviteParticipantModal'

const template = (id: string, name: string, myRole: string, owner = 'Felix') => ({
  id, name, myRole, owner: { id: 'u', name: owner, email: 'x@x.test' }, content: { pages: [] }, shares: [],
})

beforeEach(() => {
  api.listSurveyTemplates.mockReset().mockResolvedValue([
    template('t1', 'Turn-taking study', 'owner'),
    template('t2', 'ELIAS topic A', 'use', 'Lea B.'),
  ])
  api.createInvitation.mockReset().mockResolvedValue({
    invitation: { id: 'i1' },
    joinUrl: 'http://app.test/join/abc',
  })
})

async function goToCreate() {
  for (let i = 0; i < 10 && !screen.queryByRole('button', { name: /Create Invitation/ }); i++) {
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }))
  }
  return screen.getByRole('button', { name: /Create Invitation/ })
}

describe('InviteParticipantModal survey (#1185)', () => {
  it('sends the picked survey template with the invitation', async () => {
    render(<InviteParticipantModal isOpen onClose={() => {}} sessionId="s1" />)
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }))
    const select = (await screen.findByLabelText(/Survey/)) as HTMLSelectElement
    expect(select.value).toBe('')
    expect(screen.getByRole('option', { name: /ELIAS topic A · Lea B\. · can use/ })).toBeTruthy()
    fireEvent.change(select, { target: { value: 't1' } })
    fireEvent.click(await goToCreate())
    await waitFor(() => expect(api.createInvitation).toHaveBeenCalled())
    expect(api.createInvitation.mock.calls[0][0]).toBe('s1')
    expect(api.createInvitation.mock.calls[0][1]).toMatchObject({ surveyTemplateId: 't1' })
  })

  it('sends no survey when none is picked', async () => {
    render(<InviteParticipantModal isOpen onClose={() => {}} sessionId="s1" />)
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }))
    await screen.findByLabelText(/Survey/)
    fireEvent.click(await goToCreate())
    await waitFor(() => expect(api.createInvitation).toHaveBeenCalled())
    expect(api.createInvitation.mock.calls[0][1]).not.toHaveProperty('surveyTemplateId', expect.anything())
  })
})
