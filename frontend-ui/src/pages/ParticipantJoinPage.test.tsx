// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const api = vi.hoisted(() => ({ getInvitation: vi.fn(), acceptInvitation: vi.fn(), rejoinInvitation: vi.fn() }))
vi.mock('../services/ApiClient', () => ({
  apiClient: new Proxy(api, { get: (t, k) => (t as any)[k] ?? (t as any).getInvitation }),
}))
vi.mock('../components/participant/ParticipantSessionView', () => ({ default: () => <p>in session</p> }))
vi.mock('../components/participant/TermsModal', () => ({
  default: ({ onAccept }: { onAccept: () => void }) => <button onClick={onAccept}>accept terms</button>,
}))

import ParticipantJoinPage from './ParticipantJoinPage'

const open = () =>
  render(
    <MemoryRouter initialEntries={['/join/tok']}>
      <Routes>
        <Route path="/join/:token" element={<ParticipantJoinPage />} />
      </Routes>
    </MemoryRouter>,
  )

describe('starting a text conversation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.getInvitation.mockResolvedValue({
      participantName: 'user-1', status: 'PENDING', visualizerType: 'text', visualizerLocked: true, participant: null,
    })
  })

  it('joins once when Start is double-clicked', async () => {
    let finish: (v: unknown) => void = () => {}
    api.acceptInvitation.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    open()
    fireEvent.click(await screen.findByText('accept terms'))
    const start = await screen.findByRole('button', { name: /start/i })
    fireEvent.click(start)
    fireEvent.click(start)
    expect(api.acceptInvitation).toHaveBeenCalledTimes(1)
    finish({ participantName: 'user-1' })
    // Still on screen while it fades out.
    if (start.isConnected) fireEvent.click(start)
    await waitFor(() => expect(screen.getByText('in session')).toBeTruthy())
    expect(api.acceptInvitation).toHaveBeenCalledTimes(1)
  })
})
