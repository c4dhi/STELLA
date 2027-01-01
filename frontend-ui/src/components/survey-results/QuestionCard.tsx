/** One question's answers (#1188): choice counts, a matrix's rows, a number's spread, or the free texts. */
import { useState, type ReactNode } from 'react'
import type { SurveyQuestionSummary } from '../../lib/api-types'

const TYPE_LABELS: Record<SurveyQuestionSummary['type'], string> = {
  single_choice: 'single choice',
  multiple_choice: 'multiple choice',
  matrix: 'matrix',
  free_text: 'free text',
  number: 'number',
  slider: 'slider',
}

/** Red to green across a scale, like the mockup's Likert bars. */
function pointColour(i: number, points: number): string {
  const scale = ['bg-red-400', 'bg-red-200', 'bg-zinc-200', 'bg-emerald-200', 'bg-emerald-500']
  if (points <= 1) return scale[2]
  return scale[Math.round((i / (points - 1)) * (scale.length - 1))]
}

export default function QuestionCard({ q, index, isDark }: { q: SurveyQuestionSummary; index: number; isDark: boolean }) {
  const muted = isDark ? 'text-content-inverse-secondary' : 'text-content-secondary'
  const faint = isDark ? 'text-content-inverse-tertiary' : 'text-content-tertiary'
  const strong = isDark ? 'text-content-inverse' : 'text-content'
  const track = isDark ? 'bg-zinc-700' : 'bg-zinc-200'
  const ink = isDark ? 'bg-zinc-200' : 'bg-zinc-900'
  const [allTexts, setAllTexts] = useState(false)

  const range = (q.type === 'slider' || q.type === 'number') && q.min !== null && q.max !== null ? ` ${q.min}–${q.max}` : ''
  const meta = [`Q${index + 1} · ${TYPE_LABELS[q.type]}${range}`, `n = ${q.n}`, q.conditional ? 'shown on a condition' : '', q.noAnswer ? `${q.noAnswer} no answer` : '']
    .filter(Boolean)
    .join(' · ')

  let body: ReactNode = null
  if (q.type === 'single_choice' || q.type === 'multiple_choice') {
    // As a share of those who answered, so a multiple choice's bars can add up to more than 100%.
    const of = Math.max(1, q.n)
    body = (
      <ul className="space-y-2.5">
        {q.options.map((o) => (
          <li key={o.id}>
            <div className={`flex justify-between text-body-sm ${strong}`}>
              <span>{o.label}</span>
              <span className="tabular-nums">{o.count}</span>
            </div>
            <div className={`h-1.5 rounded-full mt-1 ${track}`}>
              <div className={`h-1.5 rounded-full ${ink}`} style={{ width: `${(o.count / of) * 100}%` }} />
            </div>
          </li>
        ))}
      </ul>
    )
  } else if (q.type === 'matrix') {
    body = (
      <div className="space-y-3">
        {q.rows.map((r) => (
          <div key={r.id}>
            <div className={`text-body-sm ${strong}`}>
              {r.label} <span className={faint}>{r.mean !== null ? `M ${r.mean}` : 'no answers'}</span>
            </div>
            <div className={`flex h-2.5 rounded-full overflow-hidden mt-1 ${track}`} aria-label={`${r.label}: ${r.counts.join(', ')}`}>
              {r.counts.map((c, i) =>
                c ? <div key={i} className={pointColour(i, q.points)} style={{ width: `${(c / r.n) * 100}%` }} title={`${i + 1}: ${c}`} /> : null,
              )}
            </div>
          </div>
        ))}
        <div className={`flex justify-between text-caption ${faint}`}>
          <span>{q.pointLabels[0]}</span>
          <span>{q.pointLabels[q.points - 1]}</span>
        </div>
      </div>
    )
  } else if (q.type === 'number' || q.type === 'slider') {
    const top = Math.max(1, ...q.bins.map((b) => b.count))
    body = (
      <div>
        <div className="flex items-end gap-1 h-24">
          {q.bins.map((b, i) => (
            <div
              key={i}
              className={`flex-1 rounded-t ${b.count ? (isDark ? 'bg-zinc-300' : 'bg-zinc-600') : track}`}
              style={{ height: `${Math.max(4, (b.count / top) * 100)}%` }}
              title={`${b.from}${b.to !== b.from ? `–${b.to}` : ''}: ${b.count}`}
            />
          ))}
        </div>
        <div className={`flex justify-between text-caption mt-1 ${faint}`}>
          <span>{q.min ?? ''}</span>
          <span>{q.stats ? `M ${q.stats.mean}${q.stats.sd !== null ? ` · SD ${q.stats.sd}` : ''} · median ${q.stats.median}` : 'no answers'}</span>
          <span>{q.max ?? ''}</span>
        </div>
      </div>
    )
  } else if (q.type === 'free_text') {
    const shown = allTexts ? q.texts : q.texts.slice(0, 5)
    body = (
      <div>
        {q.texts.length ? (
          <ul className={`space-y-1.5 text-body-sm ${strong}`}>
            {shown.map((t, i) => (
              <li key={i} className="line-clamp-3">“{t}”</li>
            ))}
          </ul>
        ) : (
          <p className={`text-body-sm ${faint}`}>No answers yet.</p>
        )}
        {q.texts.length > 5 && (
          <button type="button" className={`text-caption underline mt-2 ${muted}`} onClick={() => setAllTexts(!allTexts)}>
            {allTexts ? 'Show fewer' : `Show all ${q.texts.length}${q.n > q.texts.length ? ` of ${q.n}` : ''}`}
          </button>
        )}
      </div>
    )
  }

  return (
    <article className="card p-5">
      <p className={`text-caption ${faint}`}>{meta}</p>
      <h4 className={`text-body font-medium mt-1 mb-3 ${strong}`}>{q.question}</h4>
      {body}
    </article>
  )
}
