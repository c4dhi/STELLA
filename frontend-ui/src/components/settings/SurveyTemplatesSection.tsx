/** Settings › Survey Templates (#1184): templates I own and ones shared with me. */
import { useEffect, useMemo, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { useThemeStore } from '../../store/themeStore'
import { useToastStore } from '../../store/toastStore'
import { useAuthStore } from '../../store/authStore'
import { apiClient } from '../../services/ApiClient'
import type { LssImportResult, SurveyTemplate } from '../../lib/api-types'
import ConfirmDialog from '../modals/ConfirmDialog'
import SurveyTemplateCard from './SurveyTemplateCard'
import SurveyEditorModal from './SurveyBuilder/SurveyEditorModal'
import ShareDialog from './SurveyBuilder/ShareDialog'
import LimeSurveyImportReport from './SurveyBuilder/LimeSurveyImportReport'

type Tab = 'mine' | 'shared' | 'all'

function errorMessage(err: unknown, fallback: string): string {
  const m = (err as { message?: unknown })?.message
  if (Array.isArray(m)) return m.join(', ')
  return typeof m === 'string' ? m : fallback
}

export default function SurveyTemplatesSection() {
  const { resolvedTheme } = useThemeStore()
  const isDark = resolvedTheme === 'dark'
  const { addToast } = useToastStore()
  const me = useAuthStore((s) => s.user)

  const [templates, setTemplates] = useState<SurveyTemplate[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('all')
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<SurveyTemplate | null>(null)
  const [sharing, setSharing] = useState<SurveyTemplate | null>(null)
  const [toDelete, setToDelete] = useState<SurveyTemplate | null>(null)
  const [imported, setImported] = useState<LssImportResult | null>(null)
  const [importing, setImporting] = useState(false)

  useEffect(() => {
    let alive = true
    apiClient
      .listSurveyTemplates()
      .then((list) => alive && setTemplates(list))
      .catch((err) => alive && setError(errorMessage(err, 'Failed to load templates')))
      .finally(() => alive && setIsLoading(false))
    return () => {
      alive = false
    }
  }, [])

  const replace = (t: SurveyTemplate) =>
    setTemplates((list) => {
      const rest = list.filter((x) => x.id !== t.id)
      return [t, ...rest]
    })

  const counts = {
    mine: templates.filter((t) => t.myRole === 'owner').length,
    shared: templates.filter((t) => t.myRole !== 'owner').length,
    all: templates.length,
  }

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return templates.filter((t) => {
      if (tab === 'mine' && t.myRole !== 'owner') return false
      if (tab === 'shared' && t.myRole === 'owner') return false
      if (!q) return true
      return `${t.name} ${t.description ?? ''} ${t.owner.name ?? ''}`.toLowerCase().includes(q)
    })
  }, [templates, tab, query])

  const importFile = async (file: File | undefined) => {
    if (!file) return
    setImporting(true)
    try {
      const r = await apiClient.importLimeSurvey(file)
      replace(r.template)
      setImported(r)
    } catch (err) {
      addToast({ message: errorMessage(err, 'Could not import this file'), type: 'error' })
    } finally {
      setImporting(false)
    }
  }

  const create = async () => {
    try {
      const t = await apiClient.createSurveyTemplate({ name: 'Untitled survey' })
      replace(t)
      setEditing(t)
    } catch (err) {
      addToast({ message: errorMessage(err, 'Could not create a template'), type: 'error' })
    }
  }

  const duplicate = async (t: SurveyTemplate) => {
    try {
      const copy = await apiClient.duplicateSurveyTemplate(t.id)
      replace(copy)
      addToast({ message: `"${t.name}" duplicated`, type: 'success' })
    } catch (err) {
      addToast({ message: errorMessage(err, 'Could not duplicate'), type: 'error' })
    }
  }

  const confirmDelete = async () => {
    if (!toDelete) return
    try {
      await apiClient.deleteSurveyTemplate(toDelete.id)
      setTemplates((list) => list.filter((t) => t.id !== toDelete.id))
      addToast({ message: `"${toDelete.name}" deleted`, type: 'success' })
    } catch (err) {
      addToast({ message: errorMessage(err, 'Could not delete'), type: 'error' })
    } finally {
      setToDelete(null)
    }
  }

  const tabs: { id: Tab; label: string }[] = [
    { id: 'mine', label: 'Mine' },
    { id: 'shared', label: 'Shared with me' },
    { id: 'all', label: 'All' },
  ]
  const muted = isDark ? 'text-content-inverse-secondary' : 'text-content-secondary'
  const faint = isDark ? 'text-content-inverse-tertiary' : 'text-content-tertiary'

  return (
    <>
      <div className="max-w-5xl">
        <div className="flex items-start justify-between gap-6 mb-6">
          <div>
            <h2 className={`text-heading-lg font-semibold ${isDark ? 'text-content-inverse' : 'text-content'}`}>
              Survey Templates
            </h2>
            <p className={`text-body-sm mt-1.5 max-w-xl ${muted}`}>
              Pages participants go through before and after their STELLA session: consent, questionnaires and the
              conversation itself. A project uses a copy, so changing a template never changes a running study.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
          <label className={`btn-secondary cursor-pointer ${importing ? 'opacity-60 pointer-events-none' : ''}`}>
            {importing ? 'Importing…' : 'Import LimeSurvey file'}
            <input
              type="file"
              accept=".lss,application/xml,text/xml"
              className="sr-only"
              aria-label="Import LimeSurvey file"
              onChange={(e) => {
                void importFile(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </label>
          <motion.button
            onClick={() => void create()}
            className="btn-primary flex items-center gap-2 shadow-lg shadow-primary/20 flex-shrink-0"
            whileHover={{ scale: 1.02, y: -1 }}
            whileTap={{ scale: 0.98 }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 5v14M5 12h14" />
            </svg>
            New template
          </motion.button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
          <div
            role="tablist"
            className={`inline-flex p-1 rounded-xl ${isDark ? 'bg-surface-dark-secondary' : 'bg-surface-secondary'}`}
          >
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={`px-3.5 py-1.5 rounded-lg text-body-sm transition-colors ${
                  tab === t.id
                    ? isDark ? 'bg-surface-dark-tertiary text-content-inverse' : 'bg-white text-content shadow-sm'
                    : muted
                }`}
              >
                {t.label} <span className={faint}>{counts[t.id]}</span>
              </button>
            ))}
          </div>
          <input
            className="input-field !w-64"
            placeholder="Search templates"
            aria-label="Search templates"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        {isLoading && <p className={`py-16 text-center text-body-sm ${muted}`}>Loading templates…</p>}

        {error && !isLoading && (
          <div
            className={`p-5 rounded-2xl ${isDark ? 'bg-red-500/10 border border-red-500/20 text-red-400' : 'bg-red-50 border border-red-200 text-red-700'}`}
          >
            <p className="font-medium">Failed to load templates</p>
            <p className="text-body-sm mt-1">{error}</p>
          </div>
        )}

        {!isLoading && !error && shown.length === 0 && (
          <div
            className={`text-center py-16 px-8 rounded-3xl ${
              isDark ? 'bg-surface-dark-secondary' : 'bg-white border border-neutral-200/60'
            }`}
          >
            <h3 className={`text-heading font-semibold mb-2 ${isDark ? 'text-content-inverse' : 'text-content'}`}>
              {templates.length === 0 ? 'No survey templates yet' : 'Nothing here'}
            </h3>
            <p className={`text-body max-w-sm mx-auto ${muted}`}>
              {templates.length === 0
                ? 'Make one for the consent page, questionnaires and the session, then use it in a project.'
                : 'No template matches this tab or search.'}
            </p>
          </div>
        )}

        {!isLoading && !error && shown.length > 0 && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <AnimatePresence mode="popLayout">
              {shown.map((t, i) => (
                <SurveyTemplateCard
                  key={t.id}
                  template={t}
                  index={i}
                  myUserId={me?.id}
                  onOpen={() => setEditing(t)}
                  onDuplicate={() => void duplicate(t)}
                  onShare={() => setSharing(t)}
                  onDelete={() => setToDelete(t)}
                />
              ))}
            </AnimatePresence>
          </div>
        )}
      </div>

      {editing && (
        <SurveyEditorModal
          key={editing.id}
          template={editing}
          onClose={() => setEditing(null)}
          onSaved={replace}
          onDuplicate={(copy) => {
            replace(copy)
            setEditing(copy)
          }}
        />
      )}

      {imported && (
        <LimeSurveyImportReport
          template={imported.template}
          report={imported.report}
          onClose={() => setImported(null)}
          onOpen={() => {
            setEditing(imported.template)
            setImported(null)
          }}
        />
      )}

      {sharing && (
        <ShareDialog
          template={sharing}
          onChange={(t) => {
            setSharing(t)
            replace(t)
          }}
          onClose={() => setSharing(null)}
        />
      )}

      <ConfirmDialog
        isOpen={!!toDelete}
        title="Delete survey template"
        message={`Delete "${toDelete?.name}"? Projects that use it keep their own copy. This cannot be undone.`}
        confirmText="Delete"
        cancelText="Cancel"
        confirmVariant="danger"
        onConfirm={() => void confirmDelete()}
        onCancel={() => setToDelete(null)}
      />
    </>
  )
}
