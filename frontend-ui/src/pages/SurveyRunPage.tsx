/**
 * A participant going through a survey around a STELLA session (#1185), at
 * /s/:token. No login: the run token is the participant's credential. The
 * server decides every step (RunView); this page shows it and sends answers.
 *
 * Neutral by rule (#1184): no progress bar or page count, nothing
 * pre-selected, no error before Continue is pressed.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { AlertCircle, Loader2 } from 'lucide-react'
import { apiClient } from '../services/ApiClient'
import type {
  SurveyAnswerProblem,
  SurveyAnswerValue,
  SurveyAnswers,
  SurveyRunView,
} from '../lib/api-types'
import { OnboardingLayout, OnboardingCard } from '../components/onboarding'
import SurveyMarkdown from '../components/survey/SurveyMarkdown'
import { DoneMark, SurveyComponentView } from '../components/survey/SurveyQuestions'
import { evaluateCondition } from '../components/survey/surveyCondition'

type PageView = Extract<SurveyRunView, { step: 'page' }>
type SessionView = Extract<SurveyRunView, { step: 'session' }>
type FinishedView = Extract<SurveyRunView, { step: 'finished' }>

const POLL_INTERVAL_MS = 500
/** About two minutes of failed polls before the participant is told. */
const MAX_POLL_FAILURES = 120

const primaryButton =
  'flex-1 py-3 px-6 rounded-xl font-medium text-white bg-neutral-900 hover:bg-neutral-800 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-100 transition-colors disabled:opacity-60 flex items-center justify-center gap-2'
const secondaryButton =
  'py-3 px-5 rounded-xl font-medium border border-border dark:border-border-dark bg-white dark:bg-surface-dark-secondary text-content dark:text-content-inverse hover:bg-surface-secondary dark:hover:bg-surface-dark-tertiary transition-colors disabled:opacity-60'
const muted = 'text-content-secondary dark:text-content-inverse-secondary'

function messageOf(err: unknown, fallback: string): string {
  const m = (err as { message?: unknown } | null)?.message
  if (Array.isArray(m)) return m.join(' ')
  return typeof m === 'string' && m ? m : fallback
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <OnboardingLayout>
      <div className="w-full max-w-xl">
        <OnboardingCard contentClassName="p-6 sm:p-8">{children}</OnboardingCard>
      </div>
    </OnboardingLayout>
  )
}

export default function SurveyRunPage() {
  const { token } = useParams<{ token: string }>()
  const [view, setView] = useState<SurveyRunView | null>(null)
  const [error, setError] = useState<string | null>(null)

  const showLoaded = useCallback((p: Promise<SurveyRunView>) => {
    return p.then(
      (v) => {
        setView(v)
        setError(null)
      },
      (err) => {
        const status = (err as { statusCode?: number } | null)?.statusCode
        setError(status === 404 ? 'This survey link is not valid.' : messageOf(err, 'The survey could not be loaded.'))
      },
    )
  }, [])
  const load = useCallback(async () => {
    if (token) await showLoaded(apiClient.getSurveyRun(token))
  }, [token, showLoaded])

  useEffect(() => {
    if (token) void showLoaded(apiClient.getSurveyRun(token))
  }, [token, showLoaded])

  const shownError = token ? error : 'This survey link is not valid.'
  if (shownError) {
    return (
      <Shell>
        <div className="flex flex-col items-center text-center">
          <div className="w-12 h-12 rounded-full bg-red-100 dark:bg-red-500/10 flex items-center justify-center mb-4">
            <AlertCircle className="w-6 h-6 text-red-600 dark:text-red-400" />
          </div>
          <p className={`text-sm ${muted}`}>{shownError}</p>
        </div>
      </Shell>
    )
  }
  if (!view) {
    return (
      <OnboardingLayout>
        <Loader2 aria-label="Loading" className="w-8 h-8 animate-spin text-neutral-400" />
      </OnboardingLayout>
    )
  }
  if (view.step === 'page') {
    return <SurveyPageStep key={`${view.page.id}:${JSON.stringify(view.answers)}`} view={view} onView={setView} onReload={load} />
  }
  if (view.step === 'session') return <SessionStep view={view} onView={setView} />
  return <FinishedStep view={view} />
}

