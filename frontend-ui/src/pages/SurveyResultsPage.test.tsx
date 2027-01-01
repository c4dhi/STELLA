// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { SurveyParticipantDetail, SurveyResults } from '../lib/api-types'

const { api } = vi.hoisted(() => {
  window.matchMedia ??= ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  const fn = () => vi.fn<(...args: unknown[]) => Promise<unknown>>()
  return {
    api: {
      getProject: fn(),
      listSurveyResultsSurveys: fn(),
      getSurveyResults: fn(),
      getSurveyParticipant: fn(),
      getSessionAnalytics: fn(),
      downloadSurveyExport: fn(),
      deleteSurveyParticipant: fn(),
    },
  }
})
vi.mock('../services/ApiClient', () => ({ apiClient: api }))
vi.mock('../components/layout/ProfileButton', () => ({ default: () => null }))

import SurveyResultsPage from './SurveyResultsPage'
import SurveyParticipantPage from './SurveyParticipantPage'

afterEach(cleanup)
beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset())
  api.getProject.mockResolvedValue({ name: 'Turn-taking study' })
  api.listSurveyResultsSurveys.mockResolvedValue([
    { id: 'ps1', scope: 'PROJECT', label: 'Public link', runs: 3 },
    { id: 'ps2', scope: 'INVITATION', label: 'Invitation: Ana', runs: 1 },
  ])
  api.getSurveyResults.mockResolvedValue(results())
  api.getSessionAnalytics.mockResolvedValue({ summary: { ttfr: { count: 3, avg_ms: 1200 }, planCompletion: { totalSessions: 1, completedPlans: 0, avgCompletionRate: 0.4 } } })
  api.downloadSurveyExport.mockResolvedValue(undefined)
})

const row = (id: string, over: Partial<SurveyResults['participants'][number]>) => ({
  id, label: `p-${id}`, outcome: 'completed', sessionEnding: 'completed', sessionSeconds: 602, stopReason: null,
  lastStep: 'End', stoppedAt: 'finished', startedAt: '2026-12-17T14:00:00Z', sessionId: `s-${id}`, invitedAs: null, params: {}, participantCode: null, ...over,
})

