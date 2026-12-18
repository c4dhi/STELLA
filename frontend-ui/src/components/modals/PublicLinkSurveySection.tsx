/**
 * "Survey around the session" on the public link dialog (#1185): pick one of
 * my survey templates for the project; everyone who opens the link goes
 * through its pages, and its session page runs the project's agent.
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { apiClient } from '../../services/ApiClient'
import type { ProjectSurvey, SurveyTemplate } from '../../lib/api-types'
import SurveyEditorModal from '../settings/SurveyBuilder/SurveyEditorModal'

interface Props {
  projectId: string
  isDark: boolean
  /** Called whenever the project gains or loses its survey. */
  onSurveyChange?: (hasSurvey: boolean) => void
}

const USABLE_ROLES = ['owner', 'edit', 'use']
const ROLE_LABEL: Record<string, string> = { owner: 'yours', edit: 'can edit', use: 'can use' }

function errorText(err: unknown, fallback: string): string {
  const m = (err as { message?: unknown } | null)?.message
  if (Array.isArray(m)) return m.join(' ')
  return typeof m === 'string' && m ? m : fallback
}

/** The survey's pages as short steps, the session page marked. */
export function surveySteps(survey: ProjectSurvey): { key: string; label: string; session: boolean }[] {
  return survey.content.pages.map((p, i) => ({
    key: p.id,
    label: `${i + 1} ${p.title || (p.kind === 'session' ? 'Session' : 'Page')}`,
    session: p.kind === 'session',
  }))
}

export default function PublicLinkSurveySection({ projectId, isDark, onSurveyChange }: Props) {
  const [survey, setSurvey] = useState<ProjectSurvey | null>(null)
  const [templates, setTemplates] = useState<SurveyTemplate[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const onChangeRef = useRef(onSurveyChange)
  useEffect(() => {
    onChangeRef.current = onSurveyChange
  }, [onSurveyChange])

  useEffect(() => {
    let alive = true
    Promise.all([
      apiClient.getProjectSurvey(projectId).catch(() => null),
      apiClient.listSurveyTemplates().catch(() => [] as SurveyTemplate[]),
    ])
      .then(([s, list]) => {
        if (!alive) return
        setSurvey(s)
        setTemplates(list.filter((t) => USABLE_ROLES.includes(t.myRole)))
        onChangeRef.current?.(!!s)
      })
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [projectId])

  const choose = async (templateId: string) => {
    setBusy(true)
    setError(null)
    try {
      if (templateId === '') {
        await apiClient.removeProjectSurvey(projectId)
        setSurvey(null)
        onSurveyChange?.(false)
      } else {
        const s = await apiClient.useSurveyTemplateInProject(projectId, templateId)
        setSurvey(s)
        onSurveyChange?.(true)
      }
    } catch (err) {
      // 409: participants have already started this survey.
      setError(errorText(err, 'Could not change the survey. Please try again.'))
    } finally {
      setBusy(false)
    }
  }

  const label = `block text-xs font-light tracking-wider uppercase mb-2 ${isDark ? 'text-zinc-400' : 'text-neutral-600'}`
  const faint = isDark ? 'text-zinc-500' : 'text-neutral-500'
  const currentId = survey?.templateId ?? ''
  // A copy whose template I can't see is still shown as the current choice.
  const currentMissing = !!survey && !templates.some((t) => t.id === currentId)

  return (
    <div className={`mb-4 p-4 rounded-xl border ${isDark ? 'border-violet-500/30' : 'border-violet-200'}`}>
      <label htmlFor="public-link-survey" className={label}>
        Survey around the session <span className={isDark ? 'text-zinc-500' : 'text-neutral-400'}>(Optional)</span>
      </label>
      {loading ? (
        <p className={`text-sm ${faint}`}>Loading…</p>
      ) : (
        <>
          <select
            id="public-link-survey"
            value={currentMissing ? '__current__' : currentId}
            disabled={busy}
            onChange={(e) => void choose(e.target.value)}
            className={`
              w-full px-4 py-3 rounded-xl text-base sm:text-sm font-light focus:outline-none disabled:opacity-60
              ${isDark
                ? 'bg-zinc-700/50 border border-zinc-600 text-zinc-100'
                : 'bg-neutral-50 border border-neutral-200 text-neutral-900'}
            `}
          >
            <option value="">No survey · session only, as today</option>
            {currentMissing && (
              <option value="__current__" disabled>
                {survey?.template?.name ?? 'This project\'s survey'}
              </option>
            )}
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} · {t.myRole === 'owner' ? ROLE_LABEL.owner : `${t.owner.name || t.owner.email} · ${ROLE_LABEL[t.myRole]}`}
              </option>
            ))}
          </select>

          {error && (
            <p role="alert" className={`mt-2 text-xs ${isDark ? 'text-red-400' : 'text-red-600'}`}>
              {error}
            </p>
          )}

          {survey && (
            <>
              <ol aria-label="Survey steps" className="mt-3 flex flex-wrap items-center gap-1.5">
                {surveySteps(survey).map((s) => (
                  <li
                    key={s.key}
                    className={`px-2 py-0.5 rounded-md text-xs ${
                      s.session
                        ? isDark ? 'bg-violet-500/20 text-violet-300' : 'bg-violet-100 text-violet-700'
                        : isDark ? 'bg-zinc-700 text-zinc-300' : 'bg-neutral-100 text-neutral-600'
                    }`}
                  >
                    {s.label}
                  </li>
                ))}
                <li className={`px-2 py-0.5 rounded-md text-xs ${isDark ? 'bg-zinc-700 text-zinc-300' : 'bg-neutral-100 text-neutral-600'}`}>
                  End
                </li>
              </ol>
              <div
                className={`mt-3 flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-xs ${
                  isDark ? 'bg-amber-500/10 text-amber-300' : 'bg-amber-50 text-amber-800'
                }`}
              >
                <span>
                  This project's copy · {survey.changes.length} {survey.changes.length === 1 ? 'change' : 'changes'} from the template
                </span>
                <button type="button" className="underline shrink-0" onClick={() => setEditing(true)}>
                  Edit this project's copy
                </button>
              </div>
              <p className={`mt-2 text-xs font-light ${faint}`}>
                Everyone who opens the link goes through these pages. The session page runs this project's agent.
              </p>
            </>
          )}
        </>
      )}

      {/* Portalled: the dialog around this section is transformed, which would pin a fixed editor inside it. */}
      {editing && survey && createPortal(
        <SurveyEditorModal
          project={{ projectId, survey }}
          onClose={() => setEditing(false)}
          onProjectSaved={setSurvey}
        />,
        document.body,
      )}
    </div>
  )
}
