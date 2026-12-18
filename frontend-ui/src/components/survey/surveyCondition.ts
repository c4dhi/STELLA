/**
 * Mirror of evaluateCondition in src/surveys/survey-logic.ts, for components
 * whose condition depends on an answer on the same page (#1185). The server
 * sends those with liveCondition: true and checks them again on Continue.
 */
import type { Condition, ConditionRule } from '../settings/SurveyBuilder/surveyContent'
import type { SurveyAnswers, SurveyAnswerValue } from '../../lib/api-types'

const NO_ANSWER = '__no_answer__'
const SLIDER_NOT_MOVED = '__not_moved__'

function isAnswered(v: SurveyAnswerValue | undefined): boolean {
  if (v === undefined || v === NO_ANSWER || v === SLIDER_NOT_MOVED) return false
  if (Array.isArray(v)) return v.length > 0
  if (typeof v === 'string') return v.trim() !== ''
  return true
}

function evaluateRule(rule: ConditionRule, answers: SurveyAnswers): boolean {
  const v = answers[rule.questionId]
  switch (rule.op) {
    case 'answered':
      return isAnswered(v)
    case 'not_answered':
      return !isAnswered(v)
    case 'equals':
      return isAnswered(v) && !Array.isArray(v) && String(v) === String(rule.value)
    case 'not_equals':
      return !(isAnswered(v) && !Array.isArray(v) && String(v) === String(rule.value))
    case 'includes':
      return Array.isArray(v) && v.includes(String(rule.value))
    case 'not_includes':
      return !(Array.isArray(v) && v.includes(String(rule.value)))
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (typeof v !== 'number' || typeof rule.value !== 'number') return false
      const r = rule.value
      return rule.op === 'gt' ? v > r : rule.op === 'gte' ? v >= r : rule.op === 'lt' ? v < r : v <= r
    }
    default:
      return false
  }
}

export function evaluateCondition(cond: Condition | undefined, answers: SurveyAnswers): boolean {
  if (!cond || cond.rules.length === 0) return true
  return cond.match === 'all'
    ? cond.rules.every((r) => evaluateRule(r, answers))
    : cond.rules.some((r) => evaluateRule(r, answers))
}
