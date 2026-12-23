import { AlertTriangle } from 'lucide-react'

/** Shown under a participant code: it belongs in the survey, not on Prolific. */
export default function ProlificWarning() {
  return (
    <p className="mt-4 flex items-center justify-center gap-3 rounded-xl border-2 border-amber-400 bg-amber-400/15 px-4 py-3 text-base font-medium text-amber-200">
      <AlertTriangle className="w-6 h-6 flex-shrink-0 text-amber-400" />
      <span>
        Please do <strong className="font-bold text-amber-400 underline underline-offset-4">NOT</strong> enter this code on Prolific.
      </span>
    </p>
  )
}
