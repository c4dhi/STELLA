/**
 * The project setting for whether participants get a code to copy into a
 * survey: their participant name once the session completes, `t-<name>` at
 * the time limit, `c-<name>` on a connection error and `f-<name>` for any
 * other problem they report from Help & Support.
 */
import { Ticket, EyeOff } from 'lucide-react'
import { choiceCardClass, SelectedBadge } from './wizardChoice'

const OPTIONS = [
  { shows: false, label: 'No codes', text: 'The end screens only thank the participant.', Icon: EyeOff },
  { shows: true, label: 'Show codes', text: 'Participants copy a code into your survey.', Icon: Ticket },
] as const

export default function ParticipantCodesSetting({
  shows,
  onChange,
  disabled,
  isDark,
}: {
  shows: boolean
  onChange: (shows: boolean) => void
  disabled?: boolean
  isDark: boolean
}) {
  const muted = isDark ? 'text-zinc-400' : 'text-neutral-500'
  return (
    <div>
      <div className="flex items-center gap-2 mb-3">
        <Ticket className={`w-4 h-4 ${muted}`} />
        <label className={`text-xs font-medium uppercase tracking-wider ${muted}`}>Participant codes</label>
      </div>
      <p className={`text-sm mb-4 ${muted}`}>For studies that check participation in a survey</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {OPTIONS.map(({ shows: value, label, text, Icon }) => {
          const selected = shows === value
          return (
            <button
              key={label}
              type="button"
              onClick={() => onChange(value)}
              disabled={disabled}
              aria-pressed={selected}
              className={`relative p-3 rounded-xl text-left transition-all duration-200 disabled:opacity-60 disabled:cursor-not-allowed ${choiceCardClass(selected, isDark)}`}
            >
              {selected && <SelectedBadge isDark={isDark} className="absolute top-3 right-3" />}
              <div className="flex items-center gap-2 pr-6">
                <Icon className={`w-4 h-4 ${selected ? (isDark ? 'text-violet-400' : 'text-neutral-900') : muted}`} />
                <span className={`text-sm font-medium ${isDark ? 'text-zinc-100' : 'text-neutral-900'}`}>{label}</span>
              </div>
              <p className={`text-xs mt-1 ${isDark ? 'text-zinc-500' : 'text-neutral-500'}`}>{text}</p>
            </button>
          )
        })}
      </div>
      <p className={`mt-3 text-xs ${isDark ? 'text-zinc-500' : 'text-neutral-500'}`}>
        The completion code is the participant's name. A prefix says what went wrong: t- time limit,
        c- connection error, f- any other problem (from Help &amp; Support).
      </p>
    </div>
  )
}
