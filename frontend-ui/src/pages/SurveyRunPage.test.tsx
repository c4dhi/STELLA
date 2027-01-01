// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { SurveyRunView } from '../lib/api-types'
import { newComponent, type SurveyComponent } from '../components/settings/SurveyBuilder/surveyContent'

const { api } = vi.hoisted(() => {
  window.scrollTo = () => {}
  window.matchMedia ??= ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  return {
    api: {
      getSurveyRun: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      submitSurveyPage: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      surveyRunBack: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      startSurveySession: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      getJoinProgress: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      endSurveySession: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      surveyImageUrl: (id: string) => `http://api.test/survey-images/${id}`,
    },
  }
})
vi.mock('../services/ApiClient', () => ({ apiClient: api }))

import SurveyRunPage from './SurveyRunPage'

const TEXTS = {
  reminder: 'Some questions on this page have no answer.',
  required: 'Please answer this question to continue.',
  noAnswer: 'No answer',
  continue: 'Continue',
  back: 'Back',
}

function pageView(components: SurveyComponent[], over: Partial<Extract<SurveyRunView, { step: 'page' }>> = {}): SurveyRunView {
  return {
    step: 'page',
    token: 'run1',
    page: { id: 'p1', title: 'About you', kind: 'questions', components },
    answers: {},
    canGoBack: false,
    texts: TEXTS,
    showNoAnswer: true,
    progress: null,
    ...over,
  }
}

function q<T extends SurveyComponent['type']>(type: T, id: string, over: Record<string, unknown> = {}) {
  return { ...newComponent(type, id), ...over } as SurveyComponent
}