// ─── A page of the survey ─────────────────────────────────────────────────

function SurveyPageStep({
  view,
  onView,
  onReload,
}: {
  view: PageView
  onView: (v: SurveyRunView) => void
  onReload: () => Promise<void>
}) {
  const { page, texts } = view
  const [answers, setAnswers] = useState<SurveyAnswers>(view.answers ?? {})
  // Only ever the server's answer to a Continue: nothing shows before.
  const [errors, setErrors] = useState<Record<string, SurveyAnswerProblem>>({})
  const [reminded, setReminded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  useEffect(() => {
    window.scrollTo?.(0, 0)
  }, [])

  const setAnswer = useCallback((key: string, value: SurveyAnswerValue | undefined) => {
    setAnswers((prev) => {
      const next = { ...prev }
      if (value === undefined) delete next[key]
      else next[key] = value
      return next
    })
    // A changed answer takes its error with it.
    setErrors((prev) => {
      if (!(key in prev)) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }, [])

  const submit = async (sent: SurveyAnswers, acknowledged: boolean) => {
    setBusy(true)
    setFailure(null)
    try {
      const result = await apiClient.submitSurveyPage(view.token, page.id, sent, acknowledged)
      if (result.ok) {
        onView(result.view)
        return
      }
      setErrors(result.errors ?? {})
      setReminded(Object.keys(result.errors ?? {}).length === 0 && (result.reminders ?? []).length > 0)
    } catch (err) {
      if ((err as { statusCode?: number } | null)?.statusCode === 409) {
        await onReload()
        return
      }
      setFailure(messageOf(err, 'Your answers could not be sent. Please try again.'))
    } finally {
      setBusy(false)
    }
  }

  const back = async () => {
    setBusy(true)
    setFailure(null)
    try {
      onView(await apiClient.surveyRunBack(view.token))
    } catch (err) {
      if ((err as { statusCode?: number } | null)?.statusCode === 409) await onReload()
      else setFailure(messageOf(err, 'Something went wrong. Please try again.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Shell>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          // After the reminder was shown once, Continue again goes on.
          void submit(answers, reminded)
        }}
        noValidate
      >
        {page.title && (
          <h1 className="text-xl font-medium text-content dark:text-content-inverse mb-4">{page.title}</h1>
        )}
        {page.kind === 'fulltext' ? (
          <SurveyMarkdown text={page.body ?? ''} className="text-content dark:text-content-inverse" />
        ) : (
          <div className="space-y-8">
            {page.components
              // Components whose condition depends on this page show and hide as the participant answers.
              .filter((c) => !(c as { liveCondition?: boolean }).liveCondition || evaluateCondition(c.condition, { ...view.conditionAnswers, ...answers }))
              .map((c) => (
              <SurveyComponentView
                key={c.id}
                component={c}
                answers={answers}
                setAnswer={setAnswer}
                errors={errors}
                texts={texts}
                showNoAnswer={view.showNoAnswer}
                onDeclineConsent={(id) => void submit({ ...answers, [id]: false }, false)}
              />
            ))}
          </div>
        )}

        {reminded && (
          <p role="status" className="mt-6 rounded-xl px-4 py-3 text-sm bg-amber-50 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            {texts.reminder}
          </p>
        )}
        {failure && (
          <p role="alert" className="mt-6 text-sm text-red-600 dark:text-red-400">
            {failure}
          </p>
        )}

        <div className="mt-8 flex gap-3">
          {view.canGoBack && (
            <button type="button" className={secondaryButton} onClick={() => void back()} disabled={busy}>
              {texts.back}
            </button>
          )}
          <button type="submit" className={primaryButton} disabled={busy}>
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            {texts.continue}
          </button>
        </div>
      </form>
    </Shell>
  )
}

// ─── The conversation ─────────────────────────────────────────────────────

function SessionStep({ view, onView }: { view: SessionView; onView: (v: SurveyRunView) => void }) {
  const navigate = useNavigate()
  const [phase, setPhase] = useState<'ready' | 'starting' | 'joining'>('ready')
  const [progress, setProgress] = useState<{ message: string } | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const polling = useRef(false)

  useEffect(() => () => {
    polling.current = false
  }, [])

  const pollPublicJoin = (publicToken: string, sessionId: string) => {
    polling.current = true
    let failures = 0
    const poll = async () => {
      if (!polling.current) return
      try {
        const status = await apiClient.getJoinProgress(publicToken, sessionId)
        failures = 0
        setProgress({ message: status.message })
        if (status.status === 'complete' && status.invitationToken) {
          polling.current = false
          navigate(`/join/${status.invitationToken}`, { replace: true })
          return
        }
        if (status.status === 'failed') {
          polling.current = false
          setFailure(status.error || 'The conversation could not be started. Please try again.')
          setPhase('ready')
          return
        }
        setTimeout(poll, POLL_INTERVAL_MS)
      } catch {
        // Transient network trouble: keep trying for a while, more slowly.
        if (++failures >= MAX_POLL_FAILURES) {
          polling.current = false
          setFailure('The conversation could not be started. Please try again.')
          setPhase('ready')
          return
        }
        setTimeout(poll, POLL_INTERVAL_MS * 2)
      }
    }
    void poll()
  }

  const start = async () => {
    setFailure(null)
    setPhase('starting')
    try {
      const next = await apiClient.startSurveySession(view.token)
      if (next.step !== 'session') {
        onView(next)
        return
      }
      if (next.joinPath) {
        navigate(next.joinPath, { replace: true })
        return
      }
      if (next.publicToken && next.sessionId) {
        setPhase('joining')
        pollPublicJoin(next.publicToken, next.sessionId)
        return
      }
      throw new Error('The conversation could not be started. Please try again.')
    } catch (err) {
      setFailure(messageOf(err, 'The conversation could not be started. Please try again.'))
      setPhase('ready')
    }
  }

  // Back from a conversation that was started (#1185): the tab was closed,
  // the connection was lost, or the page reloaded while it was starting.
  const [moving, setMoving] = useState(false)
  const moveOn = useCallback(
    async (ending: 'connection_lost' | 'left') => {
      setMoving(true)
      setFailure(null)
      try {
        onView(await apiClient.endSurveySession(view.token, ending))
      } catch (err) {
        setFailure(messageOf(err, 'Something went wrong. Please try again.'))
        setMoving(false)
      }
    },
    [onView, view.token],
  )
  const resumeChecked = useRef(false)
  useEffect(() => {
    if (!view.started || resumeChecked.current) return
    resumeChecked.current = true
    if (!view.joinPath && view.publicToken && view.sessionId) {
      // Still starting: keep following it.
      setPhase('joining')
      pollPublicJoin(view.publicToken, view.sessionId)
    } else if (!view.allowResume) {
      // The survey doesn't allow going back into it: move on.
      void moveOn('connection_lost')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.started])

  if (phase === 'joining') {
    return (
      <Shell>
        <div className="flex flex-col items-center text-center py-6" role="status">
          <Loader2 className="w-8 h-8 animate-spin text-neutral-400 mb-4" />
          <p className="text-lg font-medium text-content dark:text-content-inverse">{progress?.message || 'Getting ready…'}</p>
          <p className={`text-sm mt-1 ${muted}`}>This can take a moment.</p>
        </div>
      </Shell>
    )
  }

  if (view.started && view.joinPath) {
    if (!view.allowResume || moving) {
      return (
        <Shell>
          <div className="flex flex-col items-center text-center py-6" role="status">
            {failure ? (
              <p role="alert" className="text-sm text-red-600 dark:text-red-400">{failure}</p>
            ) : (
              <Loader2 className="w-8 h-8 animate-spin text-neutral-400" />
            )}
          </div>
        </Shell>
      )
    }
    return (
      <Shell>
        <h1 className="text-xl font-medium text-content dark:text-content-inverse mb-4">The conversation was interrupted</h1>
        <p className={muted}>You can go back into it, or continue without it.</p>
        {failure && (
          <p role="alert" className="mt-6 text-sm text-red-600 dark:text-red-400">
            {failure}
          </p>
        )}
        <div className="mt-8 flex flex-col gap-3">
          <button type="button" className={primaryButton} onClick={() => navigate(view.joinPath!, { replace: true })}>
            Return to the conversation
          </button>
          <button
            type="button"
            className={`text-sm underline underline-offset-2 ${muted}`}
            onClick={() => void moveOn('left')}
          >
            Continue without it
          </button>
        </div>
      </Shell>
    )
  }

  return (
    <Shell>
      <h1 className="text-xl font-medium text-content dark:text-content-inverse mb-4">{view.title || 'The conversation'}</h1>
      {view.intro?.trim() ? (
        <SurveyMarkdown text={view.intro} className="text-content dark:text-content-inverse" />
      ) : (
        <p className={muted}>When you are ready, start the conversation.</p>
      )}
      {failure && (
        <p role="alert" className="mt-6 text-sm text-red-600 dark:text-red-400">
          {failure}
        </p>
      )}
      <div className="mt-8 flex">
        <button type="button" className={primaryButton} onClick={() => void start()} disabled={phase === 'starting'}>
          {phase === 'starting' && <Loader2 className="w-4 h-4 animate-spin" />}
          Start the conversation
        </button>
      </div>
    </Shell>
  )
}

// ─── The end ──────────────────────────────────────────────────────────────

/** How long the end page stays before the redirect, so the participant sees it (and any code). */
export const REDIRECT_DELAY_MS = 1500

function FinishedStep({ view }: { view: FinishedView }) {
  const redirectUrl = view.redirectUrl ?? null
  const code = view.participantCode ?? null
  useEffect(() => {
    // With a code to copy, the participant goes on by the link themself.
    if (!redirectUrl || code) return
    const t = window.setTimeout(() => window.location.assign(redirectUrl), REDIRECT_DELAY_MS)
    return () => window.clearTimeout(t)
  }, [redirectUrl, code])

  const codeBlock = code && (
    <div className="mt-4">
      <p className={`text-body-sm ${muted}`}>Your participant code</p>
      <p className="mt-1 font-mono text-lg tracking-wider text-content dark:text-content-inverse select-all" data-testid="participant-code">
        {code}
      </p>
    </div>
  )
  const onward = redirectUrl && (
    <p className={`mt-4 text-body-sm ${muted}`}>
      {code ? null : 'Not redirected? '}
      <a href={redirectUrl} className="underline">
        Continue
      </a>
    </p>
  )

  if (view.outcome === 'declined_consent') {
    return (
      <Shell>
        <div className="text-center py-4">
          <p className="text-content dark:text-content-inverse">
            {redirectUrl && !code ? 'You chose not to take part. Taking you back…' : 'You chose not to take part. You can close this page.'}
          </p>
          {codeBlock}
          {onward}
        </div>
      </Shell>
    )
  }
  return (
    <Shell>
      <div className="flex flex-col items-center text-center py-4">
        <DoneMark />
        <h1 className="text-xl font-medium text-content dark:text-content-inverse mb-2">Thank you!</h1>
        <p className={muted}>
          {redirectUrl && !code ? 'You have finished. Taking you back…' : redirectUrl ? 'You have finished.' : 'You have finished. You can close this page.'}
        </p>
        {codeBlock}
        {onward}
      </div>
    </Shell>
  )
}
