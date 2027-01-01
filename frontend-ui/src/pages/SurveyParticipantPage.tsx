/**
 * One participant in a survey's results (#1188, mockup 10): their journey,
 * their answers by page as they saw them, and their conversation beside it
 * with the session's numbers. Previous and Next walk the results list.
 */
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { apiClient } from '../services/ApiClient'
import { useThemeStore } from '../store/themeStore'
import ProfileButton from '../components/layout/ProfileButton'
import ConfirmDialog from '../components/modals/ConfirmDialog'
import { useToastStore } from '../store/toastStore'
import { OUTCOME_BADGES, clock, endingLabel, outcomeLabel } from '../components/survey-results/resultsLabels'
import type { SessionAnalyticsResponse, SurveyJourneyStep, SurveyParticipantDetail } from '../lib/api-types'

/** The first and last three lines stay; the middle folds away. */
const FOLD_AFTER = 6

function stepColour(s: SurveyJourneyStep, isDark: boolean): string {
  if (s.kind === 'session_started') return 'bg-violet-500'
  if (s.kind === 'session_ended') return s.ending === 'completed' || s.ending === 'time_limit' ? 'bg-violet-500' : 'bg-red-500'
  if (s.kind === 'declined_consent') return 'bg-amber-500'
  return isDark ? 'bg-zinc-200' : 'bg-zinc-900'
}

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })

/** Keyed by participant, so moving to the next one starts from a clean page. */
export default function SurveyParticipantPage() {
  const { runId = '' } = useParams()
  return <ParticipantRecord key={runId} />
}