function renderAt(path = '/s/run1') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/s/:token" element={<SurveyRunPage />} />
        <Route path="/join/:token" element={<p>Join page</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

const sent = () => api.submitSurveyPage.mock.calls[api.submitSurveyPage.mock.calls.length - 1]

beforeEach(() => {
  for (const f of Object.values(api)) if (typeof f === 'function' && 'mockReset' in f) f.mockReset()
})

describe('SurveyRunPage', () => {
  it('renders every component type and sends the right answer shapes', async () => {
    api.getSurveyRun.mockResolvedValue(
      pageView([
        q('text', 'intro', { body: 'Hello **there**' }),
        q('image', 'img', { imageId: 'i1', alt: 'A photo', caption: 'The caption' }),
        q('single_choice', 'sc', { question: 'Pick one', options: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }] }),
        q('multiple_choice', 'mc', { question: 'Pick some', options: [{ id: 'x', label: 'Ex' }, { id: 'y', label: 'Why' }] }),
        q('matrix', 'm', {
          question: 'How much do you agree?',
          rows: [{ id: 'r1', label: 'I wait' }, { id: 'r2', label: 'It feels natural' }],
          points: 5,
          pointLabels: ['Strongly disagree', '', '', '', 'Strongly agree'],
        }),
        q('free_text', 'ft', { question: 'What would you change?' }),
        q('number', 'num', { question: 'Your age', integer: true }),
        q('slider', 'sl', { question: 'How natural?', minLabel: 'Not at all', maxLabel: 'Completely' }),
        q('slider', 'sl2', { question: 'How fast?', minLabel: 'Slow', maxLabel: 'Fast' }),
      ]),
    )
    api.submitSurveyPage.mockResolvedValue({ ok: true, view: { step: 'finished', token: 'run1', outcome: 'completed' } })
    renderAt()

    expect(await screen.findByText('there')).toBeTruthy()
    const img = screen.getByAltText('A photo') as HTMLImageElement
    expect(img.src).toBe('http://api.test/survey-images/i1')
    expect(screen.getByText('The caption')).toBeTruthy()
    // Nothing pre-selected, no slider handle, no error before Continue.
    expect((screen.getByLabelText('Alpha') as HTMLInputElement).checked).toBe(false)
    expect(screen.queryByTestId('slider-handle')).toBeNull()
    expect(screen.getAllByText('tap or drag to answer')).toHaveLength(2)
    expect(screen.queryByRole('alert')).toBeNull()
    // End labels on every matrix row.
    expect(screen.getAllByText('Strongly disagree')).toHaveLength(2)
    expect(screen.getAllByText('Strongly agree')).toHaveLength(2)

    fireEvent.click(screen.getByLabelText('Beta'))
    fireEvent.click(screen.getByLabelText('Why'))
    fireEvent.click(screen.getByLabelText('Ex'))
    const row1 = screen.getByRole('radiogroup', { name: 'I wait' })
    fireEvent.click(within(row1).getByRole('radio', { name: '4' }))
    fireEvent.click(screen.getByRole('radio', { name: 'No answer: It feels natural' }))
    fireEvent.change(screen.getByLabelText('What would you change?'), { target: { value: 'Less talking' } })
    fireEvent.change(screen.getByLabelText('Your age'), { target: { value: '42' } })
    // The first slider is tapped near its far end; the second stays untouched.
    const slider = screen.getByRole('slider', { name: 'How natural?' })
    slider.getBoundingClientRect = () => ({ left: 0, width: 200, top: 0, height: 40, right: 200, bottom: 40, x: 0, y: 0, toJSON() {} })
    fireEvent.pointerDown(slider, { clientX: 150, pointerId: 1 })
    expect(screen.getByTestId('slider-handle')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(api.submitSurveyPage).toHaveBeenCalled())
    const [token, pageId, answers, acknowledged] = sent()
    expect(token).toBe('run1')
    expect(pageId).toBe('p1')
    expect(acknowledged).toBe(false)
    expect(answers).toEqual({
      sc: 'b',
      mc: ['x', 'y'],
      'm.r1': 3,
      'm.r2': '__no_answer__',
      ft: 'Less talking',
      num: 42,
      sl: 75,
    })
    expect(answers).not.toHaveProperty('sl2')
    expect(await screen.findByText('Thank you!')).toBeTruthy()
  })

  it('offers "No answer" only for questions that are not required', async () => {
    api.getSurveyRun.mockResolvedValue(
      pageView([
        q('single_choice', 'opt', { question: 'Optional one', options: [{ id: 'a', label: 'A' }] }),
        q('single_choice', 'req', { question: 'Required one', answer: 'required', options: [{ id: 'b', label: 'B' }] }),
      ]),
    )
    api.submitSurveyPage.mockResolvedValue({ ok: true, view: { step: 'finished', token: 'run1', outcome: 'completed' } })
    renderAt()
    await screen.findByText('Optional one')
    expect(screen.getAllByLabelText('No answer')).toHaveLength(1)
    fireEvent.click(screen.getByLabelText('No answer'))
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(api.submitSurveyPage).toHaveBeenCalled())
    expect(sent()[2]).toEqual({ opt: '__no_answer__' })
  })

  it('shows no error before Continue and the server errors after', async () => {
    api.getSurveyRun.mockResolvedValue(
      pageView([q('free_text', 'ft', { question: 'Tell us', answer: 'required' })]),
    )
    api.submitSurveyPage.mockResolvedValue({ ok: false, errors: { ft: 'required' }, reminders: [] })
    renderAt()
    await screen.findByText('Tell us')
    expect(screen.queryByText(TEXTS.required)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText(TEXTS.required)).toBeTruthy()
    expect(sent()[2]).toEqual({})
  })

  it('shows the reminder once, then Continue again sends acknowledged', async () => {
    api.getSurveyRun.mockResolvedValue(pageView([q('free_text', 'ft', { question: 'Tell us', answer: 'reminder' })]))
    api.submitSurveyPage
      .mockResolvedValueOnce({ ok: false, errors: {}, reminders: ['ft'] })
      .mockResolvedValueOnce({ ok: true, view: { step: 'finished', token: 'run1', outcome: 'completed' } })
    renderAt()
    await screen.findByText('Tell us')
    expect(screen.queryByText(TEXTS.reminder)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText(TEXTS.reminder)).toBeTruthy()
    expect(api.submitSurveyPage.mock.calls[0][3]).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(api.submitSurveyPage).toHaveBeenCalledTimes(2))
    expect(api.submitSurveyPage.mock.calls[1][3]).toBe(true)
  })

  it('shows Back only when the server allows it', async () => {
    api.getSurveyRun.mockResolvedValue(pageView([q('text', 't', { body: 'Hi' })], { canGoBack: false }))
    const { unmount } = renderAt()
    await screen.findByText('Hi')
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
    unmount()

    api.getSurveyRun.mockResolvedValue(pageView([q('text', 't', { body: 'Hi' })], { canGoBack: true }))
    api.surveyRunBack.mockResolvedValue(pageView([q('text', 't0', { body: 'Earlier page' })], { page: { id: 'p0', title: '', kind: 'questions', components: [q('text', 't0', { body: 'Earlier page' })] } }))
    renderAt()
    await screen.findByText('Hi')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByText('Earlier page')).toBeTruthy()
    expect(api.surveyRunBack).toHaveBeenCalledWith('run1')
  })

  it('declining consent asks first, then sends consent false', async () => {
    api.getSurveyRun.mockResolvedValue(
      pageView([q('consent', 'c', { text: 'Your answers are stored.', checkboxLabel: 'I agree to take part.' })]),
    )
    api.submitSurveyPage.mockResolvedValue({ ok: true, view: { step: 'finished', token: 'run1', outcome: 'declined_consent' } })
    renderAt()
    await screen.findByText('Your answers are stored.')
    expect((screen.getByLabelText('I agree to take part.') as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: "I don't agree" }))
    expect(api.submitSurveyPage).not.toHaveBeenCalled()
    const confirm = screen.getByRole('group', { name: 'Confirm not taking part' })
    fireEvent.click(within(confirm).getByRole('button', { name: "I don't agree" }))
    await waitFor(() => expect(api.submitSurveyPage).toHaveBeenCalled())
    expect(sent()[2]).toEqual({ c: false })
    expect(await screen.findByText('You chose not to take part. You can close this page.')).toBeTruthy()
  })

  it('sends consent true when the box is ticked', async () => {
    api.getSurveyRun.mockResolvedValue(pageView([q('consent', 'c', { text: 'Info', checkboxLabel: 'I agree.' })]))
    api.submitSurveyPage.mockResolvedValue({ ok: true, view: { step: 'finished', token: 'run1', outcome: 'completed' } })
    renderAt()
    fireEvent.click(await screen.findByLabelText('I agree.'))
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(api.submitSurveyPage).toHaveBeenCalled())
    expect(sent()[2]).toEqual({ c: true })
  })

  it('renders a full-text page as Markdown', async () => {
    api.getSurveyRun.mockResolvedValue(
      pageView([], { page: { id: 'p2', title: 'How it works', kind: 'fulltext', components: [], body: '- One\n- Two' } }),
    )
    renderAt()
    expect(await screen.findByText('How it works')).toBeTruthy()
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
  })

  it('starts the conversation for an invited participant and goes to the join link', async () => {
    api.getSurveyRun.mockResolvedValue({ step: 'session', token: 'run1', title: 'Conversation', intro: 'You will talk to **STELLA**.', sessionId: null, joinPath: '/join/inv1', publicToken: null })
    api.startSurveySession.mockResolvedValue({ step: 'session', token: 'run1', sessionId: 's1', joinPath: '/join/inv1', publicToken: null })
    renderAt()
    expect(await screen.findByText('STELLA')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Start the conversation' }))
    expect(await screen.findByText('Join page')).toBeTruthy()
  })

  it('for a public run, waits for the join to finish, then goes to the invitation', async () => {
    api.getSurveyRun.mockResolvedValue({ step: 'session', token: 'run1', title: 'Conversation', intro: '', sessionId: null, joinPath: null, publicToken: 'pub1' })
    api.startSurveySession.mockResolvedValue({ step: 'session', token: 'run1', sessionId: 's9', joinPath: null, publicToken: 'pub1' })
    api.getJoinProgress
      .mockResolvedValueOnce({ step: 2, totalSteps: 5, status: 'in_progress', message: 'Starting the agent' })
      .mockResolvedValueOnce({ step: 5, totalSteps: 5, status: 'complete', message: 'Ready', invitationToken: 'inv9' })
    renderAt()
    fireEvent.click(await screen.findByRole('button', { name: 'Start the conversation' }))
    expect(await screen.findByText('Join page', {}, { timeout: 3000 })).toBeTruthy()
    expect(api.getJoinProgress).toHaveBeenCalledWith('pub1', 's9')
  })
})

