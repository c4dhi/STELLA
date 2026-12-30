/**
 * Typed agent settings (#585): the variables an agent type declares in its
 * manifest's `env` block (`env.required`, `env.optional`), as the server
 * resolved them into `requirements`, shown as one control each, in tabs.
 *
 * `checkEnvVarValue` is a copy of the backend's in
 * `src/agent-package/env-var-settings.ts`, which has the final say on save and
 * deploy; change both together.
 */

export type EnvVarSettingType = 'string' | 'secret' | 'boolean' | 'integer' | 'number' | 'enum'

export interface EnvVarSetting {
  name: string
  type?: EnvVarSettingType
  label?: string
  description?: string
  default?: string
  agentDefault?: string
  unsetLabel?: string
  group?: string
  advanced?: boolean
  min?: number
  max?: number
  step?: number
  unit?: string
  options?: { value: string; label?: string }[]
  /** A fixed check for a string; manifests can't bring a regular expression. */
  format?: EnvVarFormat
  required?: boolean
  /** The setting only applies while another one has this value. */
  when?: { name: string; is: string }
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\/[^/]/.test(value) && URL.canParse(value)
}

/** The fixed checks a string setting may name with `format`. */
const FORMAT_CHECKS = {
  language: { test: (v: string) => /^[a-z]{2}$/.test(v), problem: 'must be a two-letter language code, e.g. "de"' },
  'language-or-auto': {
    test: (v: string) => v === 'auto' || /^[a-z]{2}$/.test(v),
    problem: 'must be "auto" or a two-letter language code, e.g. "de"',
  },
  url: { test: isHttpUrl, problem: 'must be an http:// or https:// address' },
} as const
export type EnvVarFormat = keyof typeof FORMAT_CHECKS

/** The manifest's env block, as `requirements.env` carries it. */
export interface DeclaredEnv {
  required: string[]
  optional: EnvVarSetting[]
}

export interface SettingsTab {
  id: string
  label: string
  settings: EnvVarSetting[]
}

// No run of digits can be split two ways, so this is linear on any input (ReDoS).
const NUMBER_RE = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/

/** Why `value` does not fit `setting`, or null when it does. */
export function checkEnvVarValue(setting: EnvVarSetting, value: string): string | null {
  switch (setting.type) {
    case 'boolean':
      return value === 'true' || value === 'false' ? null : 'must be true or false'
    case 'integer':
    case 'number': {
      if (!NUMBER_RE.test(value.trim())) return 'must be a number'
      const n = Number(value)
      if (setting.type === 'integer' && !Number.isInteger(n)) return 'must be a whole number'
      const { min, max } = setting
      if ((min !== undefined && n < min) || (max !== undefined && n > max)) {
        if (min !== undefined && max !== undefined) return `must be between ${min} and ${max}`
        return min !== undefined ? `must be at least ${min}` : `must be at most ${max}`
      }
      return null
    }
    case 'enum': {
      const values = (setting.options ?? []).map((o) => o.value)
      return values.includes(value) ? null : `must be one of: ${values.join(', ')}`
    }
    default: {
      const check = setting.format ? FORMAT_CHECKS[setting.format] : undefined
      return check && !check.test(value) ? check.problem : null
    }
  }
}

/** Every variable the agent type declares, required keys (as secrets) first. */
export function settingsFromEnv(env: DeclaredEnv | null | undefined): EnvVarSetting[] {
  if (!env) return []
  return [
    ...env.required.map((name): EnvVarSetting => ({ name, type: 'secret', required: true, group: 'Keys' })),
    ...env.optional,
  ]
}

/**
 * The settings that apply to these values: a setting with `when` does only
 * while the one it names has that value, given or by default.
 */
export function applicableSettings(settings: EnvVarSetting[], values: Record<string, string>): EnvVarSetting[] {
  const byName = new Map(settings.map((s) => [s.name, s]))
  return settings.filter(({ when }) => {
    if (!when) return true
    const other = byName.get(when.name)
    return (values[when.name]?.trim() || (other?.default ?? other?.agentDefault)) === when.is
  })
}

/** The variables a deploy that changes nothing needs. */
export function requiredByDefault(env: DeclaredEnv): string[] {
  return applicableSettings(settingsFromEnv(env), {}).filter((s) => s.required).map((s) => s.name)
}

/**
 * Whether a template's stored value of this setting never reaches the browser:
 * secrets, untyped settings (which may be a key) and addresses.
 */
export function isWriteOnly(setting: EnvVarSetting): boolean {
  return !setting.type || setting.type === 'secret' || setting.format === 'url'
}

/** The settings of an agent type, from what the server resolved from its agent.yaml. */
export function settingsOfType(type: { requirements?: { env: DeclaredEnv } | null } | null | undefined): EnvVarSetting[] {
  return settingsFromEnv(type?.requirements?.env)
}

/**
 * One tab per group, in the order the manifest first uses each: keys every
 * deploy needs first, settings without a group under "General", and everything marked
 * advanced together in a last "Advanced" tab.
 */
