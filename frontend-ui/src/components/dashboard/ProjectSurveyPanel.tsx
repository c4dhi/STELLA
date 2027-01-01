/**
 * The project's survey (#1184): the project's own copy of a survey template.
 * Empty, it offers the templates I can use; with a copy, it says which
 * template version it came from and how many changes the project made, and
 * offers to show them, update to a newer template version, save the copy as
 * a new template, edit it, or remove it.
 */
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiClient } from '../../services/ApiClient'
import { useThemeStore } from '../../store/themeStore'
import { useToastStore } from '../../store/toastStore'
import {
  isSurveySaveConflict,
  type ProjectSurvey,
  type SurveyNotCarriedOver,
  type SurveyTemplate,
} from '../../lib/api-types'
import ConfirmDialog from '../modals/ConfirmDialog'
import SurveyEditorModal from '../settings/SurveyBuilder/SurveyEditorModal'
import { countQuestions, hasSessionPage } from '../settings/SurveyBuilder/builderUtils'
import { describeChange, itemLabel } from '../settings/SurveyBuilder/surveyDiff'
import { consentProblem, type SurveyContent } from '../settings/SurveyBuilder/surveyContent'

interface Props {
  projectId: string
}

function errorText(err: unknown, fallback: string): string {
  const m = (err as { message?: unknown })?.message
  if (Array.isArray(m)) return m.join(', ')
  return typeof m === 'string' ? m : fallback
}

const ROLE_LABEL = { owner: 'mine', edit: 'can edit', use: 'can use' } as const

