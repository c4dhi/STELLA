/**
 * The participant's view of one survey component (#1185). Neutral by rule
 * (#1184): nothing pre-selected, a slider has no handle and no value until
 * the participant sets one, and no error shows until they press Continue
 * (the caller passes the server's errors in only then).
 */
import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { Check } from 'lucide-react'
import type {
  ConsentComponent,
  FreeTextComponent,
  ImageComponent,
  MatrixComponent,
  MultipleChoiceComponent,
  NumberComponent,
  SingleChoiceComponent,
  SliderComponent,
  SurveyComponent,
} from '../settings/SurveyBuilder/surveyContent'
import type { SurveyAnswerProblem, SurveyAnswerValue, SurveyAnswers, SurveyRunTexts } from '../../lib/api-types'
import { apiClient } from '../../services/ApiClient'
import SurveyMarkdown from './SurveyMarkdown'

/** What "No answer" is sent as. */
export const NO_ANSWER = '__no_answer__'

export interface ComponentProps {
  component: SurveyComponent
  answers: SurveyAnswers
  /** undefined removes the answer (nothing is sent for it). */
  setAnswer: (key: string, value: SurveyAnswerValue | undefined) => void
  errors: Record<string, SurveyAnswerProblem>
  texts: SurveyRunTexts
  showNoAnswer: boolean
  onDeclineConsent: (componentId: string) => void
}

const muted = 'text-content-secondary dark:text-content-inverse-secondary'
const faint = 'text-content-tertiary dark:text-content-inverse-tertiary'
const box =
  'border border-border dark:border-border-dark bg-white dark:bg-surface-dark-secondary'
const selectedBox =
  'border-neutral-900 dark:border-white ring-1 ring-neutral-900 dark:ring-white'

function problemText(p: SurveyAnswerProblem | undefined, texts: SurveyRunTexts): string | null {
  if (!p) return null
  return p === 'required' ? texts.required : 'Please check this answer.'
}

function ErrorText({ id, text }: { id: string; text: string | null }) {
  if (!text) return null
  return (
    <p id={id} role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">
      {text}
    </p>
  )
}

function QuestionShell({
  id,
  question,
  help,
  error,
  children,
}: {
  id: string
  question: string
  help?: string
  error: string | null
  children: ReactNode
}) {
  return (
    <fieldset className="min-w-0" aria-describedby={error ? `${id}-error` : undefined}>
      <legend className="text-base font-medium text-content dark:text-content-inverse mb-1">{question}</legend>
      {help && <p className={`text-sm mb-3 ${muted}`}>{help}</p>}
      {!help && <div className="mb-2" />}
      {children}
      <ErrorText id={`${id}-error`} text={error} />
    </fieldset>
  )
}

/** A small "No answer" choice for optional and reminder questions. */
function NoAnswerToggle({ pressed, label, onToggle }: { pressed: boolean; label: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onToggle}
      className={`mt-2 text-sm underline-offset-2 ${pressed ? 'font-medium text-content dark:text-content-inverse underline' : `${faint} underline`}`}
    >
      {label}
    </button>
  )
}

function allowsNoAnswer(c: { answer: string }, showNoAnswer: boolean): boolean {
  return showNoAnswer && c.answer !== 'required'
}

// ─── Components ─────────────────────────────────────────────────────────────

function ImageBlock({ c }: { c: ImageComponent }) {
  if (!c.imageId) return null
  return (
    <figure>
      <img src={apiClient.surveyImageUrl(c.imageId)} alt={c.alt} className="w-full rounded-xl" />
      {c.caption && <figcaption className={`mt-2 text-sm ${muted}`}>{c.caption}</figcaption>}
    </figure>
  )
}