function results(): SurveyResults {
  return {
    surveyId: 'ps1',
    surveyVersion: 2,
    overview: { opened: 3, finished: 2, sessionsStarted: 2, sessionsCompleted: 1, medianSessionSeconds: 406 },
    funnel: {
      rows: [
        { key: 'opened', label: 'Opened the link', count: 3 },
        { key: 'session_started', label: 'Session started', count: 2 },
        { key: 'session_completed', label: 'Session completed', count: 1 },
        { key: 'finished', label: 'Finished survey', count: 2 },
      ],
      finishedAfterEarlyEnd: 1, screenedOut: 1, declinedConsent: 0, leftBeforeSession: 0,
    },
    sessionEndings: { started: 2, counts: { completed: 1, time_limit: 0, connection_lost: 1, agent_error: 0, left: 0, running: 0 } },
    stopReasons: {
      endedEarly: 1, answered: 1,
      question: { type: 'single_choice', componentId: 'why', pageId: 'p6', pageTitle: 'Why', question: 'Why did you stop?', n: 1, noAnswer: 0, conditional: false,
        options: [{ id: 'net', label: 'The connection dropped', count: 1 }] },
    },
    questions: [
      { type: 'single_choice', componentId: 'used', pageId: 'p2', pageTitle: 'About you', question: 'Have you used a voice assistant before?', n: 3, noAnswer: 0, conditional: false,
        options: [{ id: 'y', label: 'Yes, often', count: 2 }, { id: 'n', label: 'Never', count: 1 }] },
      { type: 'slider', componentId: 'nat', pageId: 'p5', pageTitle: 'After', question: 'How natural did it feel?', n: 1, noAnswer: 0, conditional: false,
        stats: { mean: 61.4, sd: null, median: 63, min: 63, max: 63 }, bins: [{ from: 0, to: 50, count: 0 }, { from: 50, to: 100, count: 1 }], min: 0, max: 100 },
    ],
    paramNames: ['PROLIFIC_PID'],
    participants: [
      row('7c41', { params: { PROLIFIC_PID: '5f1a9c' }, outcome: 'failed', sessionEnding: 'connection_lost', sessionSeconds: 250, stopReason: 'The connection dropped', stoppedAt: 'session_started' }),
      row('19ad', {}),
      row('0b5e', { outcome: 'screened_out', sessionEnding: null, sessionSeconds: null, lastStep: '2 · About you', stoppedAt: 'opened', sessionId: null }),
    ],
  }
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/project/:projectId/results" element={<SurveyResultsPage />} />
        <Route path="/project/:projectId/results/:runId" element={<SurveyParticipantPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('SurveyResultsPage (#1188)', () => {
  it('shows the cards, funnel, endings, reasons, questions and participants', async () => {
    renderAt('/project/proj/results')
    expect(await screen.findByText('Where participants dropped out')).toBeTruthy()
    expect(screen.getByText('67%')).toBeTruthy() // 2 of 3 finished
    expect(screen.getByText('6:46')).toBeTruthy() // median session
    const funnel = screen.getByRole('region', { name: 'Where participants dropped out' })
    expect(within(funnel).getAllByText('−1')).toHaveLength(2) // 3 opened, 2 started, 1 completed; none after the last
    expect(within(funnel).getByText(/includes 1 who ended the session early/)).toBeTruthy()
    expect(within(funnel).getByText(/1 screened out/)).toBeTruthy()
    const endings = screen.getByRole('region', { name: 'How sessions ended' })
    expect(within(endings).getByText('1 of 1 answered', { exact: false })).toBeTruthy()
    expect(within(endings).getByText('The connection dropped')).toBeTruthy()
    expect(screen.getByText('Have you used a voice assistant before?')).toBeTruthy()
    expect(screen.getByText(/M 61.4 · median 63/)).toBeTruthy()
    const table = screen.getByRole('region', { name: 'Participants' })
    expect(within(table).getByText('Connection lost at 4:10')).toBeTruthy()
    expect(within(table).getByText('“The connection dropped”')).toBeTruthy()
    expect(within(table).getByText('no session')).toBeTruthy()
    expect(within(table).getByRole('columnheader', { name: 'PROLIFIC_PID' })).toBeTruthy()
    expect(within(table).getByText('5f1a9c')).toBeTruthy()
  })

  it('downloads the CSV export for the whole project, and shows a failure', async () => {
    renderAt('/project/proj/results')
    await screen.findByText('Where participants dropped out')
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }))
    await waitFor(() => expect(api.downloadSurveyExport).toHaveBeenCalledWith('proj'))

    api.downloadSurveyExport.mockRejectedValueOnce(new Error('Could not build the export'))
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }))
    expect(await screen.findByText('Could not build the export')).toBeTruthy()
  })

  it('asks again for another survey or period, from the URL', async () => {
    renderAt('/project/proj/results?survey=ps2&from=2026-12-01')
    await screen.findByText('Where participants dropped out')
    const [projectId, filter] = api.getSurveyResults.mock.calls[0] as [string, { surveyId: string; from: string; to?: string }]
    expect(projectId).toBe('proj')
    expect(filter.surveyId).toBe('ps2')
    expect(new Date(filter.from).getDate()).toBe(1)
    expect(filter.to).toBeUndefined()
    fireEvent.change(await screen.findByLabelText('Survey'), { target: { value: 'ps1' } })
    await waitFor(() => expect((api.getSurveyResults.mock.calls[api.getSurveyResults.mock.calls.length - 1][1] as { surveyId: string }).surveyId).toBe('ps1'))
  })

  it('lists who stopped at a funnel step, and filters by outcome', async () => {
    renderAt('/project/proj/results')
    const funnel = await screen.findByRole('region', { name: 'Where participants dropped out' })
    const table = screen.getByRole('region', { name: 'Participants' })
    fireEvent.click(within(funnel).getByRole('button', { name: /Session started/ }))
    expect(within(table).getAllByRole('link', { name: 'Open' })).toHaveLength(1)
    expect(within(table).getByText('p-7c41')).toBeTruthy()
    fireEvent.click(within(table).getByRole('button', { name: /Stopped after/ }))
    fireEvent.change(within(table).getByLabelText('Outcome'), { target: { value: 'screened_out' } })
    expect(within(table).getAllByRole('link', { name: 'Open' })).toHaveLength(1)
    expect(within(table).getByText('p-0b5e')).toBeTruthy()
  })

  it('says why when the results cannot load', async () => {
    api.getSurveyResults.mockRejectedValueOnce(new Error('This project has no survey'))
    renderAt('/project/proj/results')
    expect(await screen.findByText('This project has no survey')).toBeTruthy()
  })
})