export default function ProjectSurveyPanel({ projectId }: Props) {
  const isDark = useThemeStore().resolvedTheme === 'dark'
  const { addToast } = useToastStore()

  const [survey, setSurvey] = useState<ProjectSurvey | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [templates, setTemplates] = useState<SurveyTemplate[] | null>(null)
  const [picked, setPicked] = useState('')
  const [busy, setBusy] = useState(false)
  const [showChanges, setShowChanges] = useState(false)
  const [confirmPull, setConfirmPull] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [notCarried, setNotCarried] = useState<{ items: SurveyNotCarriedOver[]; before: SurveyContent } | null>(null)
  const [saveAsName, setSaveAsName] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)

  useEffect(() => {
    let alive = true
    apiClient
      .getProjectSurvey(projectId)
      .then((s) => alive && setSurvey(s))
      .catch((err) => alive && setLoadError(errorText(err, 'Could not load the survey')))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [projectId])

  // The template list is only needed while the project has no survey.
  const needTemplates = !loading && !survey && !loadError && templates === null
  useEffect(() => {
    if (!needTemplates) return
    let alive = true
    apiClient
      .listSurveyTemplates()
      .then((list) => {
        if (!alive) return
        setTemplates(list)
        setPicked(list[0]?.id ?? '')
      })
      .catch(() => alive && setTemplates([]))
    return () => {
      alive = false
    }
  }, [needTemplates])

  const muted = isDark ? 'text-content-inverse-secondary' : 'text-content-secondary'
  const faint = isDark ? 'text-content-inverse-tertiary' : 'text-content-tertiary'
  const strong = isDark ? 'text-content-inverse' : 'text-content'

  const run = async (fn: () => Promise<void>, fallback: string) => {
    setBusy(true)
    try {
      await fn()
    } catch (err) {
      addToast({ message: errorText(err, fallback), type: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const adoptTemplate = () =>
    run(async () => {
      const s = await apiClient.useSurveyTemplateInProject(projectId, picked)
      setSurvey(s)
      addToast({ message: 'Survey added to this project', type: 'success' })
    }, 'Could not add the survey')

  const pull = () =>
    run(async () => {
      if (!survey) return
      const before = survey.content
      try {
        const s = await apiClient.pullProjectSurveyTemplate(projectId, survey.version)
        const { notCarriedOver, ...rest } = s
        setSurvey(rest)
        setNotCarried(notCarriedOver?.length ? { items: notCarriedOver, before } : null)
        addToast({ message: `Updated to template version ${s.templateVersion}`, type: 'success' })
      } catch (err) {
        if (!isSurveySaveConflict(err)) throw err
        setSurvey(await apiClient.getProjectSurvey(projectId))
        addToast({ message: 'Someone changed this survey in the meantime. Reloaded; try again.', type: 'error' })
      }
    }, 'Could not update the copy')

  const saveAsTemplate = () =>
    run(async () => {
      const name = saveAsName?.trim()
      if (!name) return
      const t = await apiClient.saveProjectSurveyAsTemplate(projectId, name)
      setSaveAsName(null)
      addToast({ message: `Saved as template "${t.name}"`, type: 'success' })
    }, 'Could not save as a template')

  const remove = () =>
    run(async () => {
      await apiClient.removeProjectSurvey(projectId)
      setSurvey(null)
      setShowChanges(false)
      setNotCarried(null)
      setTemplates(null)
      addToast({ message: 'Survey removed from this project', type: 'success' })
    }, 'Could not remove the survey')

  const pillBtn = `px-3 py-1.5 rounded-full border text-body-sm transition-colors disabled:opacity-50 ${
    isDark ? 'border-amber-500/40 hover:bg-amber-500/10' : 'border-amber-300 hover:bg-amber-100'
  }`

  return (
    <section aria-label="Survey" className="card p-5 mb-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className={`text-heading-sm font-semibold ${strong}`}>Survey</h3>
          <p className={`text-body-sm mt-0.5 ${muted}`}>
            Pages participants go through before and after their session: consent, questionnaires and the conversation.
          </p>
        </div>
        {survey && (
          <div className="flex gap-2 flex-shrink-0">
            <Link to={`/project/${projectId}/results`} className="btn-secondary">
              Results
            </Link>
            <button type="button" className="btn-primary" onClick={() => setEditing(true)} disabled={busy}>
              Edit survey
            </button>
            <button type="button" className="btn-secondary" onClick={() => setConfirmRemove(true)} disabled={busy}>
              Remove survey
            </button>
          </div>
        )}
      </div>

      {loading && <p className={`text-body-sm mt-4 ${faint}`}>Loading…</p>}
      {loadError && <p className="text-body-sm mt-4 text-red-600">{loadError}</p>}

      {!loading && !loadError && !survey && (
        <div className="mt-4">
          {templates === null ? (
            <p className={`text-body-sm ${faint}`}>Loading templates…</p>
          ) : templates.length === 0 ? (
            <p className={`text-body-sm ${muted}`}>
              No survey templates yet.{' '}
              <Link to="/settings/survey-templates" className="underline">
                Make one under Settings
              </Link>
              , then pick it here.
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <select
                className="input-field !w-auto min-w-[16rem]"
                aria-label="Survey template"
                value={picked}
                onChange={(e) => setPicked(e.target.value)}
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} · version {t.version} ({ROLE_LABEL[t.myRole]})
                  </option>
                ))}
              </select>
              <button type="button" className="btn-primary" disabled={!picked || busy} onClick={() => void adoptTemplate()}>
                Use template
              </button>
              <span className={`text-caption ${faint}`}>
                The project gets its own copy; later changes to the template don't reach it.
              </span>
            </div>
          )}
        </div>
      )}

      {survey && (
        <>
          <div
            className={`mt-4 p-4 rounded-xl border ${
              isDark ? 'bg-amber-500/10 border-amber-500/30 text-amber-200' : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <p className="text-body-sm">
              {survey.template ? (
                <>
                  Based on template <strong>{survey.template.name}</strong> (version {survey.templateVersion}).{' '}
                </>
              ) : (
                <>Its template was deleted. </>
              )}
              Changes here stay in this project.{' '}
              <strong>
                {survey.changes.length} {survey.changes.length === 1 ? 'change' : 'changes'}
              </strong>
              .
            </p>
            <div className="flex flex-wrap gap-2 mt-3">
              <button
                type="button"
                className={pillBtn}
                onClick={() => setShowChanges((v) => !v)}
                disabled={survey.changes.length === 0}
                aria-expanded={showChanges}
              >
                {showChanges ? 'Hide changes' : 'Show changes'}
              </button>
              {survey.templateHasNewerVersion && survey.template && (
                <button type="button" className={pillBtn} onClick={() => setConfirmPull(true)} disabled={busy}>
                  Template has version {survey.template.version} · update copy…
                </button>
              )}
              <button
                type="button"
                className={pillBtn}
                onClick={() => setSaveAsName(`${survey.template?.name ?? 'Survey'} (project copy)`)}
                disabled={busy}
              >
                Save as new template
              </button>
            </div>
            {showChanges && survey.changes.length > 0 && (
              <ul className="mt-3 list-disc pl-5 text-body-sm space-y-0.5">
                {survey.changes.map((ch) => (
                  <li key={`${ch.kind}:${ch.id}`}>{describeChange(ch, survey.baseContent, survey.content)}</li>
                ))}
              </ul>
            )}
          </div>

          {saveAsName !== null && (
            <form
              className="mt-3 flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                void saveAsTemplate()
              }}
            >
              <input
                className="input-field !w-auto min-w-[18rem]"
                aria-label="New template name"
                value={saveAsName}
                onChange={(e) => setSaveAsName(e.target.value)}
                autoFocus
              />
              <button type="submit" className="btn-primary" disabled={busy || !saveAsName.trim()}>
                Save as template
              </button>
              <button type="button" className="btn-ghost" onClick={() => setSaveAsName(null)}>
                Cancel
              </button>
            </form>
          )}

          {notCarried && (
            <div
              role="status"
              className={`mt-3 p-4 rounded-xl text-body-sm ${
                isDark ? 'bg-surface-dark-tertiary text-content-inverse-secondary' : 'bg-surface-secondary text-content-secondary'
              }`}
            >
              <div className="flex justify-between gap-4">
                <strong className={strong}>Not carried over to the new version</strong>
                <button type="button" onClick={() => setNotCarried(null)} aria-label="Dismiss">
                  ×
                </button>
              </div>
              <ul className="mt-1.5 list-disc pl-5 space-y-0.5">
                {notCarried.items.map((n) => (
                  <li key={`${n.kind}:${n.id}`}>
                    {itemLabel(n.kind, n.id, notCarried.before) ?? `${n.kind} ${n.id}`}: {n.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {consentProblem(survey.content) && (
            <p role="alert" className={`text-body-sm mt-3 rounded-lg border px-3 py-2 ${isDark ? 'bg-amber-500/10 border-amber-500/30 text-amber-200' : 'bg-amber-50 border-amber-200 text-amber-900'}`}>
              Participants can't start this survey yet: {consentProblem(survey.content)}
            </p>
          )}

          <p className={`text-caption mt-3 ${faint}`}>
            {survey.content.pages.length} pages · {countQuestions(survey.content)} questions ·{' '}
            {hasSessionPage(survey.content) ? 'with a session page' : 'no session page'} · version {survey.version}
          </p>
        </>
      )}

      {editing && survey && (
        <SurveyEditorModal
          project={{ projectId, survey }}
          onClose={() => setEditing(false)}
          onProjectSaved={setSurvey}
        />
      )}

      <ConfirmDialog
        isOpen={confirmPull}
        title="Update this project's copy?"
        message={`The copy moves to version ${survey?.template?.version ?? ''} of "${survey?.template?.name ?? ''}". This project's own changes are kept; anything that can't be kept is listed afterwards.`}
        confirmText="Update copy"
        cancelText="Cancel"
        onConfirm={() => {
          setConfirmPull(false)
          void pull()
        }}
        onCancel={() => setConfirmPull(false)}
      />
      <ConfirmDialog
        isOpen={confirmRemove}
        title="Remove the survey?"
        message="The project's copy of the survey is removed. The template stays under Settings."
        confirmText="Remove"
        cancelText="Cancel"
        confirmVariant="danger"
        onConfirm={() => {
          setConfirmRemove(false)
          void remove()
        }}
        onCancel={() => setConfirmRemove(false)}
      />
    </section>
  )
}