describe('a condition on an answer on the same page', () => {
  it('shows the question once the answer it depends on is given', async () => {
    const used = q('single_choice', 'used', { question: 'Used one?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] })
    const which = q('free_text', 'which', {
      question: 'Which one?',
      condition: { match: 'all', rules: [{ questionId: 'used', op: 'equals', value: 'yes' }] },
      liveCondition: true,
    })
    api.getSurveyRun.mockResolvedValue(pageView([used, which]))
    renderAt()
    await screen.findByText('Used one?')
    expect(screen.queryByText('Which one?')).toBeNull()
    fireEvent.click(screen.getByLabelText('Yes'))
    expect(await screen.findByText('Which one?')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('No'))
    await waitFor(() => expect(screen.queryByText('Which one?')).toBeNull())
  })

  it('uses the earlier answers the server sends with it', async () => {
    const age = q('number', 'age', { question: 'Age?' })
    const why = q('free_text', 'why', {
      question: 'Why?',
      condition: { match: 'all', rules: [{ questionId: 'consent', op: 'equals', value: 'true' }, { questionId: 'age', op: 'answered' }] },
      liveCondition: true,
    })
    api.getSurveyRun.mockResolvedValue(pageView([age, why], { conditionAnswers: { consent: true } }))
    renderAt()
    await screen.findByText('Age?')
    expect(screen.queryByText('Why?')).toBeNull()
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '30' } })
    expect(await screen.findByText('Why?')).toBeTruthy()
  })
})

