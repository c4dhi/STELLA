/** Shown when a save is refused because someone saved a newer version (#1184). */
import type { Conflict } from './SurveyEditorModal'
import { useIsDark } from './fields'

interface Props {
  conflict: Conflict
  onLoad: () => void
  onCopyFirst: () => void
}

export default function ConflictBanner({ conflict, onLoad, onCopyFirst }: Props) {
  const isDark = useIsDark()
  return (
    <div
      role="alert"
      className={`flex gap-4 p-4 rounded-xl border ${
        isDark ? 'bg-amber-500/10 border-amber-500/30 text-amber-200' : 'bg-amber-50 border-amber-300 text-amber-900'
      }`}
    >
      <span
        aria-hidden
        className={`w-8 h-8 rounded-full flex items-center justify-center font-semibold flex-shrink-0 ${
          isDark ? 'bg-amber-500/30' : 'bg-amber-200'
        }`}
      >
        !
      </span>
      <div className="flex-1">
        <p className="text-body font-semibold">{conflict.who} saved a newer version while you were editing</p>
        <p className="text-body-sm mt-1">
          Your changes weren't saved. Version {conflict.version} is the latest.
        </p>
        <div className="flex flex-wrap gap-2 mt-3">
          <button type="button" className="btn-primary" onClick={onLoad}>
            Load version {conflict.version}
          </button>
          <button type="button" className="btn-secondary" onClick={onCopyFirst}>
            Copy my changes first
          </button>
        </div>
        <p className="text-caption mt-2">
          "Copy my changes first" keeps your edited version open next to version {conflict.version}, so you can add
          them again.
        </p>
      </div>
    </div>
  )
}
