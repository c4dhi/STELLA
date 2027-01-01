/** Words and colours the survey results (#1188) use for outcomes and session endings. */

export const OUTCOME_LABELS: Record<string, string> = {
  completed: 'Completed',
  failed: 'Failed',
  dropped_out: 'Dropped out',
  screened_out: 'Screened out',
  declined_consent: 'Declined consent',
  in_session: 'In session',
  in_progress: 'In progress',
}

/** The `.badge-*` class for an outcome. */
export const OUTCOME_BADGES: Record<string, string> = {
  completed: 'badge-success',
  failed: 'badge-error',
  dropped_out: 'badge-neutral',
  screened_out: 'badge-warning',
  declined_consent: 'badge-warning',
  in_session: 'badge-primary',
  in_progress: 'badge-neutral',
}

export const ENDING_LABELS: Record<string, string> = {
  completed: 'Completed',
  time_limit: 'Time limit',
  connection_lost: 'Connection lost',
  agent_error: 'Agent error',
  left: 'Participant left',
  running: 'Still running',
}

/** In the order the mockup lists them, with the bar colour of each. */
export const ENDING_COLOURS: [string, string][] = [
  ['completed', 'bg-emerald-500'],
  ['time_limit', 'bg-amber-400'],
  ['connection_lost', 'bg-red-500'],
  ['agent_error', 'bg-red-300'],
  ['left', 'bg-zinc-400'],
  ['running', 'bg-primary-400'],
]

export const outcomeLabel = (o: string | null) => (o ? OUTCOME_LABELS[o] ?? o : '—')
export const endingLabel = (e: string | null) => (e ? ENDING_LABELS[e] ?? e : '—')

/** 9:42 for 582 seconds. */
export function clock(seconds: number | null): string {
  if (seconds === null) return '—'
  const s = Math.round(seconds)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** "Connection lost at 4:10", "Completed", or "no session". */
export function sessionEndedText(ending: string | null, seconds: number | null): string {
  if (!ending) return 'no session'
  if (ending === 'completed' || ending === 'time_limit' || seconds === null) return endingLabel(ending)
  return `${endingLabel(ending)} at ${clock(seconds)}`
}

export const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : '—')
