/**
 * "Show this question / page" editor (#1184). Rules may only refer to
 * questions shown earlier, which the caller passes in as `targets`.
 */
import type { Condition, ConditionOp, ConditionRule } from './surveyContent'
import { OP_LABELS, opsFor, type ConditionTarget } from './builderUtils'
import { faint, muted, Segmented, useIsDark } from './fields'

interface Props {
  condition: Condition | undefined
  targets: ConditionTarget[]
  onChange: (c: Condition | undefined) => void
  /** "question" or "page", for the wording. */
  /** 'screening': when the survey ends after this page (#1187). */
  subject: 'question' | 'page' | 'screening'
}

const NUMERIC_OPS: ConditionOp[] = ['gt', 'gte', 'lt', 'lte']

function defaultRule(t: ConditionTarget): ConditionRule {
  const op = opsFor(t.kind)[0]
  const value = t.choices?.[0]?.value
  return op === 'answered' || op === 'not_answered' ? { questionId: t.id, op } : { questionId: t.id, op, value: value ?? '' }
}

export default function ConditionEditor({ condition, targets, onChange, subject }: Props) {
  const isDark = useIsDark()
  const mode = condition ? 'if' : 'always'

  const screening = subject === 'screening'
  if (targets.length === 0 && !condition) {
    return (
      <p className={`text-caption ${faint(isDark)}`}>
        {screening
          ? 'Never. Screening uses questions on this page or before it, and there are none yet.'
          : `Always shown. A condition can only use questions shown before this ${subject}, and there are none yet.`}
      </p>
    )
  }

  const setRule = (i: number, rule: ConditionRule) =>
    condition && onChange({ ...condition, rules: condition.rules.map((r, j) => (j === i ? rule : r)) })

  return (
    <div>
      <Segmented
        ariaLabel={screening ? 'End the survey after this page' : `Show this ${subject}`}
        value={mode}
        options={[
          { value: 'always', label: screening ? 'Never' : 'Always' },
          { value: 'if', label: screening ? 'When…' : 'Only if…' },
        ]}
        onChange={(v) => {
          if (v === 'always') onChange(undefined)
          else if (!condition && targets[0]) onChange({ match: 'all', rules: [defaultRule(targets[0])] })
        }}
      />
      {condition && (
        <div className="mt-3 space-y-3">
          {condition.rules.length > 1 && (
            <select
              className="input-field !py-1.5"
              aria-label="Match"
              value={condition.match}
              onChange={(e) => onChange({ ...condition, match: e.target.value as 'all' | 'any' })}
            >
              <option value="all">All of these are true</option>
              <option value="any">Any of these is true</option>
            </select>
          )}
          {condition.rules.map((rule, i) => {
            const target = targets.find((t) => t.id === rule.questionId)
            const ops = target ? opsFor(target.kind) : [rule.op]
            const needsValue = rule.op !== 'answered' && rule.op !== 'not_answered'
            const numeric = NUMERIC_OPS.includes(rule.op) || target?.kind === 'number' || target?.kind === 'slider'
            return (
              <div
                key={i}
                className={`p-3 rounded-lg space-y-2 ${isDark ? 'bg-surface-dark-tertiary' : 'bg-surface-secondary'}`}
              >
                <select
                  className="input-field !py-1.5"
                  aria-label="Question"
                  value={target ? rule.questionId : ''}
                  onChange={(e) => {
                    const t = targets.find((x) => x.id === e.target.value)
                    if (t) setRule(i, defaultRule(t))
                  }}
                >
                  {!target && <option value="">Not shown before this {subject}: pick another</option>}
                  {targets.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <select
                    className="input-field !py-1.5"
                    aria-label="Operator"
                    value={rule.op}
                    onChange={(e) => {
                      const op = e.target.value as ConditionOp
                      const next: ConditionRule = { questionId: rule.questionId, op }
                      if (op !== 'answered' && op !== 'not_answered') {
                        next.value = NUMERIC_OPS.includes(op)
                          ? typeof rule.value === 'number' ? rule.value : 0
                          : rule.value ?? target?.choices?.[0]?.value ?? ''
                      }
                      setRule(i, next)
                    }}
                  >
                    {ops.map((op) => (
                      <option key={op} value={op}>
                        {OP_LABELS[op]}
                      </option>
                    ))}
                  </select>
                  {needsValue &&
                    (target?.choices && !(NUMERIC_OPS.includes(rule.op) && target.kind !== 'matrix_row') ? (
                      <select
                        className="input-field !py-1.5"
                        aria-label="Value"
                        value={String(rule.value ?? '')}
                        onChange={(e) => {
                          const c = target.choices!.find((x) => String(x.value) === e.target.value)
                          setRule(i, { ...rule, value: c ? c.value : e.target.value })
                        }}
                      >
                        {target.choices.map((c) => (
                          <option key={String(c.value)} value={String(c.value)}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        className="input-field !py-1.5"
                        aria-label="Value"
                        type={numeric ? 'number' : 'text'}
                        value={rule.value ?? ''}
                        onChange={(e) =>
                          setRule(i, { ...rule, value: numeric ? Number(e.target.value) : e.target.value })
                        }
                      />
                    ))}
                </div>
                {condition.rules.length > 1 && (
                  <button
                    type="button"
                    className={`text-caption ${muted(isDark)} hover:underline`}
                    onClick={() => onChange({ ...condition, rules: condition.rules.filter((_, j) => j !== i) })}
                  >
                    Remove rule
                  </button>
                )}
              </div>
            )
          })}
          {targets[0] && (
            <button
              type="button"
              className={`text-body-sm ${muted(isDark)} hover:underline`}
              onClick={() => onChange({ ...condition, rules: [...condition.rules, defaultRule(targets[0])] })}
            >
              + Add rule
            </button>
          )}
        </div>
      )}
    </div>
  )
}