function ParticipantRecord() {
  const { projectId = '', runId = '' } = useParams()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const isDark = useThemeStore((s) => s.resolvedTheme) === 'dark'
  const muted = isDark ? 'text-content-inverse-secondary' : 'text-content-secondary'
  const faint = isDark ? 'text-content-inverse-tertiary' : 'text-content-tertiary'
  const strong = isDark ? 'text-content-inverse' : 'text-content'
  const rowBorder = isDark ? 'border-border-dark' : 'border-border'

  const survey = params.get('survey') ?? undefined
  const backTo = `/project/${projectId}/results${survey ? `?survey=${survey}` : ''}`
  const [p, setP] = useState<SurveyParticipantDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [order, setOrder] = useState<string[]>([])
  const [analytics, setAnalytics] = useState<SessionAnalyticsResponse | null>(null)
  const [unfolded, setUnfolded] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const { addToast } = useToastStore()

  const remove = async () => {
    setConfirmDelete(false)
    setDeleting(true)
    try {
      const r = await apiClient.deleteSurveyParticipant(projectId, runId)
      addToast({ message: r.sessionKept ?? 'Participant deleted', type: 'success' })
      navigate(backTo)
    } catch (err) {
      setDeleting(false)
      addToast({ message: err instanceof Error ? err.message : 'Could not delete this participant', type: 'error' })
    }
  }

  useEffect(() => {
    let alive = true
    apiClient.getSurveyParticipant(projectId, runId).then(
      (d) => {
        if (!alive) return
        setP(d)
        if (d.sessionId) apiClient.getSessionAnalytics(projectId, d.sessionId).then((a) => alive && setAnalytics(a), () => {})
      },
      (err) => alive && setError(err instanceof Error ? err.message : 'Could not load this participant'),
    )
    return () => {
      alive = false
    }
  }, [projectId, runId])

  useEffect(() => {
    apiClient.getSurveyResults(projectId, { surveyId: survey }).then((r) => setOrder(r.participants.map((x) => x.id)), () => {})
  }, [projectId, survey])

  const at = order.indexOf(runId)
  const go = (id: string | undefined) => id && navigate(`/project/${projectId}/results/${id}${survey ? `?survey=${survey}` : ''}`)

  const header = (
    <header className={`sticky top-0 z-40 border-b backdrop-blur-sm ${isDark ? 'bg-surface-dark/95 border-border-dark' : 'bg-white/95 border-border'}`}>
      <div className="max-w-6xl mx-auto px-6 py-3 flex items-center justify-between">
        <Link to={backTo} className={`text-body-sm ${muted}`}>
          ‹ Survey results
        </Link>
        <ProfileButton />
      </div>
    </header>
  )

  if (error || !p) {
    return (
      <div className={`min-h-screen ${isDark ? 'bg-surface-dark' : 'bg-surface-secondary'}`}>
        {header}
        <main className="max-w-6xl mx-auto px-6 py-8">
          <p className={`text-body ${muted}`}>{error ?? 'Loading…'}</p>
        </main>
      </div>
    )
  }

  const outcomeKey = p.status === 'FINISHED' ? p.outcome ?? 'completed' : p.status === 'IN_SESSION' ? 'in_session' : 'in_progress'
  const badge = [outcomeLabel(outcomeKey), p.sessionEnding && p.sessionEnding !== 'completed' ? endingLabel(p.sessionEnding).toLowerCase() : '']
    .filter(Boolean)
    .join(' · ')
  const facts = [
    p.invitedAs && `invited as ${p.invitedAs}`,
    ...Object.entries(p.params ?? {}).map(([k, v]) => `${k} ${v}`),
    p.participantCode && `code ${p.participantCode}`,
    p.deviceType && p.deviceType !== 'unknown' && `on a ${p.deviceType}`,
    `started ${new Date(p.startedAt).toLocaleString()}`,
    `survey version ${p.surveyVersion}`,
  ].filter(Boolean)

  const started = p.journey.find((s) => s.kind === 'session_started')
  const ended = [...p.journey].reverse().find((s) => s.kind === 'session_ended')
  const sinceStart = (iso: string) => (started ? clock((new Date(iso).getTime() - new Date(started.at).getTime()) / 1000) : '')
  const lines = p.session?.transcript ?? []
  const folded = !unfolded && lines.length > FOLD_AFTER
  const shown = folded ? [...lines.slice(0, 3), null, ...lines.slice(-3)] : lines
  const ttfr = analytics?.summary?.ttfr?.avg_ms
  const plan = analytics?.summary?.planCompletion

  return (
    <div className={`min-h-screen ${isDark ? 'bg-surface-dark' : 'bg-surface-secondary'}`}>
      {header}
      <main className="max-w-6xl mx-auto px-6 py-8">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
          <div>
            <h1 className={`text-heading-lg font-mono flex items-center gap-3 ${strong}`}>
              {p.label}
              <span className={`${OUTCOME_BADGES[outcomeKey] ?? 'badge-neutral'} font-sans`}>{badge}</span>
            </h1>
            <p className={`text-body-sm mt-1 ${muted}`}>{facts.join(' · ')}</p>
          </div>
          <div className="flex gap-2">
            <button type="button" className="btn-ghost" disabled={at <= 0} onClick={() => go(order[at - 1])}>
              ‹ Previous
            </button>
            <button type="button" className="btn-ghost" disabled={at < 0 || at >= order.length - 1} onClick={() => go(order[at + 1])}>
              Next ›
            </button>
            <button type="button" className="btn-ghost text-red-600" disabled={deleting} onClick={() => setConfirmDelete(true)}>
              {deleting ? 'Deleting…' : 'Delete'}
            </button>
          </div>
        </div>

        <ConfirmDialog
          isOpen={confirmDelete}
          title={`Delete ${p.label}?`}
          message={
            p.sessionId || p.invitedAs
              ? "This deletes their answers and journey, and their session with its transcript and invitation. If other participants share the session, it is kept. This can't be undone."
              : "This deletes their answers and journey. This can't be undone."
          }
          confirmText="Delete"
          confirmVariant="danger"
          onConfirm={remove}
          onCancel={() => setConfirmDelete(false)}
        />

        <section className="card p-5 mb-6" aria-label="Journey">
          <h2 className={`text-heading-sm font-semibold mb-4 ${strong}`}>Journey</h2>
          <ol className="flex overflow-x-auto pb-2">
            {p.journey.map((s, i) => (
              <li key={i} className="min-w-[7rem] flex-1">
                <div className="flex items-center">
                  <span className={`w-3 h-3 rounded-full flex-shrink-0 ${stepColour(s, isDark)}`} />
                  {i < p.journey.length - 1 && <span className={`h-0.5 flex-1 ${isDark ? 'bg-zinc-600' : 'bg-zinc-300'}`} />}
                </div>
                <p className={`text-body-sm mt-2 pr-2 ${s.kind === 'session_ended' && s.ending !== 'completed' && s.ending !== 'time_limit' ? 'text-red-500' : strong}`}>
                  {s.label}
                </p>
                <p className={`text-caption pr-2 ${faint}`}>
                  {time(s.at)}
                  {s.seconds !== null && s.kind === 'page' ? ` · ${clock(s.seconds)}` : ''}
                  {s.detail ? ` · ${s.detail}` : ''}
                </p>
              </li>
            ))}
          </ol>
        </section>

        <div className="grid md:grid-cols-2 gap-6">
          <section className="card p-5" aria-label="Answers">
            <h2 className={`text-heading-sm font-semibold mb-4 ${strong}`}>Answers</h2>
            {p.answers.length === 0 && <p className={`text-body-sm ${faint}`}>This survey has no questions.</p>}
            {p.answers.map((g, gi) => (
              <div key={g.pageId} className={gi ? `border-t pt-4 mt-4 ${rowBorder}` : ''}>
                <h3 className={`text-label uppercase tracking-wide mb-2 ${faint}`}>{g.title}</h3>
                {g.notShown ? (
                  <p className={`text-body-sm italic ${faint}`}>
                    {g.notShown === 'not_reached' ? 'Not reached yet.' : 'Not shown: not on this participant’s path.'}
                  </p>
                ) : g.items.length === 0 ? (
                  <p className={`text-body-sm italic ${faint}`}>{p.status === 'FINISHED' ? 'No answers on this page.' : 'No answers yet.'}</p>
                ) : (
                  <dl className="space-y-2">
                    {g.items.map((it) => (
                      <div key={it.componentId} className="flex justify-between gap-4 text-body-sm">
                        <dt className={muted}>{it.label}</dt>
                        <dd className={`text-right font-medium ${strong}`}>{it.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
            ))}
          </section>

          <section className="card p-5" aria-label="Session transcript">
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
              <h2 className={`text-heading-sm font-semibold ${strong}`}>Session transcript</h2>
              {p.session && (
                <span className={`text-caption flex gap-3 ${faint}`}>
                  {p.sessionSeconds !== null && <span>{clock(p.sessionSeconds)}</span>}
                  <span>{p.session.turns} turns</span>
                  {ttfr !== undefined && <span>avg response {(ttfr / 1000).toFixed(1)} s</span>}
                  <Link className="underline" to={`/session/${p.session.sessionId}`}>
                    Open session
                  </Link>
                </span>
              )}
            </div>
            {!p.session ? (
              <p className={`text-body-sm ${faint}`}>No session: this participant didn’t reach the conversation.</p>
            ) : (
              <>
                <ul className="space-y-3">
                  {lines.length === 0 && <li className={`text-body-sm ${faint}`}>Nothing was said.</li>}
                  {shown.map((l, i) =>
                    l === null ? (
                      <li key="fold" className="text-center">
                        <button type="button" className={`text-caption ${faint}`} onClick={() => setUnfolded(true)}>
                          ··· {lines.length - 6} more lines ···
                        </button>
                      </li>
                    ) : (
                      <li key={i} className={`flex gap-3 items-start ${l.speaker === 'participant' ? 'flex-row-reverse' : ''}`}>
                        <span className={`text-caption w-10 flex-shrink-0 pt-2 ${faint} ${l.speaker === 'participant' ? 'text-right' : ''}`}>{sinceStart(l.at)}</span>
                        <span
                          className={`rounded-2xl px-4 py-2 text-body-sm max-w-[80%] ${
                            l.speaker === 'participant'
                              ? isDark ? 'bg-zinc-100 text-zinc-900' : 'bg-zinc-900 text-white'
                              : isDark ? 'bg-white/10 text-content-inverse' : 'bg-black/5 text-content'
                          }`}
                        >
                          {l.text}
                        </span>
                      </li>
                    ),
                  )}
                </ul>
                {ended && ended.ending !== 'completed' && (
                  <p className="text-caption text-red-500 text-center mt-4">
                    {[p.sessionSeconds !== null ? clock(p.sessionSeconds) : '', ended.label.toLowerCase(), 'session ended'].filter(Boolean).join(' · ')}
                  </p>
                )}
                <dl className={`grid grid-cols-2 gap-4 border-t mt-5 pt-4 ${rowBorder}`}>
                  {plan && (
                    <div>
                      <dt className={`text-caption ${faint}`}>Plan progress</dt>
                      <dd className={`text-body ${strong}`}>
                        {Math.round(plan.avgCompletionRate * 100)}%{plan.completedPlans ? ' · reached the end' : ''}
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt className={`text-caption ${faint}`}>Agent errors</dt>
                    <dd className={`text-body ${strong}`}>{p.session.agentErrors}</dd>
                  </div>
                </dl>
              </>
            )}
          </section>
        </div>
      </main>
    </div>
  )
}
