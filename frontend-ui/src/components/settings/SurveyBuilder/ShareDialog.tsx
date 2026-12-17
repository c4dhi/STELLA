/** Share a survey template with named users (#1184). Owner only. */
import { useState } from 'react'
import { apiClient } from '../../../services/ApiClient'
import type { SurveyShareRole, SurveyTemplate } from '../../../lib/api-types'
import { initials } from './builderUtils'
import { faint, muted, strong, useIsDark } from './fields'

interface Props {
  template: SurveyTemplate
  onChange: (t: SurveyTemplate) => void
  onClose: () => void
}

function errorText(err: unknown, fallback: string): string {
  const m = (err as { message?: unknown })?.message
  if (Array.isArray(m)) return m.join(', ')
  return typeof m === 'string' ? m : fallback
}

function Avatar({ name, email }: { name: string | null; email: string }) {
  return (
    <span className="w-9 h-9 rounded-full flex items-center justify-center text-caption font-medium bg-neutral-800 text-white flex-shrink-0">
      {initials(name, email)}
    </span>
  )
}

export default function ShareDialog({ template, onChange, onClose }: Props) {
  const isDark = useIsDark()
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<SurveyShareRole>('EDIT')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async (fn: () => Promise<SurveyTemplate>, fallback: string) => {
    setBusy(true)
    setError(null)
    try {
      onChange(await fn())
      return true
    } catch (err) {
      setError(errorText(err, fallback))
      return false
    } finally {
      setBusy(false)
    }
  }

  const add = async () => {
    const e = email.trim()
    if (!e) return
    if (await run(() => apiClient.shareSurveyTemplate(template.id, e, role), 'Could not share')) setEmail('')
  }

  const remove = (userId: string) =>
    run(async () => {
      await apiClient.unshareSurveyTemplate(template.id, userId)
      return { ...template, shares: template.shares.filter((s) => s.userId !== userId) }
    }, 'Could not remove access')

  const added = (iso: string) => `Added ${new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`

  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Share template">
      <div className={`absolute inset-0 ${isDark ? 'bg-black/60' : 'bg-black/30'}`} onClick={onClose} />
      <div className="relative card-elevated w-full max-w-lg p-6">
        <h2 className={`text-heading font-semibold ${strong(isDark)}`}>Share "{template.name}"</h2>
        <p className={`text-body-sm mt-1 mb-5 ${muted(isDark)}`}>
          People you add see this template under <em>Shared with me</em>. Projects that already use it keep their own copy.
        </p>

        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void add()
          }}
        >
          <input
            className="input-field"
            type="email"
            placeholder="Email address"
            aria-label="Email address"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <select
            className="input-field !w-auto"
            aria-label="Role"
            value={role}
            onChange={(e) => setRole(e.target.value as SurveyShareRole)}
          >
            <option value="EDIT">Can edit</option>
            <option value="USE">Can use</option>
          </select>
          <button type="submit" className="btn-primary" disabled={busy || !email.trim()}>
            Add
          </button>
        </form>
        {error && <p className="text-body-sm text-red-600 mt-2">{error}</p>}

        <div className={`text-caption font-medium uppercase tracking-wider mt-6 mb-2 ${faint(isDark)}`}>
          People with access
        </div>
        <ul className="space-y-3">
          <li className="flex items-center gap-3">
            <Avatar name={template.owner.name} email={template.owner.email} />
            <span className={`flex-1 text-body ${strong(isDark)}`}>
              {template.owner.name || template.owner.email} <span className={faint(isDark)}>(you)</span>
            </span>
            <span className={`text-body-sm ${muted(isDark)}`}>Owner</span>
          </li>
          {template.shares.map((s) => (
            <li key={s.userId} className="flex items-center gap-3">
              <Avatar name={s.user.name} email={s.user.email} />
              <span className="flex-1 min-w-0">
                <span className={`block text-body truncate ${strong(isDark)}`}>{s.user.name || s.user.email}</span>
                <span className={`block text-caption ${faint(isDark)}`}>{added(s.createdAt)}</span>
              </span>
              <select
                className="input-field !w-auto !py-1.5"
                aria-label={`Role of ${s.user.name || s.user.email}`}
                value={s.role}
                disabled={busy}
                onChange={(e) =>
                  void run(
                    () => apiClient.updateSurveyTemplateShare(template.id, s.userId, e.target.value as SurveyShareRole),
                    'Could not change the role',
                  )
                }
              >
                <option value="EDIT">Can edit</option>
                <option value="USE">Can use</option>
              </select>
              <button
                type="button"
                className={`p-1.5 rounded-lg ${muted(isDark)} hover:text-red-600`}
                title="Remove access"
                aria-label={`Remove ${s.user.name || s.user.email}`}
                disabled={busy}
                onClick={() => void remove(s.userId)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>

        <div
          className={`mt-6 p-4 rounded-xl text-body-sm space-y-1.5 ${
            isDark ? 'bg-surface-dark-tertiary text-content-inverse-secondary' : 'bg-surface-secondary text-content-secondary'
          }`}
        >
          <p>
            <strong className={strong(isDark)}>Can edit</strong>: change pages and components, duplicate, use in their
            projects.
          </p>
          <p>
            <strong className={strong(isDark)}>Can use</strong>: pick it for their projects and duplicate it; read-only.
          </p>
          <p>Only you can share, unshare or delete. Sharing never shows anyone your participants' answers.</p>
        </div>

        <button type="button" className="btn-secondary w-full mt-5" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  )
}
