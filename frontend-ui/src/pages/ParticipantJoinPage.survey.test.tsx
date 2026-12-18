// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom'

const { api } = vi.hoisted(() => {
  window.matchMedia ??= ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  return {
    api: {
      getPublicInvitation: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      surveyRunForInvitation: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      rejoinInvitation: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      acceptInvitation: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
    },
  }
})
vi.mock('../services/ApiClient', () => ({ apiClient: api }))
// The session itself is not under test here: only what it is given.
vi.mock('../components/participant/ParticipantSessionView', () => ({
  default: ({ surveyRunToken }: { surveyRunToken?: string }) => <p>Session view · run {surveyRunToken ?? 'none'}</p>,
}))

import ParticipantJoinPage from './ParticipantJoinPage'

function RunPage() {
  return <p>Survey run {useParams().token}</p>
}

function renderJoin() {
  return render(
    <MemoryRouter initialEntries={['/join/inv1']}>
      <Routes>
        <Route path="/join/:token" element={<ParticipantJoinPage />} />
        <Route path="/s/:token" element={<RunPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

const invitation = (over: Record<string, unknown>) => ({
  participantName: 'P07',
  visualizerLocked: false,
  status: 'PENDING',
  participant: null,
  ...over,
})

const joined = {
  participantId: 'pa1', participantName: 'P07', identity: 'participant-1', sessionId: 's1', token: 'jwt',
  connectionInfo: { token: 'lk', serverUrl: 'ws://lk', roomName: 'room' }, visualizerLocked: false,
}

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset()
})

describe('ParticipantJoinPage with a survey (#1185)', () => {
  it('opens the survey run when the conversation is not the current step', async () => {
    api.getPublicInvitation.mockResolvedValue(invitation({ hasSurvey: true, surveyRunToken: null, surveyStep: null }))
    api.surveyRunForInvitation.mockResolvedValue({ token: 'run1' })
    renderJoin()
    expect(await screen.findByText('Survey run run1')).toBeTruthy()
    expect(api.surveyRunForInvitation).toHaveBeenCalledWith('inv1')
    expect(api.acceptInvitation).not.toHaveBeenCalled()
  })

  it('goes back to an existing run that is still in progress', async () => {
    api.getPublicInvitation.mockResolvedValue(invitation({ hasSurvey: true, surveyRunToken: 'run2', surveyStep: 'IN_PROGRESS' }))
    renderJoin()
    expect(await screen.findByText('Survey run run2')).toBeTruthy()
    expect(api.surveyRunForInvitation).not.toHaveBeenCalled()
  })

  it('joins as today while the run is in the session, passing the run token on', async () => {
    api.getPublicInvitation.mockResolvedValue(
      invitation({ status: 'ACCEPTED', participant: { id: 'pa1', isActive: false }, hasSurvey: true, surveyRunToken: 'run3', surveyStep: 'IN_SESSION' }),
    )
    api.rejoinInvitation.mockResolvedValue(joined)
    renderJoin()
    expect(await screen.findByText('Session view · run run3')).toBeTruthy()
    expect(api.surveyRunForInvitation).not.toHaveBeenCalled()
  })

  it('without a survey, joins as before with no run token', async () => {
    api.getPublicInvitation.mockResolvedValue(invitation({ status: 'ACCEPTED', participant: { id: 'pa1', isActive: false }, hasSurvey: false }))
    api.rejoinInvitation.mockResolvedValue(joined)
    renderJoin()
    expect(await screen.findByText('Session view · run none')).toBeTruthy()
    await waitFor(() => expect(api.surveyRunForInvitation).not.toHaveBeenCalled())
  })
})
