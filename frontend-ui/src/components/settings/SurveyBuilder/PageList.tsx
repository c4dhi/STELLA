/** Left column: pages in participant order, drag to reorder, add pages (#1184). */
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { PageKind, SurveyPage } from './surveyContent'
import { PAGE_KIND_LABELS } from './builderUtils'
import { faint, muted, strong, useIsDark } from './fields'

interface Props {
  pages: SurveyPage[]
  selectedPageId: string | null
  onSelect: (pageId: string) => void
  onReorder: (pages: SurveyPage[]) => void
  onAdd: (kind: PageKind) => void
  /** Adds the ready-made "Why did you stop?" page (#1186); shown once the survey has a session page. */
  onAddStopReason?: () => void
  onOpenSettings: () => void
  settingsSelected: boolean
  readOnly: boolean
  /** Project copy: ids of pages and components changed from the template. */
  changed?: Set<string>
}

function PageRow({
  page,
  index,
  selected,
  onSelect,
  readOnly,
  isChanged,
}: {
  page: SurveyPage
  index: number
  selected: boolean
  onSelect: () => void
  readOnly: boolean
  isChanged: boolean
}) {
  const isDark = useIsDark()
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: page.id,
    disabled: readOnly,
  })
  const session = page.kind === 'session'
  const sub =
    page.kind === 'questions'
      ? `Components · ${page.components.length}`
      : PAGE_KIND_LABELS[page.kind]
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.6 : 1 }}
      className={`flex items-stretch rounded-xl border transition-colors ${
        selected
          ? isDark ? 'border-primary-400 bg-surface-dark-tertiary' : 'border-neutral-900 bg-surface-secondary'
          : session
            ? isDark ? 'border-primary-500/40 bg-primary-900/20' : 'border-primary-200 bg-primary-50'
            : isDark ? 'border-border-dark bg-surface-dark-secondary' : 'border-border bg-white'
      }`}
    >
      {!readOnly && (
        <button
          type="button"
          className={`px-2 cursor-grab touch-none ${faint(isDark)}`}
          aria-label={`Drag page ${index + 1}`}
          {...attributes}
          {...listeners}
        >
          ⋮⋮
        </button>
      )}
      <button type="button" onClick={onSelect} className={`flex-1 text-left py-2.5 pr-3 ${readOnly ? 'pl-3' : ''}`}>
        <div className={`text-body-sm font-medium ${session ? (isDark ? 'text-primary-300' : 'text-primary-600') : strong(isDark)}`}>
          {index + 1} · {page.title || 'Untitled'}
        </div>
        <div className={`text-caption ${muted(isDark)}`}>
          {sub}
          {page.condition && <span className="text-sky-600"> · conditional</span>}
        </div>
      </button>
      {isChanged && (
        <span
          className="self-center mr-3 w-2 h-2 rounded-full bg-amber-500 flex-shrink-0"
          title="Changed in this project"
          aria-label="Changed in this project"
        />
      )}
    </div>
  )
}

export default function PageList({
  pages,
  selectedPageId,
  onSelect,
  onReorder,
  onAdd,
  onAddStopReason,
  onOpenSettings,
  settingsSelected,
  readOnly,
  changed,
}: Props) {
  const isDark = useIsDark()
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const sessionIndex = pages.findIndex((p) => p.kind === 'session')

  const handleDragEnd = (e: DragEndEvent) => {
    const { active, over } = e
    if (!over || active.id === over.id) return
    const from = pages.findIndex((p) => p.id === active.id)
    const to = pages.findIndex((p) => p.id === over.id)
    if (from < 0 || to < 0) return
    onReorder(arrayMove(pages, from, to))
  }

  const addBtn = `flex-1 px-2 py-2.5 rounded-xl border text-body-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
    isDark
      ? 'border-border-dark text-content-inverse hover:bg-surface-dark-tertiary'
      : 'border-border text-content hover:bg-surface-secondary'
  }`

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 overflow-y-auto p-4">
        <div className={`text-caption font-medium uppercase tracking-wider mb-3 ${faint(isDark)}`}>
          Pages · participant order
        </div>
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={pages.map((p) => p.id)} strategy={verticalListSortingStrategy}>
            <div className="space-y-2">
              {pages.map((p, i) => (
                <PageRow
                  key={p.id}
                  page={p}
                  index={i}
                  selected={!settingsSelected && p.id === selectedPageId}
                  onSelect={() => onSelect(p.id)}
                  readOnly={readOnly}
                  isChanged={!!changed && (changed.has(p.id) || p.components.some((c) => changed.has(c.id)))}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
        {pages.length === 0 && <p className={`text-body-sm ${muted(isDark)}`}>No pages yet.</p>}

        {!readOnly && (
          <>
            <div className={`text-caption font-medium uppercase tracking-wider mt-6 mb-2 ${faint(isDark)}`}>Add page</div>
            <div className="flex gap-2">
              <button type="button" className={addBtn} onClick={() => onAdd('questions')}>
                Components
              </button>
              <button type="button" className={addBtn} onClick={() => onAdd('fulltext')}>
                Full text
              </button>
              <button type="button" className={addBtn} onClick={() => onAdd('session')} disabled={sessionIndex >= 0}>
                Session
              </button>
            </div>
            {sessionIndex >= 0 && (
              <p className={`text-caption mt-2 ${faint(isDark)}`}>
                One session page per survey; it's already on page {sessionIndex + 1}.
              </p>
            )}
            {sessionIndex >= 0 && onAddStopReason && (
              <button type="button" className={`${addBtn} mt-2 w-full`} onClick={onAddStopReason}>
                "Why did you stop?" page
              </button>
            )}
          </>
        )}
      </div>
      <button
        type="button"
        onClick={onOpenSettings}
        className={`text-left px-4 py-4 border-t transition-colors ${
          isDark ? 'border-border-dark hover:bg-surface-dark-tertiary' : 'border-border hover:bg-surface-secondary'
        } ${settingsSelected ? (isDark ? 'bg-surface-dark-tertiary' : 'bg-surface-secondary') : ''}`}
      >
        <div className={`text-body-sm font-medium ${strong(isDark)}`}>Survey settings</div>
        <div className={`text-caption ${muted(isDark)}`}>No answer, progress bar, back button, texts, panels</div>
      </button>
    </div>
  )
}