export function settingsTabs(settings: EnvVarSetting[]): SettingsTab[] {
  const tabs: SettingsTab[] = []
  const tab = (id: string) => {
    let t = tabs.find((x) => x.id === id)
    if (!t) {
      t = { id, label: id, settings: [] }
      tabs.push(t)
    }
    return t
  }
  for (const s of settings) {
    if (s.required && !s.when) tab('Keys').settings.push(s)
  }
  for (const s of settings) {
    if (!(s.required && !s.when) && !s.advanced) tab(s.group || 'General').settings.push(s)
  }
  for (const s of settings) {
    if (!(s.required && !s.when) && s.advanced) tab('Advanced').settings.push(s)
  }
  return tabs
}

/** What the setting is when nobody sets it, in words. */
export function defaultLabel(setting: EnvVarSetting): string {
  const value = setting.default ?? setting.agentDefault
  if (value === undefined) return setting.unsetLabel ?? 'not set'
  if (setting.type === 'boolean') return value === 'true' ? 'On' : 'Off'
  if (setting.type === 'enum') return setting.options?.find((o) => o.value === value)?.label ?? value
  return setting.unit ? `${value} ${setting.unit}` : value
}

/** Split a set of variables into declared settings and custom ones. */
export function splitVariables(
  settings: EnvVarSetting[],
  variables: Record<string, string>,
): { settings: Record<string, string>; custom: Record<string, string> } {
  const declared = new Set(settings.map((s) => s.name))
  const out = { settings: {} as Record<string, string>, custom: {} as Record<string, string> }
  for (const [key, value] of Object.entries(variables)) {
    if (declared.has(key)) out.settings[key] = value
    else out.custom[key] = value
  }
  return out
}

/**
 * The declared settings that apply to `values` and whose (non-empty) value does
 * not fit. Pass `checked` to look at only some of the values.
 */
export function invalidSettings(
  settings: EnvVarSetting[],
  values: Record<string, string>,
  checked: Record<string, string> = values,
): Record<string, string> {
  const invalid: Record<string, string> = {}
  for (const s of applicableSettings(settings, values)) {
    const value = checked[s.name]
    if (value === undefined || value === '' || s.type === 'secret') continue
    const problem = checkEnvVarValue(s, value)
    if (problem) invalid[s.name] = problem
  }
  return invalid
}

/**
 * The keys a template edit takes out: settings it stored that were reset, and
 * custom keys whose row was deleted. A stored secret stays until replaced, as
 * its value never reaches the browser.
 */
export function removedTemplateKeys(
  template: { variableKeys: string[]; settings?: Record<string, string> },
  settings: EnvVarSetting[],
  values: Record<string, string>,
  customKeys: string[],
): string[] {
  const declared = new Set(settings.map((s) => s.name))
  const custom = new Set(customKeys)
  return template.variableKeys.filter((k) =>
    declared.has(k) ? template.settings?.[k] !== undefined && values[k] === undefined : !custom.has(k),
  )
}

export interface MigrationNote {
  key: string
  /** The stored value, for declared non-secret settings only. */
  value?: string
  note: string
}

/**
 * What became of each variable a template stored before settings had types:
 * a setting, a setting whose value no longer fits, a stored secret, or a
 * custom variable (naming the declared setting it was probably meant to be).
 */
export function migrationNotes(
  template: { variableKeys: string[]; settings?: Record<string, string>; invalid?: Record<string, string> },
  settings: EnvVarSetting[],
): MigrationNote[] {
  const byName = new Map(settings.map((s) => [s.name, s]))
  const bare = (k: string) => k.replace(/^STELLA_/, '')
  return template.variableKeys.map((key) => {
    const setting = byName.get(key)
    const value = template.settings?.[key]
    if (setting?.type === 'secret') return { key, note: 'stored key, kept as it is' }
    if (setting && isWriteOnly(setting)) return { key, note: 'stored value, kept as it is' }
    if (setting) {
      const problem = template.invalid?.[key]
      return { key, value, note: problem ? `setting, but it ${problem}: needs a value` : `the "${setting.label ?? key}" setting` }
    }
    const near = settings.find((s) => s.name !== key && (bare(s.name).startsWith(bare(key)) || bare(key).startsWith(bare(s.name))))
    return {
      key,
      note: near
        ? `not declared (did you mean ${near.name}?): kept as a custom variable`
        : 'not declared by this agent: kept as a custom variable',
    }
  })
}

/**
 * The tab the settings open on: `preferred` when the agent has it, otherwise
 * the first tab that is not Keys (the template editor's habit), then any.
 */
export function firstSettingsTab(tabs: SettingsTab[], preferred?: string): string {
  return tabs.find((t) => t.id === preferred)?.id ?? tabs.find((t) => t.id !== 'Keys')?.id ?? tabs[0]?.id ?? 'custom'
}

/**
 * The wizard's settings screens (#892): where to start, only when the agent has
 * saved templates (or they are still loading), then the settings.
 */
export function settingsSteps(templatesLoading: boolean, templateCount: number): ('envtemplate' | 'envvars')[] {
  return templatesLoading || templateCount > 0 ? ['envtemplate', 'envvars'] : ['envvars']
}

/** Whether picking `next` starts the settings over: only a different starting point does. */
export function startsOver(current: { id: string } | null, next: { id: string } | null): boolean {
  return (current?.id ?? null) !== (next?.id ?? null)
}
