/**
 * Centre canvas and component palette (#1184). Both sit inside the editor's
 * DndContext: palette tiles are draggable (`palette:<type>`), components on the
 * page are sortable by id, and the empty slot at the end is a drop zone.
 */
import { useDraggable, useDroppable } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { apiClient } from '../../../services/ApiClient'
import { COMPONENT_TYPES, type ComponentType, type SurveyComponent, type SurveyContent, type SurveyPage } from './surveyContent'
import { COMPONENT_LABELS, PAGE_KIND_LABELS } from './builderUtils'
import { SessionPageEditor } from './SettingsPanels'
import { faint, muted, strong, useIsDark } from './fields'

export const PALETTE_PREFIX = 'palette:'
export const CANVAS_END = 'canvas:end'

const PALETTE_ICONS: Record<ComponentType, string> = {
  text: '¶',
  image: '▣',
  consent: '✓',
  single_choice: '◉',
  multiple_choice: '☑',
  matrix: '▤',
  free_text: '✎',
  number: '#',
  slider: '↔',
}

function PaletteTile({ type, onAdd, disabled }: { type: ComponentType; onAdd: () => void; disabled: boolean }) {
  const isDark = useIsDark()
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `${PALETTE_PREFIX}${type}`, disabled })
  return (
    <button
      ref={setNodeRef}
      type="button"
      onClick={onAdd}
      disabled={disabled}
      title={`Add ${COMPONENT_LABELS[type].toLowerCase()}`}
      className={`flex flex-col items-center justify-center gap-1 py-3 rounded-xl border text-caption touch-none transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
        isDark
          ? 'border-border-dark text-content-inverse hover:bg-surface-dark-tertiary'
          : 'border-border text-content hover:bg-surface-secondary'
      } ${isDragging ? 'opacity-50' : ''}`}
      {...attributes}
      {...listeners}
    >
      <span className="text-heading-sm leading-none">{PALETTE_ICONS[type]}</span>
      {COMPONENT_LABELS[type]}
    </button>
  )
}

export function ComponentPalette({ onAdd, disabled }: { onAdd: (type: ComponentType) => void; disabled: boolean }) {
  const isDark = useIsDark()
  return (
    <div>
      <div className={`text-caption font-medium uppercase tracking-wider mb-3 ${faint(isDark)}`}>
        Components · drag onto the page
      </div>
      <div className="grid grid-cols-3 gap-2">
        {COMPONENT_TYPES.map((t) => (
          <PaletteTile key={t} type={t} onAdd={() => onAdd(t)} disabled={disabled} />
        ))}
      </div>
    </div>
  )
}

function summary(c: SurveyComponent): string {
  const parts = [COMPONENT_LABELS[c.type]]
  if ('answer' in c) parts.push(c.answer)
  if ((c.type === 'single_choice' || c.type === 'multiple_choice') && c.order === 'shuffle') parts.push('shuffled')
  if (c.type === 'matrix' && c.rowOrder === 'shuffle') parts.push('rows shuffled')
  if (c.type === 'number' && (c.min !== undefined || c.max !== undefined)) parts.push(`${c.min ?? ''}–${c.max ?? ''}`)
  return parts.join(' · ').toUpperCase()
}

