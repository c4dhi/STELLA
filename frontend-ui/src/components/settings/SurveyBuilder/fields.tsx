/** Small form pieces shared by the survey builder panels (#1184). */
import type { ReactNode } from 'react'
import { useThemeStore } from '../../../store/themeStore'
import type { ChoiceOption } from './surveyContent'
import { newId } from './builderUtils'

export function useIsDark(): boolean {
  return useThemeStore().resolvedTheme === 'dark'
}

export function muted(isDark: boolean): string {
  return isDark ? 'text-content-inverse-secondary' : 'text-content-secondary'
}

export function faint(isDark: boolean): string {
  return isDark ? 'text-content-inverse-tertiary' : 'text-content-tertiary'
}

export function strong(isDark: boolean): string {
  return isDark ? 'text-content-inverse' : 'text-content'
}

export function SectionTitle({ children }: { children: ReactNode }) {
  const isDark = useIsDark()
  return (
    <div className={`text-caption font-medium uppercase tracking-wider mb-2 ${faint(isDark)}`}>{children}</div>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  const isDark = useIsDark()
  return (
    <label className="block mb-4">
      <span className={`block text-body-sm font-medium mb-1.5 ${strong(isDark)}`}>{label}</span>
      {children}
      {hint && <span className={`block text-caption mt-1.5 ${faint(isDark)}`}>{hint}</span>}
    </label>
  )
}

export function Toggle({
  label,
  checked,
  onChange,
  hint,
}: {
  label: string
  checked: boolean
  onChange: (v: boolean) => void
  hint?: string
}) {
  const isDark = useIsDark()
  return (
    <div className="mb-4">
      <label className="flex items-center justify-between gap-3 cursor-pointer">
        <span className={`text-body-sm ${strong(isDark)}`}>{label}</span>
        <input
          type="checkbox"
          role="switch"
          className="sr-only peer"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span
          aria-hidden
          className={`relative inline-block w-10 h-6 rounded-full flex-shrink-0 transition-colors peer-disabled:opacity-50 ${
            checked
              ? isDark ? 'bg-primary-500' : 'bg-neutral-900'
              : isDark ? 'bg-zinc-700' : 'bg-neutral-300'
          }`}
        >
          <span
            className={`absolute top-1 w-4 h-4 rounded-full bg-white shadow transition-all ${checked ? 'left-5' : 'left-1'}`}
          />
        </span>
      </label>
      {hint && <p className={`text-caption mt-1 ${faint(isDark)}`}>{hint}</p>}
    </div>
  )
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
  ariaLabel: string
}) {
  const isDark = useIsDark()
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={`flex p-1 rounded-lg ${isDark ? 'bg-surface-dark-tertiary' : 'bg-surface-secondary'}`}
    >
      {options.map((o) => {
        const active = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(o.value)}
            className={`flex-1 px-2 py-1.5 rounded-md text-body-sm transition-colors ${
              active
                ? isDark ? 'bg-surface-dark-secondary text-content-inverse shadow-sm' : 'bg-white text-content shadow-sm'
                : muted(isDark)
            }`}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

/** Optional number: an empty field means undefined. */
export function NumberInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
  min,
  max,
  step,
}: {
  value: number | undefined
  onChange: (v: number | undefined) => void
  placeholder?: string
  ariaLabel?: string
  min?: number
  max?: number
  step?: number
}) {
  return (
    <input
      type="number"
      className="input-field"
      aria-label={ariaLabel}
      value={value ?? ''}
      placeholder={placeholder}
      min={min}
      max={max}
      step={step}
      onChange={(e) => {
        const raw = e.target.value
        if (raw === '') return onChange(undefined)
        const n = Number(raw)
        if (Number.isFinite(n)) onChange(n)
      }}
    />
  )
}

/** Edits a list of options or matrix rows: label, move up/down, remove, add. */
export function OptionListEditor({
  items,
  onChange,
  addLabel,
  idPrefix,
}: {
  items: ChoiceOption[]
  onChange: (items: ChoiceOption[]) => void
  addLabel: string
  idPrefix: string
}) {
  const isDark = useIsDark()
  const move = (i: number, d: number) => {
    const j = i + d
    if (j < 0 || j >= items.length) return
    const next = [...items]
    ;[next[i], next[j]] = [next[j], next[i]]
    onChange(next)
  }
  const iconBtn = `p-1 rounded transition-colors disabled:opacity-30 ${
    isDark ? 'hover:bg-white/10 text-content-inverse-secondary' : 'hover:bg-surface-secondary text-content-secondary'
  }`
  return (
    <div className="space-y-2">
      {items.map((o, i) => (
        <div key={o.id} className="flex items-center gap-1.5">
          <input
            className="input-field !py-2"
            value={o.label}
            aria-label={`${addLabel.replace('Add ', '')} ${i + 1}`}
            onChange={(e) => onChange(items.map((x) => (x.id === o.id ? { ...x, label: e.target.value } : x)))}
          />
          <button type="button" className={iconBtn} title="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
            ↑
          </button>
          <button type="button" className={iconBtn} title="Move down" disabled={i === items.length - 1} onClick={() => move(i, 1)}>
            ↓
          </button>
          <button type="button" className={iconBtn} title="Remove" onClick={() => onChange(items.filter((x) => x.id !== o.id))}>
            ×
          </button>
        </div>
      ))}
      <button
        type="button"
        className={`text-body-sm ${muted(isDark)} hover:underline`}
        onClick={() => onChange([...items, { id: newId(idPrefix), label: '' }])}
      >
        + {addLabel}
      </button>
    </div>
  )
}
