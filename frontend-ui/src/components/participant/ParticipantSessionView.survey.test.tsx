// @vitest-environment jsdom
/**
 * With a survey run (#1185), the end of the conversation reports how it
 * ended and moves the participant on to /s/:token instead of the end screens.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom'

const { api, rooms } = vi.hoisted(() => {
  window.matchMedia ??= ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  return {
    api: {
      participantHeartbeat: vi.fn<() => Promise<unknown>>(async () => ({})),
      getParticipantMessages: vi.fn<() => Promise<unknown>>(async () => ({ messages: [], hasMore: false })),
      endSurveySession: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
    },
    rooms: [] as Array<{ handlers: Record<string, (...a: unknown[]) => void>; disconnect: ReturnType<typeof vi.fn<() => void>> }>,
  }
})

vi.mock('../../services/ApiClient', () => ({ apiClient: api }))

vi.mock('livekit-client', () => {
  class Room {
    handlers: Record<string, (...a: unknown[]) => void> = {}
    remoteParticipants = new Map()
    localParticipant = {
      setAttributes: vi.fn<() => Promise<void>>(async () => {}),
      publishData: vi.fn<() => Promise<void>>(async () => {}),
      publishTrack: vi.fn<() => Promise<unknown>>(async () => ({})),
      unpublishTrack: vi.fn<() => void>(),
      attributes: {},
    }
    disconnect = vi.fn<() => void>()
    constructor() {
      rooms.push(this)
    }
    on(event: string, fn: (...a: unknown[]) => void) {
      this.handlers[event] = fn
      return this
    }
    off() {
      return this
    }
    async connect() {}
  }
  return {
    Room,
    RoomEvent: {
      TrackSubscribed: 'trackSubscribed',
      TrackUnsubscribed: 'trackUnsubscribed',
      DataReceived: 'dataReceived',
      Disconnected: 'disconnected',
      ParticipantConnected: 'participantConnected',
      ParticipantDisconnected: 'participantDisconnected',
    },
    Track: { Kind: { Audio: 'audio', Video: 'video' }, Source: { Microphone: 'microphone' } },
    DisconnectReason: { ROOM_DELETED: 5, CLIENT_INITIATED: 1 },
    createLocalAudioTrack: vi.fn<() => void>(),
  }
})

// Heavy visual parts are not under test.
vi.mock('../face/VisualizerRenderer', () => ({ default: () => null }))
vi.mock('../face/TranscriptOverlay', () => ({ default: () => null }))
vi.mock('../face/TeleprompterOverlay', () => ({ default: () => null }))
vi.mock('../face/VisualizerGallery', () => ({ default: () => null }))
vi.mock('./TextFace', () => ({
  default: ({ onEnd }: { onEnd?: () => void }) => (
    <div>
      <p>Text face</p>
      {onEnd && <button onClick={onEnd}>End</button>}
    </div>
  ),
}))
vi.mock('./ParticipantChatPanel', () => ({ default: () => null }))
vi.mock('./ListeningStatusCard', () => ({ default: () => null }))
vi.mock('./SessionCompletedOverlay', () => ({ default: ({ isVisible }: { isVisible: boolean }) => (isVisible ? <p>Completed overlay</p> : null) }))
vi.mock('./SessionTimeoutOverlay', () => ({ default: ({ isVisible }: { isVisible: boolean }) => (isVisible ? <p>Timeout overlay</p> : null) }))

import ParticipantSessionView from './ParticipantSessionView'

const sessionData = {
  participantId: 'pa1',
  participantName: 'P07',
  identity: 'participant-1',
  sessionId: 's1',
  authToken: 'jwt',
  connectionInfo: { token: 'lk', serverUrl: 'ws://lk', roomName: 'room' },
  visualizerType: 'text',
  visualizerLocked: true,
  maxSessionDurationSeconds: 600,
}

function RunPage() {
  return <p>Survey run {useParams().token}</p>
}

function renderView(surveyRunToken?: string) {
  return render(
    <MemoryRouter initialEntries={['/join/inv1']}>
      <Routes>
        <Route path="/join/:token" element={<ParticipantSessionView sessionData={sessionData} surveyRunToken={surveyRunToken} />} />
        <Route path="/s/:token" element={<RunPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

async function connected() {
  await act(async () => {})
  expect(await screen.findByText('Text face')).toBeTruthy()
  return rooms[rooms.length - 1]
}

function signal(room: (typeof rooms)[number], envelope: object) {
  act(() => room.handlers.dataReceived(new TextEncoder().encode(JSON.stringify(envelope))))
}

beforeEach(() => {
  rooms.length = 0
  api.endSurveySession.mockReset().mockResolvedValue({ step: 'page' })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('ParticipantSessionView with a survey run', () => {
  it('session_completed: waits for the farewell, then reports completed and moves on', async () => {
    renderView('run1')
    const room = await connected()
    vi.useFakeTimers()
    signal(room, { type: 'session_completed' })
    // The completed screen's reading time still applies; nothing is reported yet.
    expect(api.endSurveySession).not.toHaveBeenCalled()
    await act(async () => {
      vi.advanceTimersByTime(10_000)
    })
    vi.useRealTimers()
    expect(api.endSurveySession).toHaveBeenCalledWith('run1', 'completed')
    expect(await screen.findByText('Survey run run1')).toBeTruthy()
    expect(room.disconnect).toHaveBeenCalled()
    expect(screen.queryByText('Completed overlay')).toBeNull()
  })

  it('session_ended at the time limit reports time_limit and moves on', async () => {
    renderView('run1')
    const room = await connected()
    signal(room, { type: 'session_ended' })
    expect(await screen.findByText('Survey run run1')).toBeTruthy()
    expect(api.endSurveySession).toHaveBeenCalledWith('run1', 'time_limit')
    expect(api.endSurveySession).toHaveBeenCalledTimes(1)
  })

  it('a connection lost after LiveKit gave up reconnecting goes back to the survey, which decides', async () => {
    renderView('run1')
    const room = await connected()
    act(() => room.handlers.disconnected(undefined))
    expect(await screen.findByText('Survey run run1')).toBeTruthy()
    // Not reported here: the survey page offers to resume, or reports it.
    expect(api.endSurveySession).not.toHaveBeenCalled()
  })

  it('End, confirmed, reports left and moves on; Keep talking does nothing', async () => {
    renderView('run1')
    await connected()
    fireEvent.click(screen.getByRole('button', { name: 'End' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Keep talking' }))
    expect(api.endSurveySession).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'End' }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'End conversation' }))
    expect(await screen.findByText('Survey run run1')).toBeTruthy()
    expect(api.endSurveySession).toHaveBeenCalledWith('run1', 'left')
  })

  it('offers no End without a survey', async () => {
    renderView(undefined)
    await connected()
    expect(screen.queryByRole('button', { name: 'End' })).toBeNull()
  })

  it('the room closed from the other side reports completed', async () => {
    renderView('run1')
    const room = await connected()
    act(() => room.handlers.disconnected(5))
    expect(await screen.findByText('Survey run run1')).toBeTruthy()
    expect(api.endSurveySession).toHaveBeenCalledWith('run1', 'completed')
  })

  it('without a run token, shows the end screens as before', async () => {
    renderView(undefined)
    const room = await connected()
    signal(room, { type: 'session_ended' })
    expect(await screen.findByText('Timeout overlay')).toBeTruthy()
    expect(api.endSurveySession).not.toHaveBeenCalled()
  })
})