function detail(over: Partial<SurveyParticipantDetail> = {}): SurveyParticipantDetail {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 17, 14, 0, s)).toISOString()
  return {
    id: '7c41', label: 'p-7c41', surveyId: 'ps1', surveyVersion: 2, status: 'FINISHED', outcome: 'failed',
    sessionEnding: 'connection_lost', sessionSeconds: 250, stopReason: 'The connection dropped',
    startedAt: at(0), finishedAt: at(600), deviceType: 'phone', invitedAs: null, params: { PROLIFIC_PID: '5f1a9c' }, participantCode: 'k7p2q9xa', sessionId: 's-7c41',
    journey: [
      { kind: 'opened', label: 'Opened', at: at(0), seconds: null },
      { kind: 'page', label: 'About you', at: at(10), seconds: 103 },
      { kind: 'session_started', label: 'Session started', at: at(120), seconds: null },
      { kind: 'session_ended', label: 'Connection lost', at: at(370), seconds: null, ending: 'connection_lost', detail: "after 4:10 · didn't come back within 2 min" },
      { kind: 'finished', label: 'End', at: at(400), seconds: null },
    ],
    answers: [
      { pageId: 'p2', title: '2 · About you', notShown: null, items: [{ componentId: 'used', label: 'Have you used a voice assistant before?', value: 'Yes, a few times' }] },
      { pageId: 'p5', title: '5 · After the conversation', notShown: 'not_on_path', items: [] },
    ],
    session: {
      sessionId: 's-7c41', turns: 4, agentErrors: 0,
      transcript: Array.from({ length: 8 }, (_, i) => ({
        speaker: i % 2 ? 'participant' : 'agent', text: `line ${i + 1}`, at: at(122 + i * 10),
      })) as SurveyParticipantDetail['session'] extends infer S ? (S extends { transcript: infer T } ? T : never) : never,
    },
    ...over,
  }
}

describe('SurveyParticipantPage (#1188)', () => {
  it("shows the journey, answers beside the transcript, and the session's numbers", async () => {
    api.getSurveyParticipant.mockResolvedValue(detail())
    renderAt('/project/proj/results/7c41?survey=ps1')
    expect(await screen.findByText('Failed · connection lost')).toBeTruthy()
    expect(screen.getByText(/PROLIFIC_PID 5f1a9c · code k7p2q9xa/)).toBeTruthy()
    const journey = screen.getByRole('region', { name: 'Journey' })
    expect(within(journey).getByText(/didn't come back within 2 min/)).toBeTruthy()
    expect(within(journey).getByText(/· 1:43/)).toBeTruthy()
    const answers = screen.getByRole('region', { name: 'Answers' })
    expect(within(answers).getByText('Yes, a few times')).toBeTruthy()
    expect(within(answers).getByText(/Not shown/)).toBeTruthy()
    const transcript = screen.getByRole('region', { name: 'Session transcript' })
    expect(within(transcript).getByText('line 1')).toBeTruthy()
    expect(within(transcript).queryByText('line 4')).toBeNull() // folded
    fireEvent.click(within(transcript).getByRole('button', { name: /2 more lines/ }))
    expect(within(transcript).getByText('line 4')).toBeTruthy()
    expect(within(transcript).getByText('0:02')).toBeTruthy() // since the session started
    expect(within(transcript).getByText('4 turns')).toBeTruthy()
    expect(await within(transcript).findByText('avg response 1.2 s')).toBeTruthy()
    expect(within(transcript).getByText('40%')).toBeTruthy()
    expect(api.getSessionAnalytics).toHaveBeenCalledWith('proj', 's-7c41')
  })

  it('walks to the next participant in the list', async () => {
    api.getSurveyParticipant.mockResolvedValue(detail())
    renderAt('/project/proj/results/7c41')
    await screen.findByText('p-7c41')
    const next = await screen.findByRole('button', { name: 'Next ›' })
    await waitFor(() => expect((next as HTMLButtonElement).disabled).toBe(false))
    expect((screen.getByRole('button', { name: '‹ Previous' }) as HTMLButtonElement).disabled).toBe(true)
    api.getSurveyParticipant.mockResolvedValue(detail({ id: '19ad', label: 'p-19ad', session: null, sessionId: null }))
    fireEvent.click(next)
    expect(await screen.findByText('p-19ad')).toBeTruthy()
    expect(api.getSurveyParticipant).toHaveBeenLastCalledWith('proj', '19ad')
    expect(screen.getByText(/didn’t reach the conversation/)).toBeTruthy()
  })

  it('deletes the participant after asking, and goes back to the results (#1191)', async () => {
    api.getSurveyParticipant.mockResolvedValue(detail())
    api.deleteSurveyParticipant.mockResolvedValue({ deleted: true, sessionDeleted: true })
    renderAt('/project/proj/results/7c41?survey=ps1')
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    expect(await screen.findByText(/their session with its transcript/)).toBeTruthy()
    expect(api.deleteSurveyParticipant).not.toHaveBeenCalled()
    const dialog = screen.getByText('Delete p-7c41?').closest('div')!.parentElement!
    const buttons = within(dialog).getAllByRole('button', { name: 'Delete' })
    fireEvent.click(buttons[buttons.length - 1])
    await waitFor(() => expect(api.deleteSurveyParticipant).toHaveBeenCalledWith('proj', '7c41'))
    expect(await screen.findByText('Where participants dropped out')).toBeTruthy()
  })
})
