/** Right panel: properties of the selected component (#1184). */
import { useState } from 'react'
import { apiClient } from '../../../services/ApiClient'
import type { AnswerRule, ItemOrder, SurveyComponent } from './surveyContent'
import { COMPONENT_LABELS, resizePointLabels, type ConditionTarget } from './builderUtils'
import ConditionEditor from './ConditionEditor'
import { Field, NumberInput, OptionListEditor, Segmented, Toggle, faint, strong, useIsDark } from './fields'

interface Props {
  component: SurveyComponent
  questionNumber?: number
  targets: ConditionTarget[]
  onChange: (c: SurveyComponent) => void
  onDelete: () => void
  readOnly: boolean
  /**
   * Whether this question may be the reason for stopping (#1186): a choice or
   * free-text question on a page after the session. Turning it on here turns
   * it off on any other question.
   */
  canBeStopReason?: boolean
  onStopReason?: (on: boolean) => void
}

const ANSWER_OPTIONS: { value: AnswerRule; label: string }[] = [
  { value: 'optional', label: 'Optional' },
  { value: 'reminder', label: 'Reminder' },
  { value: 'required', label: 'Required' },
]

function OrderSelect({ value, onChange, label }: { value: ItemOrder; onChange: (v: ItemOrder) => void; label: string }) {
  return (
    <Field
      label={label}
      hint="As entered keeps validated scales intact. Shuffled is per participant; the order each one saw goes into the export."
    >
      <select className="input-field" value={value} onChange={(e) => onChange(e.target.value as ItemOrder)}>
        <option value="as_entered">As entered</option>
        <option value="shuffle">Shuffled for each participant</option>
      </select>
    </Field>
  )
}

