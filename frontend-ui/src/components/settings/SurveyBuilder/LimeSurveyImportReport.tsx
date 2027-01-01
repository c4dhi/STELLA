/** What a LimeSurvey import brought over, and what it didn't (#1192). */
import type { LssImportReport, SurveyTemplate } from '../../../lib/api-types'
import { faint, muted, strong, useIsDark } from './fields'

interface Props {
  template: SurveyTemplate
  report: LssImportReport
  onOpen: () => void
  onClose: () => void
}

export default function LimeSurveyImportReport({ template, report, onOpen, onClose }: Props) {
  const isDark = useIsDark()
  const pages = template.content.pages.length
  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="LimeSurvey import">
      <div className={`absolute inset-0 ${isDark ? 'bg-black/60' : 'bg-black/30'}`} onClick={onClose} />
      <div className="relative card-elevated w-full max-w-xl p-6 max-h-[85vh] overflow-y-auto">
        <h2 className={`text-heading font-semibold ${strong(isDark)}`}>Imported "{template.name}"</h2>
        <p className={`text-body-sm mt-1 ${muted(isDark)}`}>
          {report.imported} {report.imported === 1 ? 'question' : 'questions'} on {pages} {pages === 1 ? 'page' : 'pages'}. Check the
          template before you use it: nothing below changes until you edit it.
        </p>

        {report.skipped.length > 0 && (
          <section className="mt-5" aria-label="Not imported">
            <h3 className={`text-body font-semibold ${strong(isDark)}`}>Not imported ({report.skipped.length})</h3>
            <ul className="mt-2 space-y-1.5">
              {report.skipped.map((s, i) => (
                <li key={i} className={`text-body-sm ${muted(isDark)}`}>
                  <span className="font-mono">{s.code}</span> · {s.type}: {s.reason}
                </li>
              ))}
            </ul>
          </section>
        )}

        {report.notes.length > 0 && (
          <section className="mt-5" aria-label="Changed on the way">
            <h3 className={`text-body font-semibold ${strong(isDark)}`}>Changed on the way</h3>
            <ul className="mt-2 space-y-1.5">
              {report.notes.map((n, i) => (
                <li key={i} className={`text-body-sm ${muted(isDark)}`}>
                  {n.code && <span className="font-mono">{n.code}: </span>}
                  {n.note}
                </li>
              ))}
            </ul>
          </section>
        )}

        <p className={`text-caption mt-5 ${faint(isDark)}`}>This list is shown once; it isn't kept with the template.</p>
        <div className="flex gap-2 mt-4">
          <button type="button" className="btn-secondary flex-1" onClick={onClose}>
            Close
          </button>
          <button type="button" className="btn-primary flex-1" onClick={onOpen}>
            Open in the builder
          </button>
        </div>
      </div>
    </div>
  )
}
