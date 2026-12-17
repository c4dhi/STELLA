import { motion } from 'framer-motion'
import { useThemeStore } from '../../store/themeStore'
import type { SurveyTemplate } from '../../lib/api-types'
import { countQuestions, hasSessionPage, initials, relativeTime } from './SurveyBuilder/builderUtils'

interface Props {
  template: SurveyTemplate
  index: number
  myUserId?: string
  onOpen: () => void
  onDuplicate: () => void
  onShare: () => void
  onDelete: () => void
}

const ROLE_BADGE = {
  owner: { label: 'Owner', className: 'badge-success' },
  edit: { label: 'Can edit', className: 'badge-primary' },
  use: { label: 'Can use', className: 'badge-neutral' },
} as const

export default function SurveyTemplateCard({ template: t, index, myUserId, onOpen, onDuplicate, onShare, onDelete }: Props) {
  const { resolvedTheme } = useThemeStore()
  const isDark = resolvedTheme === 'dark'
  const pages = t.content.pages?.length ?? 0
  const questions = countQuestions(t.content)
  const session = hasSessionPage(t.content)
  const role = ROLE_BADGE[t.myRole]
  const isOwner = t.myRole === 'owner'

  const muted = isDark ? 'text-content-inverse-secondary' : 'text-content-secondary'
  const faint = isDark ? 'text-content-inverse-tertiary' : 'text-content-tertiary'
  const pill = `inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-caption font-medium ${
    isDark ? 'bg-surface-dark-tertiary text-content-inverse-secondary' : 'bg-surface-secondary text-content-secondary'
  }`
  const action = `px-3 py-1.5 rounded-lg text-body-sm transition-colors ${
    isDark
      ? 'text-content-inverse-secondary hover:text-content-inverse hover:bg-surface-dark-tertiary'
      : 'text-content-secondary hover:text-content hover:bg-surface-secondary'
  }`

  const editedBy = t.updatedById
    ? t.updatedById === myUserId
      ? ' by you'
      : t.updatedById === t.ownerId
        ? ` by ${t.owner.name || t.owner.email}`
        : ''
    : ''

  let sharing: React.ReactNode
  if (isOwner) {
    sharing = t.shares.length ? (
      <span className="flex items-center gap-2">
        <span className="flex -space-x-2">
          {t.shares.slice(0, 3).map((s) => (
            <span
              key={s.userId}
              title={s.user.name || s.user.email}
              className={`w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-medium bg-neutral-700 text-white ring-2 ${
                isDark ? 'ring-surface-dark-secondary' : 'ring-white'
              }`}
            >
              {initials(s.user.name, s.user.email)}
            </span>
          ))}
        </span>
        Shared with {t.shares.length}
      </span>
    ) : (
      'Not shared'
    )
  } else if (t.myRole === 'use') {
    sharing = 'Read-only · duplicate to change it'
  } else {
    sharing = 'Shared with you'
  }

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 20, scale: 0.95 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.2 } }}
      transition={{ delay: index * 0.05, type: 'spring', stiffness: 300, damping: 25 }}
      className={`rounded-2xl p-5 flex flex-col ${
        isDark ? 'bg-surface-dark-secondary' : 'bg-white shadow-sm'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className={`text-heading-sm font-semibold truncate ${isDark ? 'text-content-inverse' : 'text-content'}`}>
          {t.name}
        </h3>
        <span className={role.className}>{role.label}</span>
      </div>
      <p className={`text-body-sm mt-1 line-clamp-2 ${muted}`}>
        {!isOwner && (
          <>
            Owner <strong>{t.owner.name || t.owner.email}</strong>
            {t.description ? ' · ' : ''}
          </>
        )}
        {t.description || (isOwner ? <span className={`italic ${faint}`}>No description</span> : null)}
      </p>

      <div className="flex flex-wrap gap-2 mt-4">
        <span className={pill}>
          {pages} {pages === 1 ? 'page' : 'pages'}
        </span>
        <span className={pill}>
          {questions} {questions === 1 ? 'question' : 'questions'}
        </span>
        <span className={session ? 'inline-flex items-center px-3 py-1 rounded-full text-caption font-medium badge-primary' : pill}>
          {session ? '◉ Session page' : 'No session page'}
        </span>
        <span className={pill}>Version {t.version}</span>
      </div>

      <div className={`flex items-center justify-between gap-3 mt-5 pt-4 border-t ${isDark ? 'border-border-dark/50' : 'border-border/50'}`}>
        <span className={`text-caption ${faint}`}>{sharing}</span>
        <div className="flex items-center gap-1">
          {isOwner && (
            <button type="button" className={action} onClick={onShare}>
              Share
            </button>
          )}
          <button type="button" className={action} onClick={onDuplicate}>
            Duplicate
          </button>
          {isOwner && (
            <button
              type="button"
              className={`p-2 rounded-lg transition-colors ${
                isDark ? 'text-content-inverse-secondary hover:text-red-400 hover:bg-red-500/10' : 'text-content-secondary hover:text-red-600 hover:bg-red-50'
              }`}
              title="Delete"
              aria-label={`Delete ${t.name}`}
              onClick={onDelete}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              </svg>
            </button>
          )}
          <button type="button" className="btn-secondary !py-1.5 !px-3 text-body-sm" onClick={onOpen}>
            {t.myRole === 'use' ? 'View' : 'Open'}
          </button>
        </div>
      </div>
      <span className={`text-caption mt-2 ${faint}`}>
        Edited {relativeTime(t.updatedAt)}
        {editedBy}
      </span>
    </motion.div>
  )
}
