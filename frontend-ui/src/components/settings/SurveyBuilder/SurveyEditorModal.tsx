/**
 * The survey template editor (#1184): pages on the left, the selected page in
 * the middle, palette and properties on the right. Saves name the version
 * they were based on; a 409 shows the conflict banner instead of overwriting.
 */
import { useMemo, useState } from 'react'
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import { arrayMove, sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import { apiClient } from '../../../services/ApiClient'
import { useToastStore } from '../../../store/toastStore'
import { useAuthStore } from '../../../store/authStore'
import { isSurveySaveConflict, type SurveyTemplate } from '../../../lib/api-types'
import ConfirmDialog from '../../modals/ConfirmDialog'
import { validateSurveyContent, type ComponentType, type PageKind, type SurveyComponent, type SurveyContent, type SurveyPage } from './surveyContent'
import {
  COMPONENT_LABELS,
  conditionTargets,
  findComponent,
  newPage,
  paletteComponent,
  questionNumbers,
  withConsentVersion,
} from './builderUtils'
import PageList from './PageList'
import PageCanvas, { CANVAS_END, ComponentPalette, PALETTE_PREFIX } from './PageCanvas'
import ComponentProperties from './ComponentProperties'
import { PageSettings, SurveySettingsPanel } from './SettingsPanels'
import ShareDialog from './ShareDialog'
import ConflictBanner from './ConflictBanner'
import { faint, muted, strong, useIsDark } from './fields'

interface Props {
  template: SurveyTemplate
  onClose: () => void
  /** Called with the template as the server now has it (after save or share). */
  onSaved: (t: SurveyTemplate) => void
  onDuplicate?: (t: SurveyTemplate) => void
}

type Panel = 'component' | 'page' | 'survey'

export interface Conflict {
  version: number
  who: string
  latest: SurveyTemplate | null
}

/** Turns `pages[1].components[0].question` into `Page 2, item 1, question`. */
export function friendlyError(line: string): string {
  return line
    .replace(/^content\./, '')
    .replace(/pages\[(\d+)\]/g, (_, n) => `Page ${Number(n) + 1}`)
    .replace(/\.components\[(\d+)\]/g, (_, n) => `, item ${Number(n) + 1}`)
    .replace(/\./g, ' › ')
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

export default function SurveyEditorModal({ template, onClose, onSaved, onDuplicate }: Props) {
  const isDark = useIsDark()
  const { addToast } = useToastStore()
  const me = useAuthStore((s) => s.user)

  const [tpl, setTpl] = useState(template)
  const [name, setName] = useState(template.name)
  const [description, setDescription] = useState(template.description ?? '')
  const [content, setContent] = useState<SurveyContent>(() => clone(template.content))
  const [pageId, setPageId] = useState<string | null>(template.content.pages[0]?.id ?? null)
  const [componentId, setComponentId] = useState<string | null>(null)
  const [panel, setPanel] = useState<Panel>('page')
  const [errors, setErrors] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [conflict, setConflict] = useState<Conflict | null>(null)
  const [stash, setStash] = useState<{ name: string; content: SurveyContent } | null>(null)
  const [shareOpen, setShareOpen] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [dragLabel, setDragLabel] = useState<string | null>(null)

  const readOnly = tpl.myRole === 'use'
  const isOwner = tpl.myRole === 'owner'
  const dirty =
    !readOnly &&
    (name !== tpl.name ||
      description !== (tpl.description ?? '') ||
      JSON.stringify(content) !== JSON.stringify(tpl.content))

  const page = content.pages.find((p) => p.id === pageId)
  const component = page?.components.find((c) => c.id === componentId)
  const qNumbers = useMemo(() => questionNumbers(content), [content])

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  // ─── Content edits ──────────────────────────────────────────────────────

  const updatePage = (id: string, fn: (p: SurveyPage) => SurveyPage) =>
    setContent((c) => ({ ...c, pages: c.pages.map((p) => (p.id === id ? fn(p) : p)) }))

  const updateComponent = (next: SurveyComponent) => {
    if (!page) return
    const saved = findComponent(tpl.content, next.id)
    const value = next.type === 'consent' ? withConsentVersion(next, saved) : next
    updatePage(page.id, (p) => ({ ...p, components: p.components.map((c) => (c.id === value.id ? value : c)) }))
  }

  const insertComponent = (type: ComponentType, at?: number) => {
    if (!page || page.kind !== 'questions' || readOnly) return
    const comp = paletteComponent(type)
    updatePage(page.id, (p) => {
      const list = [...p.components]
      list.splice(at ?? list.length, 0, comp)
      return { ...p, components: list }
    })
    setComponentId(comp.id)
    setPanel('component')
  }

  const addPage = (kind: PageKind) => {
    const p = newPage(kind)
    setContent((c) => ({ ...c, pages: [...c.pages, p] }))
    setPageId(p.id)
    setComponentId(null)
    setPanel('page')
  }

  const deletePage = (id: string) => {
    const idx = content.pages.findIndex((p) => p.id === id)
    const rest = content.pages.filter((p) => p.id !== id)
    setContent((c) => ({ ...c, pages: c.pages.filter((p) => p.id !== id) }))
    setPageId(rest[Math.max(0, idx - 1)]?.id ?? null)
    setComponentId(null)
  }

  const deleteComponent = (id: string) => {
    if (!page) return
    updatePage(page.id, (p) => ({ ...p, components: p.components.filter((c) => c.id !== id) }))
    setComponentId(null)
    setPanel('page')
  }

  // ─── Drag and drop between palette and canvas ───────────────────────────

  const onDragStart = (e: DragStartEvent) => {
    const id = String(e.active.id)
    setDragLabel(id.startsWith(PALETTE_PREFIX) ? COMPONENT_LABELS[id.slice(PALETTE_PREFIX.length) as ComponentType] : null)
  }

  const onDragEnd = (e: DragEndEvent) => {
    setDragLabel(null)
    const { active, over } = e
    if (!over || !page || page.kind !== 'questions' || readOnly) return
    const activeId = String(active.id)
    const overId = String(over.id)
    const ids = page.components.map((c) => c.id)
    if (activeId.startsWith(PALETTE_PREFIX)) {
      const at = overId === CANVAS_END ? ids.length : ids.indexOf(overId)
      insertComponent(activeId.slice(PALETTE_PREFIX.length) as ComponentType, at < 0 ? ids.length : at)
      return
    }
    const from = ids.indexOf(activeId)
    const to = overId === CANVAS_END ? ids.length - 1 : ids.indexOf(overId)
    if (from < 0 || to < 0 || from === to) return
    updatePage(page.id, (p) => ({ ...p, components: arrayMove(p.components, from, to) }))
  }

  // ─── Saving ─────────────────────────────────────────────────────────────

  const applyServer = (t: SurveyTemplate) => {
    setTpl(t)
    setName(t.name)
    setDescription(t.description ?? '')
    setContent(clone(t.content))
    if (!t.content.pages.some((p) => p.id === pageId)) {
      setPageId(t.content.pages[0]?.id ?? null)
      setComponentId(null)
      setPanel('page')
    }
  }

  const whoSaved = (t: SurveyTemplate | null): string => {
    const id = t?.updatedById
    if (!t || !id) return 'Someone'
    if (id === me?.id) return 'You (in another window)'
    if (id === t.ownerId) return t.owner.name || t.owner.email
    const share = t.shares.find((s) => s.userId === id)
    return share ? share.user.name || share.user.email : 'Someone'
  }

  const save = async () => {
    const problems = validateSurveyContent(content)
    if (!name.trim()) problems.unshift('name: the template needs a name')
    setErrors(problems)
    if (problems.length) return
    setSaving(true)
    try {
      const saved = await apiClient.updateSurveyTemplate(tpl.id, {
        baseVersion: tpl.version,
        name: name.trim(),
        description,
        content,
      })
      applyServer(saved)
      onSaved(saved)
      addToast({ message: `Saved · version ${saved.version}`, type: 'success' })
    } catch (err) {
      if (isSurveySaveConflict(err)) {
        let latest: SurveyTemplate | null = null
        try {
          latest = await apiClient.getSurveyTemplate(tpl.id)
        } catch {
          latest = null
        }
        const fromMessage = Number(/version (\d+)/.exec(err.message ?? '')?.[1])
        setConflict({ version: latest?.version ?? (fromMessage || tpl.version + 1), who: whoSaved(latest), latest })
      } else {
        const m = (err as { message?: unknown })?.message
        if (Array.isArray(m)) setErrors(m.map(String))
        else addToast({ message: typeof m === 'string' ? m : 'Could not save', type: 'error' })
      }
    } finally {
      setSaving(false)
    }
  }

  const loadLatest = async (keepMine: boolean) => {
    if (keepMine) setStash({ name, content: clone(content) })
    else setStash(null)
    try {
      const latest = conflict?.latest ?? (await apiClient.getSurveyTemplate(tpl.id))
      applyServer(latest)
      onSaved(latest)
      setConflict(null)
      setErrors([])
    } catch {
      addToast({ message: 'Could not load the newer version', type: 'error' })
    }
  }

  const duplicate = async () => {
    try {
      const copy = await apiClient.duplicateSurveyTemplate(tpl.id)
      addToast({ message: `"${tpl.name}" duplicated`, type: 'success' })
      onDuplicate?.(copy)
    } catch (err) {
      const m = (err as { message?: unknown })?.message
      addToast({ message: typeof m === 'string' ? m : 'Could not duplicate', type: 'error' })
    }
  }

  const requestClose = () => (dirty ? setConfirmClose(true) : onClose())

  // ─── Right panel ────────────────────────────────────────────────────────

  let right: React.ReactNode = null
  if (panel === 'survey') {
    right = (
      <SurveySettingsPanel
        settings={content.settings}
        onChange={(settings) => setContent((c) => ({ ...c, settings }))}
        readOnly={readOnly}
      />
    )
  } else if (panel === 'component' && page && component) {
    right = (
      <ComponentProperties
        key={component.id}
        component={component}
        questionNumber={qNumbers.get(component.id)}
        targets={conditionTargets(content, page.id, component.id)}
        onChange={updateComponent}
        onDelete={() => deleteComponent(component.id)}
        readOnly={readOnly}
      />
    )
  } else if (page) {
    right = (
      <PageSettings
        key={page.id}
        page={page}
        targets={conditionTargets(content, page.id)}
        onChange={(p) => updatePage(page.id, () => p)}
        onDelete={() => deletePage(page.id)}
        readOnly={readOnly}
      />
    )
  }

  const border = isDark ? 'border-border-dark' : 'border-border'

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center" role="dialog" aria-modal="true" aria-label="Survey template editor">
      <div className={`absolute inset-0 backdrop-blur-sm ${isDark ? 'bg-black/50' : 'bg-black/20'}`} onClick={requestClose} />
      <div
        className={`relative rounded-[20px] w-full max-w-[1600px] h-[94vh] overflow-hidden flex flex-col ${
          isDark
            ? 'bg-zinc-900 border border-zinc-700 shadow-[0_8px_40px_rgba(0,0,0,0.5)]'
            : 'bg-white border border-neutral-200 shadow-[0_1px_40px_rgba(0,0,0,0.12)]'
        }`}
      >
        {/* Top bar */}
        <div className={`flex items-center gap-4 px-5 py-3 border-b ${border}`}>
          <button type="button" className={`text-body-sm ${muted(isDark)} hover:underline`} onClick={requestClose}>
            ‹ Survey Templates
          </button>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <input
                className={`bg-transparent text-heading-sm font-semibold outline-none min-w-0 flex-1 ${strong(isDark)}`}
                aria-label="Template name"
                value={name}
                readOnly={readOnly}
                onChange={(e) => setName(e.target.value)}
              />
              <span className="badge-neutral">Template</span>
            </div>
            <input
              className={`bg-transparent text-caption outline-none w-full ${muted(isDark)}`}
              aria-label="Description"
              placeholder={readOnly ? '' : 'Add a description'}
              value={description}
              readOnly={readOnly}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          {readOnly ? (
            <>
              <span className={`text-body-sm ${faint(isDark)}`}>Read-only · duplicate to change it</span>
              <button type="button" className="btn-secondary" onClick={() => void duplicate()}>
                Duplicate
              </button>
            </>
          ) : (
            <>
              <span className={`text-body-sm ${dirty ? 'text-red-600' : faint(isDark)}`}>
                {dirty ? '● Not saved' : `✓ Saved · version ${tpl.version}`}
              </span>
              {isOwner && (
                <button type="button" className="btn-secondary" onClick={() => setShareOpen(true)}>
                  Share
                </button>
              )}
              <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving || !dirty}>
                {saving ? 'Saving…' : 'Save'}
              </button>
            </>
          )}
        </div>

        {conflict && (
          <div className="px-5 pt-4">
            <ConflictBanner
              conflict={conflict}
              onLoad={() => void loadLatest(false)}
              onCopyFirst={() => void loadLatest(true)}
            />
          </div>
        )}

        {errors.length > 0 && (
          <div
            role="alert"
            className={`mx-5 mt-4 p-4 rounded-xl text-body-sm ${
              isDark ? 'bg-red-500/10 border border-red-500/20 text-red-300' : 'bg-red-50 border border-red-200 text-red-700'
            }`}
          >
            <div className="flex justify-between gap-4">
              <strong>Fix these before saving</strong>
              <button type="button" onClick={() => setErrors([])} aria-label="Dismiss">
                ×
              </button>
            </div>
            <ul className="mt-1.5 list-disc pl-5 space-y-0.5">
              {errors.slice(0, 8).map((e, i) => (
                <li key={i}>{friendlyError(e)}</li>
              ))}
              {errors.length > 8 && <li>and {errors.length - 8} more</li>}
            </ul>
          </div>
        )}

        <div className="flex-1 flex min-h-0">
          {/* Pages */}
          <aside className={`w-72 flex-shrink-0 border-r ${border}`}>
            <PageList
              pages={content.pages}
              selectedPageId={pageId}
              onSelect={(id) => {
                setPageId(id)
                setComponentId(null)
                setPanel('page')
              }}
              onReorder={(pages) => setContent((c) => ({ ...c, pages }))}
              onAdd={addPage}
              onOpenSettings={() => setPanel('survey')}
              settingsSelected={panel === 'survey'}
              readOnly={readOnly}
            />
          </aside>

          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onDragStart} onDragEnd={onDragEnd}>
            {/* Canvas */}
            <main className={`flex-1 overflow-y-auto p-6 ${isDark ? 'bg-surface-dark' : 'bg-surface'}`}>
              <div className={stash ? 'grid grid-cols-2 gap-6' : ''}>
                <PageCanvas
                  content={content}
                  page={page}
                  selectedComponentId={panel === 'component' ? componentId : null}
                  onSelectComponent={(id) => {
                    setComponentId(id)
                    setPanel('component')
                  }}
                  onSelectPage={() => setPanel('page')}
                  onPageChange={(p) => updatePage(p.id, () => p)}
                  readOnly={readOnly}
                />
                {stash && (
                  <section aria-label="Your unsaved edit" className="card p-5 self-start">
                    <div className="flex items-center justify-between mb-2">
                      <span className={`text-caption uppercase tracking-wider ${faint(isDark)}`}>Your unsaved edit</span>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className="btn-ghost !py-1 !px-2 text-body-sm"
                          onClick={() => void navigator.clipboard?.writeText(JSON.stringify(stash.content, null, 2))}
                        >
                          Copy JSON
                        </button>
                        <button type="button" className="btn-ghost !py-1 !px-2 text-body-sm" onClick={() => setStash(null)}>
                          Close
                        </button>
                      </div>
                    </div>
                    <p className={`text-body-sm mb-3 ${muted(isDark)}`}>
                      Read-only. Add what you need again on the left; this goes away when you close it.
                    </p>
                    <ol className="space-y-3">
                      {stash.content.pages.map((p, i) => (
                        <li key={p.id}>
                          <div className={`text-body-sm font-medium ${strong(isDark)}`}>
                            {i + 1} · {p.title || 'Untitled'}
                          </div>
                          <ul className={`text-caption ${muted(isDark)} pl-3`}>
                            {p.components.map((c) => (
                              <li key={c.id}>
                                {COMPONENT_LABELS[c.type]}
                                {'question' in c && c.question ? `: ${c.question}` : ''}
                              </li>
                            ))}
                          </ul>
                        </li>
                      ))}
                    </ol>
                    <details className="mt-3">
                      <summary className={`text-caption cursor-pointer ${faint(isDark)}`}>Full JSON</summary>
                      <pre className={`mt-2 text-caption overflow-auto max-h-80 ${muted(isDark)}`}>
                        {JSON.stringify(stash.content, null, 2)}
                      </pre>
                    </details>
                  </section>
                )}
              </div>
            </main>

            {/* Palette + properties */}
            <aside className={`w-96 flex-shrink-0 border-l overflow-y-auto ${border}`}>
              {!readOnly && (
                <div className={`p-4 border-b ${border}`}>
                  <ComponentPalette onAdd={(t) => insertComponent(t)} disabled={!page || page.kind !== 'questions'} />
                </div>
              )}
              <div className="p-4">{right}</div>
            </aside>
            <DragOverlay>
              {dragLabel && <div className="card px-4 py-2 text-body-sm shadow-lg">{dragLabel}</div>}
            </DragOverlay>
          </DndContext>
        </div>
      </div>

      {shareOpen && (
        <ShareDialog
          template={tpl}
          onChange={(t) => {
            // Sharing bumps nothing in the content; keep local edits.
            setTpl((cur) => ({ ...cur, shares: t.shares }))
            onSaved({ ...tpl, shares: t.shares })
          }}
          onClose={() => setShareOpen(false)}
        />
      )}

      <ConfirmDialog
        isOpen={confirmClose}
        title="Discard changes?"
        message="Your changes to this template are not saved."
        confirmText="Discard"
        cancelText="Keep editing"
        confirmVariant="danger"
        onConfirm={() => {
          setConfirmClose(false)
          onClose()
        }}
        onCancel={() => setConfirmClose(false)}
      />
    </div>
  )
}
