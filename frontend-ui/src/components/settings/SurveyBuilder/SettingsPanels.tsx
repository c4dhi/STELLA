/** Right panel: page settings and survey-wide settings (#1184). */
import type { PanelOutcome, PanelSettings, SessionEnding, SurveyContent, SurveyPage, SurveySettings } from './surveyContent'
import { DEFAULT_PANEL, MAX_PARAMS, PARAM_NAME, PROLIFIC_PARAMS, isRedirectUrl } from './surveyContent'
import { useState } from 'react'
import { ENDINGS, ENDING_LABELS, PAGE_KIND_LABELS, type ConditionTarget } from './builderUtils'
import ConditionEditor from './ConditionEditor'
import { Field, Toggle, faint, muted, strong, useIsDark } from './fields'

export function PageSettings({
  page,
  targets,
  screenTargets,
  onChange,
  onDelete,
  readOnly,
}: {
  page: SurveyPage
  targets: ConditionTarget[]
  /** Questions on this page and before it; set only where the page may screen participants out (#1187). */
  screenTargets?: ConditionTarget[]
  onChange: (p: SurveyPage) => void
  onDelete: () => void
  readOnly: boolean
}) {
  const isDark = useIsDark()
  return (
    <div>
      <h3 className={`text-body font-semibold mb-4 ${strong(isDark)}`}>{PAGE_KIND_LABELS[page.kind]}</h3>
      <fieldset disabled={readOnly} className="min-w-0">
        <Field label="Page title">
          <input className="input-field" value={page.title} onChange={(e) => onChange({ ...page, title: e.target.value })} />
        </Field>
        {page.kind === 'session' ? (
          <p className={`text-caption mb-4 ${faint(isDark)}`}>The session page is always shown.</p>
        ) : (
          <div className="mb-4">
            <span className={`block text-body-sm font-medium mb-1.5 ${strong(isDark)}`}>Show this page</span>
            <ConditionEditor
              subject="page"
              condition={page.condition}
              targets={targets}
              onChange={(condition) => onChange({ ...page, condition })}
            />
          </div>
        )}
        {screenTargets && (
          <div className="mb-4">
            <span className={`block text-body-sm font-medium mb-1.5 ${strong(isDark)}`}>End the survey after this page</span>
            <ConditionEditor
              subject="screening"
              condition={page.endSurveyIf}
              targets={screenTargets}
              onChange={(endSurveyIf) => onChange({ ...page, endSurveyIf })}
            />
            <p className={`text-caption mt-2 ${faint(isDark)}`}>
              For screening: who matches finishes here as screened out, without the conversation.
            </p>
          </div>
        )}
        {page.kind === 'fulltext' && (
          <p className={`text-caption mb-4 ${faint(isDark)}`}>
            A full-text page is one Markdown block: headings, lists, links and images, no questions. Edit it on the page.
          </p>
        )}
        {!readOnly && (
          <button type="button" className="btn-ghost !px-0 text-red-600 hover:!bg-transparent" onClick={onDelete}>
            Delete page
          </button>
        )}
      </fieldset>
    </div>
  )
}

