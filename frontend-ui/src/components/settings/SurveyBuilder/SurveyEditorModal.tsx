/**
 * The survey editor (#1184): pages on the left, the selected page in the
 * middle, palette and properties on the right. Edits either a template or a
 * project's own copy. Saves name the version they were based on; a 409 shows
 * the conflict banner instead of overwriting. In project mode, items the copy
 * changed relative to its template version are marked and can be reset.
 */
import { canScreen, screeningTargets } from './builderUtils'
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
import { isSurveySaveConflict, type ProjectSurvey, type SurveyTemplate } from '../../../lib/api-types'
import ConfirmDialog from '../../modals/ConfirmDialog'
import { STOP_REASON_TYPES, validateSurveyContent, type ComponentType, type PageKind, type SurveyComponent, type SurveyContent, type SurveyPage } from './surveyContent'
import {
  COMPONENT_LABELS,
  conditionTargets,
  findComponent,
  newPage,
  paletteComponent,
  questionNumbers,
  withConsentVersion,
  stopReasonPage,
} from './builderUtils'
import PageList from './PageList'
import PageCanvas, { CANVAS_END, ComponentPalette, PALETTE_PREFIX } from './PageCanvas'
import ComponentProperties from './ComponentProperties'
import { PageSettings, SurveySettingsPanel } from './SettingsPanels'
import ShareDialog from './ShareDialog'
import ConflictBanner from './ConflictBanner'
import { diffCopy } from './surveyDiff'
import { faint, muted, strong, useIsDark } from './fields'

interface Props {
  /** Template mode: the template to edit. */
  template?: SurveyTemplate
  /** Project mode: the project's own copy, saved through the project endpoints. */
  project?: { projectId: string; survey: ProjectSurvey }
  onClose: () => void
  /** Template mode: the template as the server now has it (after save or share). */
  onSaved?: (t: SurveyTemplate) => void
  /** Project mode: the copy as the server now has it. */
  onProjectSaved?: (s: ProjectSurvey) => void
  onDuplicate?: (t: SurveyTemplate) => void
}

/** What is being edited, as the server last sent it. */
type Doc = { kind: 'template'; t: SurveyTemplate } | { kind: 'project'; s: ProjectSurvey }

const docContent = (d: Doc) => (d.kind === 'template' ? d.t.content : d.s.content)
const docVersion = (d: Doc) => (d.kind === 'template' ? d.t.version : d.s.version)
const docName = (d: Doc) => (d.kind === 'template' ? d.t.name : '')
const docDescription = (d: Doc) => (d.kind === 'template' ? d.t.description ?? '' : '')

type Panel = 'component' | 'page' | 'survey'

export interface Conflict {
  version: number
  who: string
  latest: Doc | null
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

export default function SurveyEditorModal({ template, project, onClose, onSaved, onProjectSaved, onDuplicate }: Props) {
  const isDark = useIsDark()
  const { addToast } = useToastStore()
  const me = useAuthStore((s) => s.user)

  const [doc, setDoc] = useState<Doc>(() =>
    project ? { kind: 'project', s: project.survey } : { kind: 'template', t: template! },
  )
  const [name, setName] = useState(docName(doc))
  const [description, setDescription] = useState(docDescription(doc))
  const [content, setContent] = useState<SurveyContent>(() => clone(docContent(doc)))
  const [pageId, setPageId] = useState<string | null>(docContent(doc).pages[0]?.id ?? null)
  const [componentId, setComponentId] = useState<string | null>(null)
  const [panel, setPanel] = useState<Panel>('page')
  const [errors, setErrors] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [conflict, setConflict] = useState<Conflict | null>(null)
  const [stash, setStash] = useState<{ name: string; content: SurveyContent } | null>(null)
  const [shareOpen, setShareOpen] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [dragLabel, setDragLabel] = useState<string | null>(null)

  const tpl = doc.kind === 'template' ? doc.t : null
  const isProject = doc.kind === 'project'
  const baseContent = doc.kind === 'project' ? doc.s.baseContent : null
  const readOnly = tpl?.myRole === 'use'
  const isOwner = tpl?.myRole === 'owner'
  const dirty =
    !readOnly &&
    (name !== docName(doc) ||
      description !== docDescription(doc) ||
      JSON.stringify(content) !== JSON.stringify(docContent(doc)))

  /** Pages and components the project's copy changed relative to its template version. */
  const changed = useMemo(() => {
    const ids = new Set<string>()
    if (baseContent) for (const ch of diffCopy(baseContent, content)) if (ch.change !== 'removed') ids.add(ch.id)
    return ids
  }, [baseContent, content])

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
    const saved = findComponent(docContent(doc), next.id)
    const value = next.type === 'consent' ? withConsentVersion(next, saved) : next
    updatePage(page.id, (p) => ({ ...p, components: p.components.map((c) => (c.id === value.id ? value : c)) }))
  }