describe('coming back to a conversation that was started', () => {
  const sessionView = (over: Record<string, unknown>): SurveyRunView => ({
    step: 'session', token: 'run1', title: 'Conversation', intro: '', sessionId: 's1',
    started: true, allowResume: true, joinPath: '/join/inv1', publicToken: null, ...over,
  } as SurveyRunView)

  it('when the survey allows it, offers to return or to continue without it', async () => {
    api.getSurveyRun.mockResolvedValue(sessionView({}))
    api.endSurveySession.mockResolvedValue({ step: 'finished', token: 'run1', outcome: 'completed' })
    renderAt()
    fireEvent.click(await screen.findByRole('button', { name: 'Return to the conversation' }))
    expect(await screen.findByText('Join page')).toBeTruthy()
  })

  it('continue without it reports left', async () => {
    api.getSurveyRun.mockResolvedValue(sessionView({}))
    api.endSurveySession.mockResolvedValue(pageView([q('free_text', 'why', { question: 'Why?' })]))
    renderAt()
    fireEvent.click(await screen.findByRole('button', { name: 'Continue without it' }))
    expect(await screen.findByText('Why?')).toBeTruthy()
    expect(api.endSurveySession).toHaveBeenCalledWith('run1', 'left')
  })

  it('when the survey does not allow it, moves on as connection lost', async () => {
    api.getSurveyRun.mockResolvedValue(sessionView({ allowResume: false }))
    api.endSurveySession.mockResolvedValue(pageView([q('free_text', 'why', { question: 'Why?' })]))
    renderAt()
    expect(await screen.findByText('Why?')).toBeTruthy()
    expect(api.endSurveySession).toHaveBeenCalledWith('run1', 'connection_lost')
    expect(screen.queryByRole('button', { name: 'Return to the conversation' })).toBeNull()
  })
})

describe('the end page with a panel (#1187)', () => {
  const finished = (over: Record<string, unknown>) => ({ step: 'finished', token: 'run1', outcome: 'completed', ...over })

  it('redirects to the outcome URL after a short pause, with a link if it does not', async () => {
    const assign = vi.fn()
    const original = window.location
    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, assign } })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      api.getSurveyRun.mockResolvedValue(finished({ redirectUrl: 'https://app.prolific.com/submissions/complete?cc=C1' }))
      renderAt()
      await screen.findByText('You have finished. Taking you back…')
      expect(screen.getByRole('link', { name: 'Continue' }).getAttribute('href')).toBe('https://app.prolific.com/submissions/complete?cc=C1')
      expect(assign).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1600)
      expect(assign).toHaveBeenCalledWith('https://app.prolific.com/submissions/complete?cc=C1')
    } finally {
      vi.useRealTimers()
      Object.defineProperty(window, 'location', { configurable: true, value: original })
    }
  })

  it('shows the code and waits for the participant when there is one to copy', async () => {
    const assign = vi.fn()
    const original = window.location
    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, assign } })
    try {
      api.getSurveyRun.mockResolvedValue(finished({ outcome: 'screened_out', redirectUrl: 'https://panel.example/r', participantCode: 's-ABCD2345' }))
      renderAt()
      expect((await screen.findByTestId('participant-code')).textContent).toBe('s-ABCD2345')
      expect(screen.getByRole('link', { name: 'Continue' }).getAttribute('href')).toBe('https://panel.example/r')
      await new Promise((r) => setTimeout(r, 1700))
      expect(assign).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original })
    }
  })

  it('without a redirect the thank-you page stays as before', async () => {
    api.getSurveyRun.mockResolvedValue(finished({ redirectUrl: null, participantCode: null }))
    renderAt()
    expect(await screen.findByText('You have finished. You can close this page.')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Continue' })).toBeNull()
  })
})