/** Session page editor shown on the canvas: intro, route per ending, resume. */
export function SessionPageEditor({
  content,
  page,
  onChange,
  readOnly,
}: {
  content: SurveyContent
  page: SurveyPage
  onChange: (p: SurveyPage) => void
  readOnly: boolean
}) {
  const isDark = useIsDark()
  const session = page.session ?? { intro: '', routes: {}, allowResume: true }
  const index = content.pages.findIndex((p) => p.id === page.id)
  const after = content.pages.slice(index + 1)
  const setSession = (patch: Partial<typeof session>) => onChange({ ...page, session: { ...session, ...patch } })
  const setRoute = (ending: SessionEnding, target: string) => {
    const routes = { ...session.routes }
    if (target === 'next') delete routes[ending]
    else routes[ending] = target
    setSession({ routes })
  }

  return (
    <fieldset disabled={readOnly} className="min-w-0">
      <div
        className={`p-4 rounded-xl mb-5 text-body-sm ${
          isDark ? 'bg-surface-dark-tertiary text-content-inverse-secondary' : 'bg-surface-secondary text-content-secondary'
        }`}
      >
        <span className={`font-medium ${strong(isDark)}`}>Which agent?</span> The template doesn't pick one. The project
        that uses it supplies the agent, plan, persona and time limit.
      </div>
      <Field label="Text before the session starts" hint="Markdown.">
        <textarea
          className="input-field"
          rows={3}
          value={session.intro}
          onChange={(e) => setSession({ intro: e.target.value })}
        />
      </Field>
      <span className={`block text-body-sm font-medium mb-1.5 ${strong(isDark)}`}>After the session, go to</span>
      <div className={`rounded-xl border mb-2 ${isDark ? 'border-border-dark' : 'border-border'}`}>
        {ENDINGS.map((ending, i) => (
          <div
            key={ending}
            className={`flex items-center justify-between gap-3 px-3 py-2 ${
              i > 0 ? (isDark ? 'border-t border-border-dark' : 'border-t border-border') : ''
            }`}
          >
            <span className={`text-body-sm ${strong(isDark)}`}>{ENDING_LABELS[ending]}</span>
            <select
              className="input-field !w-auto !py-1.5"
              aria-label={`After: ${ENDING_LABELS[ending]}`}
              value={session.routes[ending] ?? 'next'}
              onChange={(e) => setRoute(ending, e.target.value)}
            >
              <option value="next">Next page</option>
              {after.map((p) => (
                <option key={p.id} value={p.id}>
                  {content.pages.indexOf(p) + 1} · {p.title || 'Untitled'}
                </option>
              ))}
              <option value="end">End the survey</option>
              {session.routes[ending] &&
                !['next', 'end'].includes(session.routes[ending]!) &&
                !after.some((p) => p.id === session.routes[ending]) && (
                  <option value={session.routes[ending]}>Missing page: pick another</option>
                )}
            </select>
          </div>
        ))}
      </div>
      <p className={`text-caption mb-5 ${faint(isDark)}`}>Only pages after the session can be picked.</p>
      <Toggle
        label="A participant who reconnects resumes the session"
        checked={session.allowResume}
        onChange={(allowResume) => setSession({ allowResume })}
      />
    </fieldset>
  )
}

const TEXT_LABELS: Record<keyof SurveySettings['texts'], string> = {
  reminder: 'Reminder',
  required: 'Required',
  noAnswer: 'No answer',
  continue: 'Continue button',
  back: 'Back button',
}

export function SurveySettingsPanel({
  settings,
  onChange,
  readOnly,
}: {
  settings: SurveySettings
  onChange: (s: SurveySettings) => void
  readOnly: boolean
}) {
  const isDark = useIsDark()
  const set = (patch: Partial<SurveySettings>) => onChange({ ...settings, ...patch })
  return (
    <div>
      <h3 className={`text-body font-semibold mb-4 ${strong(isDark)}`}>Survey settings</h3>
      <fieldset disabled={readOnly} className="min-w-0">
        <Toggle
          label='Show "No answer" on optional questions'
          checked={settings.showNoAnswer}
          onChange={(showNoAnswer) => set({ showNoAnswer })}
          hint="Also on every matrix row."
        />
        <Toggle
          label="Progress bar"
          checked={settings.progressBar}
          onChange={(progressBar) => set({ progressBar })}
          hint="Off by default. Never shown as a page count when conditions can hide pages."
        />
        <Field label="Back button">
          <select
            className="input-field"
            value={settings.backNavigation}
            onChange={(e) => set({ backNavigation: e.target.value as SurveySettings['backNavigation'] })}
          >
            <option value="within_part">Within the part before or after the session</option>
            <option value="never">Never</option>
          </select>
        </Field>
        <Toggle
          label="The agent sees survey answers"
          checked={settings.agentSeesAnswers}
          onChange={(agentSeesAnswers) => set({ agentSeesAnswers })}
          hint="Off by default."
        />
        <Field
          label="Delete each participant's record after"
          hint="Their answers and journey, counted in days from when they finished or stopped. Empty keeps records until you delete them."
        >
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={1}
              max={3650}
              step={1}
              className="input-field w-28"
              aria-label="Retention in days"
              placeholder="Keep"
              value={settings.retentionDays ?? ''}
              onChange={(e) => {
                const n = e.target.value === '' ? null : Math.round(Number(e.target.value))
                set({ retentionDays: n === null || Number.isNaN(n) ? null : Math.min(3650, Math.max(1, n)) })
              }}
            />
            <span className={`text-body-sm ${muted(isDark)}`}>days</span>
          </div>
        </Field>
        <div className={`text-caption font-medium uppercase tracking-wider mt-6 mb-2 ${faint(isDark)}`}>
          Texts the survey shows by itself
        </div>
        {(Object.keys(TEXT_LABELS) as (keyof SurveySettings['texts'])[]).map((k) => (
          <Field key={k} label={TEXT_LABELS[k]}>
            <input
              className="input-field"
              value={settings.texts[k]}
              onChange={(e) => set({ texts: { ...settings.texts, [k]: e.target.value } })}
            />
          </Field>
        ))}
        <PanelSection panel={settings.panel ?? DEFAULT_PANEL} onChange={(panel) => set({ panel })} />
      </fieldset>
    </div>
  )
}

