/**
 * A project's survey results (#1188, mockup 09): where participants dropped
 * out, how their sessions ended and why, what they answered per question,
 * and the participant list, each opening one participant's record.
 */
import { useEffect, useMemo, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { apiClient } from '../services/ApiClient'
import { useThemeStore } from '../store/themeStore'
import ProfileButton from '../components/layout/ProfileButton'
import QuestionCard from '../components/survey-results/QuestionCard'
import {
  ENDING_COLOURS,
  ENDING_LABELS,
  OUTCOME_BADGES,
  clock,
  outcomeLabel,
  pct,
  sessionEndedText,
} from '../components/survey-results/resultsLabels'
import type { SurveyResults, SurveyResultsSurvey } from '../lib/api-types'

const FUNNEL_COLOURS: Record<string, string> = {
  session_started: 'bg-violet-500',
  session_completed: 'bg-violet-500',
  finished: 'bg-emerald-500',
}

export default function SurveyResultsPage() {
  const { projectId = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const isDark = useThemeStore((s) => s.resolvedTheme) === 'dark'
  const muted = isDark ? 'text-content-inverse-secondary' : 'text-content-secondary'
  const faint = isDark ? 'text-content-inverse-tertiary' : 'text-content-tertiary'
  const strong = isDark ? 'text-content-inverse' : 'text-content'
  const rowBorder = isDark ? 'border-border-dark' : 'border-border'
  const ink = isDark ? 'bg-zinc-200' : 'bg-zinc-900'

  const surveyId = params.get('survey') ?? undefined
  const from = params.get('from') ?? ''
  const to = params.get('to') ?? ''
  const [projectName, setProjectName] = useState('')
  const [surveys, setSurveys] = useState<SurveyResultsSurvey[]>([])
  const [results, setResults] = useState<SurveyResults | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [outcome, setOutcome] = useState('any')
  const [lastStep, setLastStep] = useState('any')
  const [stoppedAt, setStoppedAt] = useState<string | null>(null)
  const [isExporting, setIsExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)

  const handleExport = async () => {
    if (isExporting) return
    try {
      setIsExporting(true)
      setExportError(null)
      await apiClient.downloadSurveyExport(projectId)
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Could not download the export')
    } finally {
      setIsExporting(false)
    }
  }

  useEffect(() => {
    apiClient.getProject(projectId).then((p) => setProjectName(p.name), () => {})
    apiClient.listSurveyResultsSurveys(projectId).then(setSurveys, () => {})
  }, [projectId])

  useEffect(() => {
    let alive = true
    apiClient
      .getSurveyResults(projectId, {
        surveyId,
        from: from ? new Date(`${from}T00:00:00`).toISOString() : undefined,
        to: to ? new Date(`${to}T23:59:59.999`).toISOString() : undefined,
      })
      .then(
        (r) => {
          if (!alive) return
          setResults(r)
          setError(null)
        },
        (err) => alive && setError(err instanceof Error ? err.message : 'Could not load the results'),
      )
    return () => {
      alive = false
    }
  }, [projectId, surveyId, from, to])

  const setParam = (key: string, value: string | undefined) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
  }

  const participants = useMemo(() => {
    const all = results?.participants ?? []
    return all.filter(
      (p) =>
        (outcome === 'any' || p.outcome === outcome) &&
        (lastStep === 'any' || p.lastStep === lastStep) &&
        (!stoppedAt || p.stoppedAt === stoppedAt),
    )
  }, [results, outcome, lastStep, stoppedAt])

  const header = (
    <header className={`sticky top-0 z-40 border-b backdrop-blur-sm ${isDark ? 'bg-surface-dark/95 border-border-dark' : 'bg-white/95 border-border'}`}>
      <div className="max-w-6xl mx-auto px-6 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Link to={`/project/${projectId}`} className="btn-ghost p-2" title="Back to the project">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M19 12H5M12 19l-7-7 7-7" />
            </svg>
          </Link>
          <div>
            <div className={`text-caption mb-0.5 ${faint}`}>
              <Link to="/dashboard">Projects</Link> / <Link to={`/project/${projectId}`}>{projectName || 'Project'}</Link>
            </div>
            <h1 className={`text-heading font-semibold ${strong}`}>{projectName || 'Project'}</h1>
          </div>
        </div>
        <ProfileButton />
      </div>
    </header>
  )

  const tabs = (
    <nav className={`flex gap-6 border-b mb-6 ${rowBorder}`} aria-label="Project">
      <Link to={`/project/${projectId}`} className={`pb-2 text-body-sm ${muted}`}>
        Sessions
      </Link>
      <span aria-current="page" className={`pb-2 text-body-sm font-medium border-b-2 ${isDark ? 'border-content-inverse' : 'border-content'} ${strong}`}>
        Survey results
      </span>
    </nav>
  )

  const controls = (
    <div className="flex flex-wrap gap-2 items-center">
      {surveys.length > 1 && (
        <select
          aria-label="Survey"
          className="input-field py-1.5 text-body-sm w-auto"
          value={results?.surveyId ?? surveyId ?? ''}
          onChange={(e) => setParam('survey', e.target.value)}
        >
          {surveys.map((s) => (
            <option key={s.id} value={s.id}>
              Survey: {s.label} ({s.runs})
            </option>
          ))}
        </select>
      )}
      <label className={`text-caption ${faint}`}>
        From{' '}
        <input aria-label="From" type="date" className="input-field py-1 text-body-sm w-auto" value={from} onChange={(e) => setParam('from', e.target.value)} />
      </label>
      <label className={`text-caption ${faint}`}>
        to{' '}
        <input aria-label="To" type="date" className="input-field py-1 text-body-sm w-auto" value={to} onChange={(e) => setParam('to', e.target.value)} />
      </label>
    </div>
  )

  if (error || !results) {
    return (
      <div className={`min-h-screen ${isDark ? 'bg-surface-dark' : 'bg-surface-secondary'}`}>
        {header}
        <main className="max-w-6xl mx-auto px-6 py-8">
          {tabs}
          <p className={`text-body ${muted}`}>{error ?? 'Loading results…'}</p>
        </main>
      </div>
    )
  }

  const { overview: o, funnel, sessionEndings: se, stopReasons: sr } = results
  const topCount = Math.max(1, ...funnel.rows.map((r) => r.count))
  const notes: string[] = []
  if (funnel.finishedAfterEarlyEnd)
    notes.push(`“Finished survey” includes ${funnel.finishedAfterEarlyEnd} who ended the session early and still answered the pages after it.`)
  const before = [
    funnel.screenedOut && `${funnel.screenedOut} screened out`,
    funnel.declinedConsent && `${funnel.declinedConsent} declined consent`,
    funnel.leftBeforeSession && `${funnel.leftBeforeSession} left or still going`,
  ].filter(Boolean)
  if (before.length) notes.push(`Before the session: ${before.join(', ')}.`)
  const lastSteps = [...new Set(results.participants.map((p) => p.lastStep).filter((s): s is string => !!s))]
  const outcomes = [...new Set(results.participants.map((p) => p.outcome))]
  const reasonQ = sr.question

  return (
    <div className={`min-h-screen ${isDark ? 'bg-surface-dark' : 'bg-surface-secondary'}`}>
      {header}
      <main className="max-w-6xl mx-auto px-6 py-8">
        {tabs}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <p className={`text-body-sm ${muted}`}>
            {o.opened ? `${o.opened} participants${from || to ? ' in this period' : ''}.` : 'Nobody has opened this survey yet.'}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {controls}
            <button
              type="button"
              className="btn-secondary text-body-sm"
              onClick={handleExport}
              disabled={isExporting}
              title="Download every participant's answers, across every survey, as one CSV"
            >
              {isExporting ? 'Exporting…' : 'Export CSV'}
            </button>
          </div>
        </div>
        {exportError && <p className="text-caption text-red-500 -mt-4 mb-4">{exportError}</p>}

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
          {[
            ['Opened the link', String(o.opened), ''],
            ['Finished the survey', String(o.finished), pct(o.finished, o.opened)],
            ['Session completed', String(o.sessionsCompleted), `of ${o.sessionsStarted} started`],
            ['Median session', clock(o.medianSessionSeconds), ''],
          ].map(([label, value, sub]) => (
            <div key={label} className="card p-4">
              <p className={`text-caption ${faint}`}>{label}</p>
              <p className={`text-heading-lg font-semibold ${strong}`}>
                {value} {sub && <span className={`text-body-sm font-normal ${faint}`}>{sub}</span>}
              </p>
            </div>
          ))}
        </div>

        <div className="grid md:grid-cols-5 gap-4 mb-8">
          <section className="card p-5 md:col-span-3" aria-label="Where participants dropped out">
            <div className="flex justify-between items-baseline mb-4">
              <h2 className={`text-heading-sm font-semibold ${strong}`}>Where participants dropped out</h2>
              <span className={`text-caption ${faint}`}>click a bar to list who stopped there</span>
            </div>
            <ul className="space-y-2">
              {funnel.rows.map((r, i) => {
                const lost = i > 0 && r.key !== 'finished' ? funnel.rows[i - 1].count - r.count : 0
                const active = stoppedAt === r.key
                return (
                  <li key={r.key}>
                    <button
                      type="button"
                      className={`w-full grid grid-cols-[9rem_1fr_4.5rem] items-center gap-3 text-left rounded ${active ? (isDark ? 'bg-white/5' : 'bg-black/5') : ''}`}
                      onClick={() => setStoppedAt(active ? null : r.key)}
                      aria-pressed={active}
                    >
                      <span className={`text-body-sm ${strong}`}>{r.label}</span>
                      <span className="h-6">
                        <span className={`block h-6 rounded-md ${FUNNEL_COLOURS[r.key] ?? ink}`} style={{ width: `${(r.count / topCount) * 100}%` }} />
                      </span>
                      <span className={`text-body-sm text-right tabular-nums ${strong}`}>
                        {r.count} {lost > 0 && <span className="text-red-500 text-caption">−{lost}</span>}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
            {notes.length > 0 && <p className={`text-caption mt-4 ${faint}`}>{notes.join(' ')}</p>}
          </section>

          <section className="card p-5 md:col-span-2" aria-label="How sessions ended">
            <h2 className={`text-heading-sm font-semibold mb-4 ${strong}`}>
              How sessions ended <span className={`text-caption font-normal ${faint}`}>· {se.started} started</span>
            </h2>
            {se.started > 0 && (
              <div className="flex h-2.5 rounded-full overflow-hidden mb-4">
                {ENDING_COLOURS.map(([k, c]) =>
                  se.counts[k as keyof typeof se.counts] ? (
                    <div key={k} className={c} style={{ width: `${(se.counts[k as keyof typeof se.counts] / se.started) * 100}%` }} />
                  ) : null,
                )}
              </div>
            )}
            <ul className="space-y-1.5">
              {ENDING_COLOURS.filter(([k]) => k !== 'running' || se.counts.running).map(([k, c]) => (
                <li key={k} className={`flex justify-between text-body-sm ${strong}`}>
                  <span className="flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full ${c}`} />
                    {ENDING_LABELS[k]}
                  </span>
                  <span className="tabular-nums">{se.counts[k as keyof typeof se.counts]}</span>
                </li>
              ))}
            </ul>
            {reasonQ && (
              <div className={`border-t mt-4 pt-4 ${rowBorder}`}>
                <h3 className={`text-body-sm font-medium ${strong}`}>
                  Why they stopped <span className={`font-normal ${faint}`}>· {sr.answered} of {sr.endedEarly} answered</span>
                </h3>
                {reasonQ.type === 'free_text' ? (
                  <ul className={`mt-2 space-y-1 text-body-sm ${muted}`}>
                    {reasonQ.texts.slice(0, 5).map((t, i) => (
                      <li key={i}>“{t}”</li>
                    ))}
                  </ul>
                ) : reasonQ.type === 'single_choice' || reasonQ.type === 'multiple_choice' ? (
                  <ul className="mt-2 space-y-1">
                    {reasonQ.options.map((opt) => (
                      <li key={opt.id} className={`flex justify-between text-body-sm ${muted}`}>
                        <span>{opt.label}</span>
                        <span className="tabular-nums">{opt.count}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            )}
          </section>
        </div>

        {results.questions.length > 0 && (
          <section aria-label="Answers per question" className="mb-8">
            <h2 className={`text-heading-sm font-semibold mb-3 ${strong}`}>Answers per question</h2>
            <div className="grid md:grid-cols-3 gap-4">
              {results.questions.map((q, i) => (
                <QuestionCard key={q.componentId} q={q} index={i} isDark={isDark} />
              ))}
            </div>
          </section>
        )}

        <section className="card overflow-hidden" aria-label="Participants">
          <div className="flex flex-wrap items-center justify-between gap-3 p-5">
            <h2 className={`text-heading-sm font-semibold ${strong}`}>
              Participants <span className={`text-caption font-normal ${faint}`}>· {participants.length}</span>
            </h2>
            <div className="flex flex-wrap gap-2">
              {stoppedAt && (
                <button type="button" className="btn-secondary text-body-sm" onClick={() => setStoppedAt(null)}>
                  Stopped after: {funnel.rows.find((r) => r.key === stoppedAt)?.label} ×
                </button>
              )}
              <select aria-label="Outcome" className="input-field py-1.5 text-body-sm w-auto" value={outcome} onChange={(e) => setOutcome(e.target.value)}>
                <option value="any">Outcome: any</option>
                {outcomes.map((x) => (
                  <option key={x} value={x}>
                    {outcomeLabel(x)}
                  </option>
                ))}
              </select>
              <select aria-label="Last step" className="input-field py-1.5 text-body-sm w-auto" value={lastStep} onChange={(e) => setLastStep(e.target.value)}>
                <option value="any">Last step: any</option>
                {lastSteps.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-body-sm">
              <thead className={`text-left ${faint} ${isDark ? 'bg-white/5' : 'bg-black/[0.03]'}`}>
                <tr>
                  {['Participant', ...results.paramNames, 'Outcome', 'Session ended', 'Reason given', 'Session', 'Last step', ''].map((h, i) => (
                    <th key={`${i}-${h}`} className="px-5 py-2 font-normal">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {participants.map((p) => (
                  <tr key={p.id} className={`border-t ${rowBorder} ${strong}`}>
                    <td className="px-5 py-3 font-mono">
                      {p.label}
                      {p.invitedAs && <span className={`block font-sans text-caption ${faint}`}>{p.invitedAs}</span>}
                    </td>
                    {results.paramNames.map((name) => (
                      <td key={name} className={`px-5 py-3 font-mono ${p.params[name] ? '' : faint}`}>
                        {p.params[name] || '—'}
                      </td>
                    ))}
                    <td className="px-5 py-3">
                      <span className={OUTCOME_BADGES[p.outcome] ?? 'badge-neutral'}>{outcomeLabel(p.outcome)}</span>
                    </td>
                    <td className={`px-5 py-3 ${p.sessionEnding ? '' : faint}`}>{sessionEndedText(p.sessionEnding, p.sessionSeconds)}</td>
                    <td className={`px-5 py-3 ${p.stopReason ? '' : faint}`}>{p.stopReason ? `“${p.stopReason}”` : '—'}</td>
                    <td className="px-5 py-3 tabular-nums">{clock(p.sessionSeconds)}</td>
                    <td className="px-5 py-3">{p.lastStep ?? '—'}</td>
                    <td className="px-5 py-3 text-right">
                      <Link className="underline" to={`/project/${projectId}/results/${p.id}${results.surveyId ? `?survey=${results.surveyId}` : ''}`}>
                        Open
                      </Link>
                    </td>
                  </tr>
                ))}
                {participants.length === 0 && (
                  <tr>
                    <td colSpan={7 + results.paramNames.length} className={`px-5 py-6 text-center ${faint}`}>
                      No participants match.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  )
}