export default function ComponentProperties({ component: c, questionNumber, targets, onChange, onDelete, readOnly, canBeStopReason, onStopReason }: Props) {
  const isDark = useIsDark()
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)

  const set = (patch: Partial<SurveyComponent>) => onChange({ ...c, ...patch } as SurveyComponent)

  const questionFields =
    'question' in c ? (
      <>
        <Field label="Question">
          <textarea
            className="input-field"
            rows={2}
            value={c.question}
            onChange={(e) => set({ question: e.target.value })}
          />
        </Field>
        <Field label="Help text">
          <input
            className="input-field"
            value={c.help ?? ''}
            onChange={(e) => set({ help: e.target.value || undefined })}
          />
        </Field>
      </>
    ) : null

  const answerField =
    'answer' in c ? (
      <div className="mb-4">
        <span className={`block text-body-sm font-medium mb-1.5 ${strong(isDark)}`}>Answer</span>
        <Segmented ariaLabel="Answer" value={c.answer} options={ANSWER_OPTIONS} onChange={(v) => set({ answer: v })} />
        <p className={`text-caption mt-1.5 ${faint(isDark)}`}>
          Optional by default. Reminder asks once and lets them go on; Required doesn't.
        </p>
      </div>
    ) : null

  const uploadImage = async (file: File) => {
    setUploading(true)
    setUploadError(null)
    try {
      const img = await apiClient.uploadSurveyImage(file)
      set({ imageId: img.id })
    } catch (err) {
      const msg = (err as { message?: unknown })?.message
      setUploadError(typeof msg === 'string' ? msg : 'Upload failed')
    } finally {
      setUploading(false)
    }
  }

  return (
    <div>
      <div className="flex items-baseline justify-between mb-4">
        <h3 className={`text-body font-semibold ${strong(isDark)}`}>{COMPONENT_LABELS[c.type]}</h3>
        <span className={`text-caption font-mono ${faint(isDark)}`}>
          {questionNumber ? `Q${questionNumber} · ` : ''}
          {c.id}
        </span>
      </div>

      <fieldset disabled={readOnly} className="min-w-0">
        {c.type === 'text' && (
          <Field label="Text" hint="Markdown.">
            <textarea className="input-field" rows={6} value={c.body} onChange={(e) => set({ body: e.target.value })} />
          </Field>
        )}

        {c.type === 'image' && (
          <>
            <Field label="Image" hint="PNG, JPEG, GIF or WebP, up to 5 MB.">
              {c.imageId && (
                <img
                  src={apiClient.surveyImageUrl(c.imageId)}
                  alt={c.alt}
                  className="w-full rounded-lg mb-2 border border-border"
                />
              )}
              <input
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                className="block text-body-sm"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) void uploadImage(f)
                  e.target.value = ''
                }}
              />
              {uploading && <span className={`block text-caption mt-1 ${faint(isDark)}`}>Uploading…</span>}
              {uploadError && <span className="block text-caption mt-1 text-red-600">{uploadError}</span>}
            </Field>
            <Field label="Alt text" hint="Read out by screen readers.">
              <input className="input-field" value={c.alt} onChange={(e) => set({ alt: e.target.value })} />
            </Field>
            <Field label="Caption">
              <input
                className="input-field"
                value={c.caption ?? ''}
                onChange={(e) => set({ caption: e.target.value || undefined })}
              />
            </Field>
          </>
        )}

        {c.type === 'consent' && (
          <>
            <Field label="Consent text" hint="Markdown.">
              <textarea className="input-field" rows={8} value={c.text} onChange={(e) => set({ text: e.target.value })} />
            </Field>
            <Field label="Checkbox label">
              <input
                className="input-field"
                value={c.checkboxLabel}
                onChange={(e) => set({ checkboxLabel: e.target.value })}
              />
            </Field>
            <Toggle label="Offer the text as a PDF to keep" checked={c.offerPdf} onChange={(v) => set({ offerPdf: v })} />
            <div
              className={`p-3 rounded-lg text-caption mb-4 ${
                isDark ? 'bg-surface-dark-tertiary text-content-inverse-secondary' : 'bg-surface-secondary text-content-secondary'
              }`}
            >
              Each participant's record keeps when they agreed and which version of this text they saw. Editing the
              text makes a new version (now version {c.consentVersion}).
            </div>
          </>
        )}

        {questionFields}

        {(c.type === 'single_choice' || c.type === 'multiple_choice') && (
          <>
            <Field label="Options">
              <OptionListEditor
                items={c.options}
                onChange={(options) => set({ options })}
                addLabel="Add option"
                idPrefix="opt"
              />
            </Field>
            {c.type === 'multiple_choice' && (
              <div className="grid grid-cols-2 gap-3">
                <Field label="Pick at least">
                  <NumberInput value={c.minSelected} min={0} onChange={(v) => set({ minSelected: v })} />
                </Field>
                <Field label="Pick at most">
                  <NumberInput value={c.maxSelected} min={0} onChange={(v) => set({ maxSelected: v })} />
                </Field>
              </div>
            )}
          </>
        )}

        {c.type === 'matrix' && (
          <>
            <Field label="Rows">
              <OptionListEditor items={c.rows} onChange={(rows) => set({ rows })} addLabel="Add row" idPrefix="row" />
            </Field>
            <Field label="Points" hint="2 to 11.">
              <NumberInput
                value={c.points}
                min={2}
                max={11}
                onChange={(v) => {
                  const points = Math.max(2, Math.min(11, Math.round(v ?? 2)))
                  set({ points, pointLabels: resizePointLabels(c.pointLabels, points) })
                }}
              />
            </Field>
            <Field label="Point labels" hint="The two ends are needed; the points in between may stay empty.">
              <div className="space-y-1.5">
                {c.pointLabels.map((l, i) => (
                  <input
                    key={i}
                    className="input-field !py-1.5"
                    aria-label={`Point ${i + 1} label`}
                    placeholder={String(i + 1)}
                    value={l}
                    onChange={(e) => set({ pointLabels: c.pointLabels.map((x, j) => (j === i ? e.target.value : x)) })}
                  />
                ))}
              </div>
            </Field>
          </>
        )}

        {c.type === 'free_text' && (
          <>
            <Toggle label="Several lines" checked={c.multiline} onChange={(v) => set({ multiline: v })} />
            <Field label="Longest answer (characters)">
              <NumberInput value={c.maxLength} min={1} onChange={(v) => set({ maxLength: v })} />
            </Field>
          </>
        )}

        {c.type === 'number' && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Min">
                <NumberInput value={c.min} onChange={(v) => set({ min: v })} />
              </Field>
              <Field label="Max">
                <NumberInput value={c.max} onChange={(v) => set({ max: v })} />
              </Field>
            </div>
            <Toggle label="Whole numbers only" checked={c.integer} onChange={(v) => set({ integer: v })} />
            <Field label="Unit">
              <input className="input-field" value={c.unit ?? ''} onChange={(e) => set({ unit: e.target.value || undefined })} />
            </Field>
          </>
        )}

        {c.type === 'slider' && (
          <>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Min">
                <NumberInput value={c.min} onChange={(v) => set({ min: v ?? 0 })} />
              </Field>
              <Field label="Max">
                <NumberInput value={c.max} onChange={(v) => set({ max: v ?? 100 })} />
              </Field>
              <Field label="Step">
                <NumberInput value={c.step} onChange={(v) => set({ step: v ?? 1 })} />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Left label">
                <input className="input-field" value={c.minLabel} onChange={(e) => set({ minLabel: e.target.value })} />
              </Field>
              <Field label="Right label">
                <input className="input-field" value={c.maxLabel} onChange={(e) => set({ maxLabel: e.target.value })} />
              </Field>
            </div>
            <p className={`text-caption mb-4 ${faint(isDark)}`}>
              The slider has no start value; it stays untouched until the participant moves it.
            </p>
          </>
        )}

        {answerField}

        {(c.type === 'single_choice' || c.type === 'multiple_choice') && (
          <OrderSelect label="Option order" value={c.order} onChange={(order) => set({ order })} />
        )}
        {c.type === 'matrix' && (
          <OrderSelect label="Row order" value={c.rowOrder} onChange={(rowOrder) => set({ rowOrder })} />
        )}

        {canBeStopReason && onStopReason && 'question' in c && (
          <Toggle
            label="This asks why they stopped"
            checked={!!c.stopReason}
            onChange={onStopReason}
            hint="The answer is kept with each participant's record as their reason for stopping, and the results group participants by it. One question per survey."
          />
        )}

        <div className="mb-4">
          <span className={`block text-body-sm font-medium mb-1.5 ${strong(isDark)}`}>
            Show this {c.type === 'text' || c.type === 'image' ? 'block' : 'question'}
          </span>
          <ConditionEditor
            subject="question"
            condition={c.condition}
            targets={targets}
            onChange={(condition) => set({ condition })}
          />
        </div>

        {!readOnly && (
          <button type="button" className="btn-ghost !px-0 text-red-600 hover:!bg-transparent" onClick={onDelete}>
            Remove from page
          </button>
        )}
      </fieldset>
    </div>
  )
}