function ConsentBlock({ component: c, answers, setAnswer, errors, texts, onDeclineConsent }: ComponentProps & { component: ConsentComponent }) {
  const [confirming, setConfirming] = useState(false)
  const checked = answers[c.id] === true
  const error = problemText(errors[c.id], texts)
  return (
    <div>
      {c.text && (
        <div className={`rounded-xl p-4 text-sm max-h-80 overflow-y-auto ${box} ${muted}`}>
          <SurveyMarkdown text={c.text} />
        </div>
      )}
      <label className="mt-4 flex items-start gap-3 cursor-pointer text-content dark:text-content-inverse">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => setAnswer(c.id, e.target.checked ? true : undefined)}
          aria-describedby={error ? `${c.id}-error` : undefined}
          className="mt-0.5 w-5 h-5 rounded border-border-secondary text-neutral-900 focus:ring-neutral-900"
        />
        <span>{c.checkboxLabel}</span>
      </label>
      <ErrorText id={`${c.id}-error`} text={error} />
      {!confirming ? (
        <button type="button" onClick={() => setConfirming(true)} className={`mt-3 text-sm underline ${faint}`}>
          I don't agree
        </button>
      ) : (
        <div role="group" aria-label="Confirm not taking part" className={`mt-3 rounded-xl p-4 ${box}`}>
          <p className="text-sm text-content dark:text-content-inverse">
            If you don't agree, you won't take part and the survey ends here.
          </p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => setConfirming(false)}
              className={`flex-1 py-2 rounded-lg text-sm ${box}`}
            >
              Go back
            </button>
            <button
              type="button"
              onClick={() => onDeclineConsent(c.id)}
              className="flex-1 py-2 rounded-lg text-sm bg-neutral-900 text-white dark:bg-white dark:text-neutral-900"
            >
              I don't agree
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function OptionRow({
  type,
  name,
  checked,
  label,
  onChange,
}: {
  type: 'radio' | 'checkbox'
  name: string
  checked: boolean
  label: string
  onChange: (checked: boolean) => void
}) {
  return (
    <label
      className={`flex items-center gap-3 px-4 py-3 rounded-xl cursor-pointer transition-colors ${box} ${checked ? selectedBox : ''}`}
    >
      <input
        type={type}
        name={name}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className={`w-4 h-4 ${type === 'checkbox' ? 'rounded-sm' : ''} text-neutral-900 focus:ring-neutral-900`}
      />
      <span className="text-content dark:text-content-inverse">{label}</span>
    </label>
  )
}

function SingleChoice({ component: c, answers, setAnswer, errors, texts, showNoAnswer }: ComponentProps & { component: SingleChoiceComponent }) {
  const v = answers[c.id]
  return (
    <QuestionShell id={c.id} question={c.question} help={c.help} error={problemText(errors[c.id], texts)}>
      <div className="space-y-2">
        {c.options.map((o) => (
          <OptionRow key={o.id} type="radio" name={c.id} checked={v === o.id} label={o.label} onChange={() => setAnswer(c.id, o.id)} />
        ))}
        {allowsNoAnswer(c, showNoAnswer) && (
          <OptionRow type="radio" name={c.id} checked={v === NO_ANSWER} label={texts.noAnswer} onChange={() => setAnswer(c.id, NO_ANSWER)} />
        )}
      </div>
    </QuestionShell>
  )
}

function MultipleChoice({ component: c, answers, setAnswer, errors, texts, showNoAnswer }: ComponentProps & { component: MultipleChoiceComponent }) {
  const v = answers[c.id]
  const selected = Array.isArray(v) ? v : []
  const toggle = (id: string, on: boolean) => {
    // Kept in the order the options are shown.
    const next = c.options.map((o) => o.id).filter((oid) => (oid === id ? on : selected.includes(oid)))
    setAnswer(c.id, next.length ? next : undefined)
  }
  return (
    <QuestionShell id={c.id} question={c.question} help={c.help} error={problemText(errors[c.id], texts)}>
      <div className="space-y-2">
        {c.options.map((o) => (
          <OptionRow key={o.id} type="checkbox" name={c.id} checked={selected.includes(o.id)} label={o.label} onChange={(on) => toggle(o.id, on)} />
        ))}
        {allowsNoAnswer(c, showNoAnswer) && (
          <OptionRow
            type="checkbox"
            name={c.id}
            checked={v === NO_ANSWER}
            label={texts.noAnswer}
            onChange={(on) => setAnswer(c.id, on ? NO_ANSWER : undefined)}
          />
        )}
      </div>
    </QuestionShell>
  )
}

function Matrix({ component: c, answers, setAnswer, errors, texts, showNoAnswer }: ComponentProps & { component: MatrixComponent }) {
  const noAnswer = allowsNoAnswer(c, showNoAnswer)
  const first = c.pointLabels[0] ?? ''
  const last = c.pointLabels[c.points - 1] ?? ''
  return (
    <fieldset className="min-w-0">
      <legend className="text-base font-medium text-content dark:text-content-inverse mb-1">{c.question}</legend>
      {c.help && <p className={`text-sm mb-1 ${muted}`}>{c.help}</p>}
      <div className="space-y-5 mt-3">
        {c.rows.map((r) => {
          const key = `${c.id}.${r.id}`
          const v = answers[key]
          const error = problemText(errors[key], texts)
          return (
            <div key={r.id}>
              <p id={`${key}-label`} className={`text-sm mb-2 ${muted}`}>{r.label}</p>
              <div role="radiogroup" aria-labelledby={`${key}-label`} className="flex gap-1.5">
                {Array.from({ length: c.points }, (_, i) => {
                  const label = c.pointLabels[i]
                  const on = v === i
                  return (
                    <button
                      key={i}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      aria-label={label ? `${i + 1} · ${label}` : String(i + 1)}
                      onClick={() => setAnswer(key, i)}
                      className={`flex-1 min-w-0 h-11 rounded-lg text-sm transition-colors ${
                        on
                          ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 border border-neutral-900 dark:border-white'
                          : `${box} text-content dark:text-content-inverse`
                      }`}
                    >
                      {i + 1}
                    </button>
                  )
                })}
              </div>
              <div className={`mt-1.5 flex items-start justify-between gap-2 text-xs ${faint}`}>
                <span className="flex-1">{first}</span>
                {noAnswer && (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={v === NO_ANSWER}
                    aria-label={`${texts.noAnswer}: ${r.label}`}
                    onClick={() => setAnswer(key, NO_ANSWER)}
                    className={`shrink-0 underline underline-offset-2 ${v === NO_ANSWER ? 'font-medium text-content dark:text-content-inverse' : ''}`}
                  >
                    {texts.noAnswer}
                  </button>
                )}
                <span className="flex-1 text-right">{last}</span>
              </div>
              <ErrorText id={`${key}-error`} text={error} />
            </div>
          )
        })}
      </div>
    </fieldset>
  )
}

function FreeText({ component: c, answers, setAnswer, errors, texts, showNoAnswer }: ComponentProps & { component: FreeTextComponent }) {
  const v = answers[c.id]
  const text = typeof v === 'string' && v !== NO_ANSWER ? v : ''
  const props = {
    id: `${c.id}-input`,
    'aria-label': c.question,
    value: text,
    maxLength: c.maxLength,
    onChange: (e: { target: { value: string } }) => setAnswer(c.id, e.target.value === '' ? undefined : e.target.value),
    className: `w-full rounded-xl px-4 py-3 text-content dark:text-content-inverse ${box} focus:outline-none focus:ring-2 focus:ring-neutral-900`,
  }
  return (
    <QuestionShell id={c.id} question={c.question} help={c.help} error={problemText(errors[c.id], texts)}>
      {c.multiline ? <textarea rows={4} {...props} /> : <input type="text" {...props} />}
      {allowsNoAnswer(c, showNoAnswer) && (
        <NoAnswerToggle pressed={v === NO_ANSWER} label={texts.noAnswer} onToggle={() => setAnswer(c.id, v === NO_ANSWER ? undefined : NO_ANSWER)} />
      )}
    </QuestionShell>
  )
}

function NumberQuestion({ component: c, answers, setAnswer, errors, texts, showNoAnswer }: ComponentProps & { component: NumberComponent }) {
  const v = answers[c.id]
  const [raw, setRaw] = useState(typeof v === 'number' ? String(v) : '')
  return (
    <QuestionShell id={c.id} question={c.question} help={c.help} error={problemText(errors[c.id], texts)}>
      <div className="flex items-center gap-2">
        <input
          type="number"
          inputMode={c.integer ? 'numeric' : 'decimal'}
          aria-label={c.question}
          min={c.min}
          max={c.max}
          step={c.integer ? 1 : 'any'}
          value={v === NO_ANSWER ? '' : raw}
          onChange={(e) => {
            setRaw(e.target.value)
            const n = e.target.value.trim() === '' ? NaN : Number(e.target.value)
            setAnswer(c.id, Number.isFinite(n) ? n : undefined)
          }}
          className={`w-40 rounded-xl px-4 py-3 text-content dark:text-content-inverse ${box} focus:outline-none focus:ring-2 focus:ring-neutral-900`}
        />
        {c.unit && <span className={muted}>{c.unit}</span>}
      </div>
      {allowsNoAnswer(c, showNoAnswer) && (
        <NoAnswerToggle
          pressed={v === NO_ANSWER}
          label={texts.noAnswer}
          onToggle={() => {
            setRaw('')
            setAnswer(c.id, v === NO_ANSWER ? undefined : NO_ANSWER)
          }}
        />
      )}
    </QuestionShell>
  )
}

function snap(c: SliderComponent, raw: number): number {
  const steps = Math.round((raw - c.min) / c.step)
  const v = c.min + steps * c.step
  // Avoid 0.30000000000000004 from float steps.
  const decimals = (String(c.step).split('.')[1] ?? '').length
  return Math.min(c.max, Math.max(c.min, Number(v.toFixed(decimals))))
}

/**
 * A slider with no handle and no value until the participant taps or drags
 * it. Nothing is sent for it until then.
 */
function Slider({ component: c, answers, setAnswer, errors, texts, showNoAnswer }: ComponentProps & { component: SliderComponent }) {
  const v = answers[c.id]
  const value = typeof v === 'number' ? v : null
  const trackRef = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)

  const fromPointer = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
    setAnswer(c.id, snap(c, c.min + ratio * (c.max - c.min)))
  }
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    dragging.current = true
    e.currentTarget.setPointerCapture?.(e.pointerId)
    fromPointer(e.clientX)
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (dragging.current) fromPointer(e.clientX)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Keys move a value the participant has set; they never invent one.
    if (value === null) return
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') setAnswer(c.id, snap(c, value + c.step))
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') setAnswer(c.id, snap(c, value - c.step))
    else return
    e.preventDefault()
  }
  const pct = value === null ? 0 : ((value - c.min) / (c.max - c.min)) * 100

  return (
    <QuestionShell id={c.id} question={c.question} help={c.help} error={problemText(errors[c.id], texts)}>
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label={c.question}
        aria-valuemin={c.min}
        aria-valuemax={c.max}
        aria-valuenow={value ?? undefined}
        aria-valuetext={value === null ? 'Not answered: tap or drag to answer' : String(value)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => (dragging.current = false)}
        onPointerCancel={() => (dragging.current = false)}
        onKeyDown={onKeyDown}
        className="relative h-10 flex items-center cursor-pointer touch-none select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900 rounded-full"
      >
        <div className="w-full h-2 rounded-full bg-neutral-200 dark:bg-neutral-700" />
        {value !== null && (
          <div
            data-testid="slider-handle"
            className="absolute top-1/2 w-6 h-6 -mt-3 -ml-3 rounded-full bg-neutral-900 dark:bg-white shadow"
            style={{ left: `${pct}%` }}
          />
        )}
      </div>
      <div className={`flex justify-between gap-2 text-xs ${faint}`}>
        <span className="flex-1">{c.minLabel}</span>
        <span className="shrink-0">{value === null ? 'tap or drag to answer' : value}</span>
        <span className="flex-1 text-right">{c.maxLabel}</span>
      </div>
      {allowsNoAnswer(c, showNoAnswer) && (
        <NoAnswerToggle pressed={v === NO_ANSWER} label={texts.noAnswer} onToggle={() => setAnswer(c.id, v === NO_ANSWER ? undefined : NO_ANSWER)} />
      )}
    </QuestionShell>
  )
}

export function SurveyComponentView(props: ComponentProps) {
  const c = props.component
  switch (c.type) {
    case 'text':
      return <SurveyMarkdown text={c.body} className="text-content dark:text-content-inverse" />
    case 'image':
      return <ImageBlock c={c} />
    case 'consent':
      return <ConsentBlock {...props} component={c} />
    case 'single_choice':
      return <SingleChoice {...props} component={c} />
    case 'multiple_choice':
      return <MultipleChoice {...props} component={c} />
    case 'matrix':
      return <Matrix {...props} component={c} />
    case 'free_text':
      return <FreeText {...props} component={c} />
    case 'number':
      return <NumberQuestion {...props} component={c} />
    case 'slider':
      return <Slider {...props} component={c} />
  }
}

/** For the finished screen's tick. */
export function DoneMark() {
  return (
    <div className="w-14 h-14 rounded-full bg-emerald-100 dark:bg-emerald-500/10 flex items-center justify-center mb-4">
      <Check className="w-7 h-7 text-emerald-600 dark:text-emerald-400" />
    </div>
  )
}