const REDIRECT_LABELS: Record<PanelOutcome, { label: string; hint: string }> = {
  completed: { label: 'Completed', hint: 'Finished the survey.' },
  screened_out: { label: 'Screened out', hint: 'A screening page ended the survey early, or they did not consent.' },
  failed: { label: 'Failed', hint: 'Connection lost, agent error, or they left the conversation.' },
}

/** URL parameters, a redirect per outcome and participant codes, for panels such as Prolific (#1187). */
function PanelSection({ panel, onChange }: { panel: PanelSettings; onChange: (p: PanelSettings) => void }) {
  const isDark = useIsDark()
  const [draft, setDraft] = useState('')
  const draftOk = PARAM_NAME.test(draft) && !panel.keepParams.includes(draft) && panel.keepParams.length < MAX_PARAMS
  const add = (names: readonly string[]) =>
    onChange({ ...panel, keepParams: [...panel.keepParams, ...names.filter((n) => !panel.keepParams.includes(n))].slice(0, MAX_PARAMS) })
  const isProlific = PROLIFIC_PARAMS.every((n) => panel.keepParams.includes(n))
  const linkSuffix = panel.keepParams.length
    ? '?' + panel.keepParams.map((n) => `${n}={{%${n}%}}`).join('&')
    : ''
  return (
    <>
      <div className={`text-caption font-medium uppercase tracking-wider mt-6 mb-2 ${faint(isDark)}`}>
        Panels such as Prolific
      </div>
      <Field label="URL parameters to keep" hint="Stored on the participant and shown in results and export. Others are ignored.">
        <div className="flex flex-wrap gap-1.5 mb-2">
          {panel.keepParams.map((n) => (
            <span key={n} className="inline-flex items-center gap-1 rounded-md border border-border dark:border-border-dark px-2 py-0.5 text-body-sm font-mono">
              {n}
              <button
                type="button"
                aria-label={`Remove ${n}`}
                className={faint(isDark)}
                onClick={() => onChange({ ...panel, keepParams: panel.keepParams.filter((x) => x !== n) })}
              >
                ×
              </button>
            </span>
          ))}
        </div>
        <div className="flex gap-2">
          <input
            className="input-field font-mono"
            placeholder="PARAMETER_NAME"
            aria-label="New URL parameter"
            value={draft}
            onChange={(e) => setDraft(e.target.value.trim())}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && draftOk) {
                e.preventDefault()
                add([draft])
                setDraft('')
              }
            }}
          />
          <button type="button" className="btn-secondary" disabled={!draftOk} onClick={() => (add([draft]), setDraft(''))}>
            Add
          </button>
        </div>
        <button type="button" className="btn-secondary mt-2" disabled={isProlific} onClick={() => add(PROLIFIC_PARAMS)}>
          {isProlific ? 'Prolific parameters added ✓' : 'Add Prolific parameters'}
        </button>
        {linkSuffix && (
          <p className={`text-caption mt-2 break-all ${faint(isDark)}`}>
            Add this to the end of the survey link you give the panel:{' '}
            <code className="font-mono">{linkSuffix}</code>
          </p>
        )}
      </Field>
      {(Object.keys(REDIRECT_LABELS) as PanelOutcome[]).map((o) => {
        const v = panel.redirects[o] ?? ''
        const bad = v !== '' && !isRedirectUrl(v)
        return (
          <Field
            key={o}
            label={`Where participants go: ${REDIRECT_LABELS[o].label}`}
            hint={bad ? <span className="text-red-600">Must be a full web address starting with https://</span> : REDIRECT_LABELS[o].hint}
          >
            <input
              className="input-field"
              type="url"
              placeholder="No redirect: the thank-you page stays"
              value={v}
              onChange={(e) => {
                const redirects = { ...panel.redirects }
                if (e.target.value.trim()) redirects[o] = e.target.value.trim()
                else delete redirects[o]
                onChange({ ...panel, redirects })
              }}
            />
          </Field>
        )
      })}
      <p className={`text-caption mb-3 ${faint(isDark)}`}>
        A redirect can use a kept parameter as {'{PROLIFIC_PID}'} and the participant code as {'{code}'}.
      </p>
      <Toggle
        label="Also show the participant code"
        checked={panel.showCode}
        onChange={(showCode) => onChange({ ...panel, showCode })}
        hint="For panels that ask participants to paste a code. It starts with s- when screened out and f- when failed."
      />
    </>
  )
}