  /** Marks one question as the reason for stopping, and no other (#1186). */
  const setStopReason = (id: string, on: boolean) => {
    setContent((c) => ({
      ...c,
      pages: c.pages.map((p) => ({
        ...p,
        components: p.components.map((x) =>
          'question' in x && (x.id === id || x.stopReason) ? { ...x, stopReason: x.id === id && on ? true : undefined } : x,
        ),
      })),
    }))
  }

  /** Puts the template's version of a component back (saved on Save). */
  const resetComponent = (id: string) => {
    const original = baseContent && findComponent(baseContent, id)
    if (!original) return
    setContent((c) => ({
      ...c,
      pages: c.pages.map((p) => ({ ...p, components: p.components.map((x) => (x.id === id ? clone(original) : x)) })),
    }))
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

  /** The ready-made reason page, after the last page; any earlier reason question stops being one. */
  const addStopReasonPage = () => {
    const p = stopReasonPage()
    setContent((c) => ({
      ...c,
      pages: [
        ...c.pages.map((x) => ({
          ...x,
          components: x.components.map((k) => ('stopReason' in k && k.stopReason ? { ...k, stopReason: undefined } : k)),
        })),
        p,
      ],
    }))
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

  const applyServer = (d: Doc) => {
    setDoc(d)
    setName(docName(d))
    setDescription(docDescription(d))
    const c = docContent(d)
    setContent(clone(c))
    if (!c.pages.some((p) => p.id === pageId)) {
      setPageId(c.pages[0]?.id ?? null)
      setComponentId(null)
      setPanel('page')
    }
  }

  const notifySaved = (d: Doc) => {
    if (d.kind === 'template') onSaved?.(d.t)
    else onProjectSaved?.(d.s)
  }

  const whoSaved = (d: Doc | null): string => {
    if (!d || d.kind !== 'template') return 'Someone'
    const t = d.t
    const id = t.updatedById
    if (!id) return 'Someone'
    if (id === me?.id) return 'You (in another window)'
    if (id === t.ownerId) return t.owner.name || t.owner.email
    const share = t.shares.find((s) => s.userId === id)
    return share ? share.user.name || share.user.email : 'Someone'
  }

  const fetchLatest = async (): Promise<Doc | null> => {
    if (doc.kind === 'template') return { kind: 'template', t: await apiClient.getSurveyTemplate(doc.t.id) }
    const s = await apiClient.getProjectSurvey(project!.projectId)
    return s ? { kind: 'project', s } : null
  }

  const save = async () => {
    const problems = validateSurveyContent(content)
    if (!isProject && !name.trim()) problems.unshift('name: the template needs a name')
    setErrors(problems)
    if (problems.length) return
    setSaving(true)
    try {
      const saved: Doc =
        doc.kind === 'template'
          ? {
              kind: 'template',
              t: await apiClient.updateSurveyTemplate(doc.t.id, {
                baseVersion: doc.t.version,
                name: name.trim(),
                description,
                content,
              }),
            }
          : { kind: 'project', s: await apiClient.updateProjectSurvey(project!.projectId, doc.s.version, content) }
      applyServer(saved)
      notifySaved(saved)
      addToast({ message: `Saved · version ${docVersion(saved)}`, type: 'success' })
    } catch (err) {
      if (isSurveySaveConflict(err)) {
        let latest: Doc | null = null
        try {
          latest = await fetchLatest()
        } catch {
          latest = null
        }
        const fromMessage = Number(/version (\d+)/.exec(err.message ?? '')?.[1])
        setConflict({
          version: latest ? docVersion(latest) : fromMessage || docVersion(doc) + 1,
          who: whoSaved(latest),
          latest,
        })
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
      const latest = conflict?.latest ?? (await fetchLatest())
      if (!latest) throw new Error('gone')
      applyServer(latest)
      notifySaved(latest)
      setConflict(null)
      setErrors([])
    } catch {
      addToast({ message: 'Could not load the newer version', type: 'error' })
    }
  }

  const duplicate = async () => {
    if (!tpl) return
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
        canBeStopReason={
          (STOP_REASON_TYPES as readonly string[]).includes(component.type) &&
          content.pages.findIndex((p) => p.kind === 'session') >= 0 &&
          content.pages.findIndex((p) => p.id === page.id) > content.pages.findIndex((p) => p.kind === 'session')
        }
        onStopReason={(on) => setStopReason(component.id, on)}
      />
    )
  } else if (page) {
    right = (
      <PageSettings
        key={page.id}
        page={page}
        targets={conditionTargets(content, page.id)}
        screenTargets={canScreen(content, page.id) ? screeningTargets(content, page.id) : undefined}
        onChange={(p) => updatePage(page.id, () => p)}
        onDelete={() => deletePage(page.id)}
        readOnly={readOnly}
      />
    )
  }

  const border = isDark ? 'border-border-dark' : 'border-border'

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center" role="dialog" aria-modal="true" aria-label={isProject ? "Project survey editor" : "Survey template editor"}>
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
            {isProject ? '‹ Project' : '‹ Survey Templates'}
          </button>
          {isProject ? (
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <h2 className={`text-heading-sm font-semibold truncate ${strong(isDark)}`}>Survey</h2>
                <span className="badge-warning">Project copy</span>
              </div>
              <p className={`text-caption ${muted(isDark)}`}>
                {doc.kind === 'project' && doc.s.template
                  ? `Based on template ${doc.s.template.name} (version ${doc.s.templateVersion}). Changes here stay in this project.`
                  : 'Changes here stay in this project.'}
              </p>
            </div>
          ) : (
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
          )}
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
                {dirty ? '● Not saved' : `✓ Saved · version ${docVersion(doc)}`}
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
              changed={changed}
              pages={content.pages}
              selectedPageId={pageId}
              onSelect={(id) => {
                setPageId(id)
                setComponentId(null)
                setPanel('page')
              }}
              onReorder={(pages) => setContent((c) => ({ ...c, pages }))}
              onAdd={addPage}
              onAddStopReason={addStopReasonPage}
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
                  changed={changed}
                  canReset={(id) => !!baseContent && !!findComponent(baseContent, id)}
                  onReset={resetComponent}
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

      {shareOpen && tpl && (
        <ShareDialog
          template={tpl}
          onChange={(t) => {
            // Sharing bumps nothing in the content; keep local edits.
            setDoc({ kind: 'template', t: { ...tpl, shares: t.shares } })
            onSaved?.({ ...tpl, shares: t.shares })
          }}
          onClose={() => setShareOpen(false)}
        />
      )}

      <ConfirmDialog
        isOpen={confirmClose}
        title="Discard changes?"
        message={isProject ? "Your changes to this survey are not saved." : "Your changes to this template are not saved."}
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
