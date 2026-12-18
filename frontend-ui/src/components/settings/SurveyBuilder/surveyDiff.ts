/**
 * Frontend mirror of diffCopy in src/surveys/survey-diff.ts (#1184): what a
 * project's copy changed relative to the template version it came from. The
 * editor runs it live so changed items are marked while editing. Keep the two
 * in step.
 */
import type { SurveyComponent, SurveyContent, SurveyPage } from './surveyContent'

export interface CopyChange {
  kind: 'page' | 'component' | 'settings'
  id: string
  change: 'added' | 'removed' | 'changed'
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function pageOwn(p: SurveyPage) {
  const { components: _c, ...own } = p
  return own
}

function componentsById(c: SurveyContent): Map<string, SurveyComponent> {
  const m = new Map<string, SurveyComponent>()
  for (const p of c.pages) for (const comp of p.components) m.set(comp.id, comp)
  return m
}

/** What the copy changed relative to its base. Order of components within a page counts as a page change. */
export function diffCopy(base: SurveyContent, copy: SurveyContent): CopyChange[] {
  const out: CopyChange[] = []
  if (!same(base.settings, copy.settings)) out.push({ kind: 'settings', id: 'settings', change: 'changed' })

  const basePages = new Map(base.pages.map((p) => [p.id, p]))
  const copyPages = new Map(copy.pages.map((p) => [p.id, p]))
  for (const p of copy.pages) {
    const b = basePages.get(p.id)
    if (!b) out.push({ kind: 'page', id: p.id, change: 'added' })
    else if (
      !same(pageOwn(b), pageOwn(p)) ||
      !same(b.components.map((c) => c.id), p.components.map((c) => c.id))
    ) out.push({ kind: 'page', id: p.id, change: 'changed' })
  }
  for (const p of base.pages) if (!copyPages.has(p.id)) out.push({ kind: 'page', id: p.id, change: 'removed' })

  const bc = componentsById(base)
  const cc = componentsById(copy)
  for (const [id, c] of cc) {
    const b = bc.get(id)
    if (!b) out.push({ kind: 'component', id, change: 'added' })
    else if (!same(b, c)) out.push({ kind: 'component', id, change: 'changed' })
  }
  for (const id of bc.keys()) if (!cc.has(id)) out.push({ kind: 'component', id, change: 'removed' })
  return out
}

/** "Page 2 · About you" or 'Page 2 · "How old are you?"', or null if not in this content. */
export function itemLabel(kind: 'page' | 'component', id: string, content: SurveyContent): string | null {
  for (const [pi, p] of content.pages.entries()) {
    if (kind === 'page' && p.id === id) return `Page ${pi + 1} · ${p.title || 'Untitled'}`
    if (kind !== 'component') continue
    const c = p.components.find((x) => x.id === id)
    if (!c) continue
    const label =
      'question' in c && c.question ? c.question : c.type === 'text' ? c.body : c.type === 'consent' ? 'Consent' : c.type
    const short = label.length > 60 ? `${label.slice(0, 59)}…` : label
    return `Page ${pi + 1} · "${short || c.type}"`
  }
  return null
}

/** One line per change, naming the page or component the way the builder shows it. */
export function describeChange(ch: CopyChange, base: SurveyContent | null, copy: SurveyContent): string {
  if (ch.kind === 'settings') return 'Survey settings changed'
  const where = itemLabel(ch.kind, ch.id, copy) ?? (base && itemLabel(ch.kind, ch.id, base)) ?? `${ch.kind} ${ch.id}`
  return `${where} ${ch.change}`
}