function Preview({ c, showNoAnswer }: { c: SurveyComponent; showNoAnswer: boolean }) {
  const isDark = useIsDark()
  const noAnswer = 'answer' in c && c.answer !== 'required' && showNoAnswer
  const dot = `inline-block w-3.5 h-3.5 border rounded-full ${isDark ? 'border-zinc-500' : 'border-neutral-400'}`
  const box = `inline-block w-3.5 h-3.5 border rounded ${isDark ? 'border-zinc-500' : 'border-neutral-400'}`
  const empty = (s: string) => <span className={`italic ${faint(isDark)}`}>{s}</span>
  switch (c.type) {
    case 'text':
      return <p className={`text-body-sm whitespace-pre-wrap ${strong(isDark)}`}>{c.body || empty('Empty text block')}</p>
    case 'image':
      return c.imageId ? (
        <figure>
          <img src={apiClient.surveyImageUrl(c.imageId)} alt={c.alt} className="max-h-48 rounded-lg" />
          {c.caption && <figcaption className={`text-caption mt-1 ${muted(isDark)}`}>{c.caption}</figcaption>}
        </figure>
      ) : (
        empty('No image uploaded yet')
      )
    case 'consent':
      return (
        <div>
          <div
            className={`p-3 rounded-lg text-body-sm max-h-24 overflow-hidden whitespace-pre-wrap ${
              isDark ? 'bg-surface-dark-tertiary text-content-inverse-secondary' : 'bg-surface-secondary text-content-secondary'
            }`}
          >
            {c.text || empty('No consent text yet')}
          </div>
          <div className={`flex items-center gap-2 mt-2 text-body-sm ${strong(isDark)}`}>
            <span className={box} /> {c.checkboxLabel}
          </div>
        </div>
      )
    default:
      break
  }
  return (
    <div>
      <p className={`text-body font-medium mb-2 ${strong(isDark)}`}>{c.question || empty('Untitled question')}</p>
      {(c.type === 'single_choice' || c.type === 'multiple_choice') && (
        <ul className="space-y-1">
          {c.options.length === 0 && <li>{empty('No options yet')}</li>}
          {c.options.map((o) => (
            <li key={o.id} className={`flex items-center gap-2 text-body-sm ${strong(isDark)}`}>
              <span className={c.type === 'single_choice' ? dot : box} /> {o.label || empty('Empty option')}
            </li>
          ))}
          {noAnswer && (
            <li className={`flex items-center gap-2 text-body-sm italic ${faint(isDark)}`}>
              <span className={`${dot} border-dashed`} /> No answer · added because the question isn't required
            </li>
          )}
        </ul>
      )}
      {c.type === 'matrix' && (
        <div className="overflow-x-auto">
          <table className="w-full text-body-sm">
            <thead>
              <tr>
                <th />
                {c.pointLabels.map((l, i) => (
                  <th key={i} className={`px-1 font-normal text-caption ${muted(isDark)}`}>
                    {l || i + 1}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {c.rows.length === 0 && (
                <tr>
                  <td>{empty('No rows yet')}</td>
                </tr>
              )}
              {c.rows.map((r) => (
                <tr key={r.id}>
                  <td className={`py-1 pr-2 ${strong(isDark)}`}>{r.label || empty('Empty row')}</td>
                  {c.pointLabels.map((_, i) => (
                    <td key={i} className="text-center">
                      <span className={dot} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {noAnswer && (
            <p className={`text-caption italic mt-1 ${faint(isDark)}`}>
              Participants also get a "No answer" choice on each row, because the question isn't required.
            </p>
          )}
        </div>
      )}
      {(c.type === 'free_text' || c.type === 'number') && (
        <div
          className={`rounded-lg border ${c.type === 'free_text' && c.multiline ? 'h-16' : 'h-9 w-40'} ${
            isDark ? 'border-border-dark bg-surface-dark-tertiary' : 'border-border bg-surface-secondary'
          }`}
        />
      )}
      {c.type === 'slider' && (
        <div>
          <div className={`h-1.5 rounded-full ${isDark ? 'bg-zinc-700' : 'bg-neutral-200'}`} />
          <div className={`flex justify-between text-caption mt-1 ${muted(isDark)}`}>
            <span>{c.minLabel || c.min}</span>
            <span>{c.maxLabel || c.max}</span>
          </div>
        </div>
      )}
    </div>
  )
}

function ComponentCard({
  c,
  selected,
  onSelect,
  showNoAnswer,
  readOnly,
  isChanged,
  onReset,
}: {
  c: SurveyComponent
  selected: boolean
  onSelect: () => void
  showNoAnswer: boolean
  readOnly: boolean
  isChanged: boolean
  /** Set when the template has this component, so it can be put back. */
  onReset?: () => void
}) {
  const isDark = useIsDark()
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: c.id, disabled: readOnly })
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 }}
      onClick={onSelect}
      data-testid={`component-${c.id}`}
      className={`relative flex gap-2 p-4 rounded-xl border-2 cursor-pointer transition-colors ${
        isChanged && !selected ? (isDark ? 'bg-amber-500/5' : 'bg-amber-50/60') : ''
      } ${
        selected
          ? isDark ? 'border-primary-400' : 'border-primary-500'
          : isDark ? 'border-border-dark hover:border-border-dark-secondary' : 'border-border hover:border-border-secondary'
      }`}
    >
      {!readOnly && (
        <button
          type="button"
          className={`self-start cursor-grab touch-none ${faint(isDark)}`}
          aria-label="Drag to reorder"
          onClick={(e) => e.stopPropagation()}
          {...attributes}
          {...listeners}
        >
          ⋮⋮
        </button>
      )}
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <span className={`text-caption tracking-wider ${selected ? 'text-primary-500' : faint(isDark)}`}>{summary(c)}</span>
          <span className="flex items-center gap-2">
            {c.condition && <span className="badge-primary">Conditional</span>}
            {isChanged && (
              <span className="text-caption font-medium uppercase tracking-wider text-amber-600">
                Changed in this project
                {onReset && !readOnly && (
                  <>
                    {' · '}
                    <button
                      type="button"
                      className="underline normal-case"
                      onClick={(e) => {
                        e.stopPropagation()
                        onReset()
                      }}
                    >
                      Reset to template
                    </button>
                  </>
                )}
              </span>
            )}
          </span>
        </div>
        <Preview c={c} showNoAnswer={showNoAnswer} />
      </div>
    </div>
  )
}

function DropSlot({ disabled }: { disabled: boolean }) {
  const isDark = useIsDark()
  const { setNodeRef, isOver } = useDroppable({ id: CANVAS_END, disabled })
  if (disabled) return null
  return (
    <div
      ref={setNodeRef}
      className={`py-6 rounded-xl border-2 border-dashed text-center text-body-sm transition-colors ${
        isOver
          ? 'border-primary-500 text-primary-500'
          : isDark ? 'border-border-dark text-content-inverse-tertiary' : 'border-border text-content-tertiary'
      }`}
    >
      Drag a component here
    </div>
  )
}

interface CanvasProps {
  content: SurveyContent
  page: SurveyPage | undefined
  selectedComponentId: string | null
  onSelectComponent: (id: string) => void
  onSelectPage: () => void
  onPageChange: (p: SurveyPage) => void
  readOnly: boolean
  changed?: Set<string>
  canReset?: (componentId: string) => boolean
  onReset?: (componentId: string) => void
}

export default function PageCanvas({
  content,
  page,
  selectedComponentId,
  onSelectComponent,
  onSelectPage,
  onPageChange,
  readOnly,
  changed,
  canReset,
  onReset,
}: CanvasProps) {
  const isDark = useIsDark()
  if (!page) {
    return (
      <div className={`h-full flex items-center justify-center text-body ${muted(isDark)}`}>
        Add a page on the left to start.
      </div>
    )
  }
  const index = content.pages.findIndex((p) => p.id === page.id)
  return (
    <div className="max-w-3xl mx-auto">
      <div className="flex items-center justify-between mb-3">
        <span className={`text-caption uppercase tracking-wider ${faint(isDark)}`}>
          Page {index + 1} of {content.pages.length} · {PAGE_KIND_LABELS[page.kind]}
        </span>
        {page.kind !== 'session' && (
          <button type="button" onClick={onSelectPage} className="btn-secondary !py-1 !px-3 text-body-sm">
            Show page: {page.condition ? 'conditional' : 'always'}
          </button>
        )}
      </div>
      <div className="card p-6">
        <h2 className={`text-heading font-semibold mb-5 ${strong(isDark)}`}>{page.title || 'Untitled'}</h2>

        {page.kind === 'questions' && (
          <SortableContext items={page.components.map((c) => c.id)} strategy={verticalListSortingStrategy}>
            <div className="space-y-3">
              {page.components.map((c) => (
                <ComponentCard
                  key={c.id}
                  c={c}
                  selected={c.id === selectedComponentId}
                  onSelect={() => onSelectComponent(c.id)}
                  showNoAnswer={content.settings.showNoAnswer}
                  readOnly={readOnly}
                  isChanged={!!changed?.has(c.id)}
                  onReset={onReset && canReset?.(c.id) ? () => onReset(c.id) : undefined}
                />
              ))}
              <DropSlot disabled={readOnly} />
            </div>
          </SortableContext>
        )}

        {page.kind === 'fulltext' && (
          <fieldset disabled={readOnly}>
            <div className={`flex justify-between text-caption mb-1.5 ${faint(isDark)}`}>
              <span>Page text</span>
              <span>Markdown</span>
            </div>
            <textarea
              className="input-field font-mono text-body-sm"
              rows={16}
              aria-label="Page text"
              value={page.body ?? ''}
              onChange={(e) => onPageChange({ ...page, body: e.target.value })}
            />
            <p className={`text-caption mt-2 ${faint(isDark)}`}>
              One rich-text block: headings, lists, links and images, no questions. Good for instructions and debriefing.
            </p>
          </fieldset>
        )}

        {page.kind === 'session' && (
          <SessionPageEditor content={content} page={page} onChange={onPageChange} readOnly={readOnly} />
        )}
      </div>
    </div>
  )
}
