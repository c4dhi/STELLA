/**
 * Typed agent settings (#585): the env vars an agent manifest declares under
 * `env.required` and `env.optional`, read as settings with a type, and the one
 * check every entry point uses on a value (deploy, restart and wake through
 * deploy-request.ts, and env var template saves). A value is still a string:
 * what reaches the pod is unchanged.
 *
 * Plain functions on the manifest's `env` block (AgentRequirements['env']); the
 * manifest schema declares the fields. The frontend keeps a copy of
 * `checkEnvVarValue` in `frontend-ui/src/lib/agentSettings.ts`; change both together.
 */

export const ENV_VAR_SETTING_TYPES = ['string', 'secret', 'boolean', 'integer', 'number', 'enum'] as const
export type EnvVarSettingType = (typeof ENV_VAR_SETTING_TYPES)[number]

function isHttpUrl(value: string): boolean {
  return /^https?:\/\/[^/]/.test(value) && URL.canParse(value)
}

/**
 * Fixed checks a string setting may name with `format`. Manifests may not bring
 * their own regular expression (ReDoS); these are STELLA's, and safe.
 */
const FORMAT_CHECKS = {
  /** An ISO 639-1 code, e.g. "de". */
  language: { test: (v: string) => /^[a-z]{2}$/.test(v), problem: 'must be a two-letter language code, e.g. "de"' },
  /** An ISO 639-1 code, or "auto" to detect it. */
  'language-or-auto': {
    test: (v: string) => v === 'auto' || /^[a-z]{2}$/.test(v),
    problem: 'must be "auto" or a two-letter language code, e.g. "de"',
  },
  /** A web address. Never inline in a tool call: a stored key is sent to it (see isInlineSetting). */
  url: { test: isHttpUrl, problem: 'must be an http:// or https:// address' },
} as const
export const ENV_VAR_FORMATS = Object.keys(FORMAT_CHECKS) as [keyof typeof FORMAT_CHECKS, ...(keyof typeof FORMAT_CHECKS)[]]
export type EnvVarFormat = keyof typeof FORMAT_CHECKS

export interface EnvVarSettingOption {
  value: string
  label?: string
}

export interface EnvVarSetting {
  name: string
  /** Absent = free text, which is what every declared variable was before #585. */
  type?: EnvVarSettingType
  label?: string
  description?: string
  /** Injected into the pod when nothing else sets it. */
  default?: string
  /**
   * What the agent does when the variable is unset: shown, never injected.
   * For variables whose explicit value means more than leaving them unset (an
   * explicit BARGE_IN_ENABLED locks barge-in against the agent's own
   * declaration), so they cannot carry a `default`.
   */
  agentDefault?: string
  /** How to describe "unset" when it is not a value, e.g. "Automatic". */
  unsetLabel?: string
  group?: string
  advanced?: boolean
  min?: number
  max?: number
  step?: number
  unit?: string
  options?: EnvVarSettingOption[]
  format?: EnvVarFormat
  /**
   * Must be set at deploy. True for keys listed in `env.required`; an optional
   * entry sets it together with `when`, for a key only one choice needs.
   */
  required?: boolean
  /** The setting only applies while another one has this value. */
  when?: { name: string; is: string }
}

/** The manifest's env block, as AgentRequirements carries it. */
export interface DeclaredEnv {
  required: string[]
  optional: EnvVarSetting[]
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

/** Every variable the agent declares, required keys (as secrets) first. */
export function extractEnvVarSettings(env: DeclaredEnv | null | undefined): EnvVarSetting[] {
  if (!env) return []
  return [
    ...env.required.map((name): EnvVarSetting => ({ name, type: 'secret', required: true })),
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

/** The variables a deploy with these values still needs. An empty value counts as missing. */
export function missingEnvVars(env: DeclaredEnv | null | undefined, values: Record<string, string>): string[] {
  return applicableSettings(extractEnvVarSettings(env), values)
    .filter((s) => s.required && !values[s.name]?.trim())
    .map((s) => s.name)
}

/** Declared keys are settings; anything else is a custom variable. */
export function classifyEnvVars(
  env: DeclaredEnv | null | undefined,
  variables: Record<string, string>,
): { settings: Record<string, string>; custom: Record<string, string> } {
  const declared = new Set(extractEnvVarSettings(env).map((s) => s.name))
  const settings: Record<string, string> = {}
  const custom: Record<string, string> = {}
  for (const [key, value] of Object.entries(variables)) {
    if (declared.has(key)) settings[key] = value
    else custom[key] = value
  }
  return { settings, custom }
}

/**
 * The declared keys whose value does not fit, with the reason. Custom keys and
 * settings that do not apply (see applicableSettings) are not checked, and neither is an empty value: templates may hold one, and the
 * agent reads it as unset.
 */
export function invalidEnvVarValues(
  env: DeclaredEnv | null | undefined,
  variables: Record<string, string>,
): Record<string, string> {
  const invalid: Record<string, string> = {}
  for (const setting of applicableSettings(extractEnvVarSettings(env), variables)) {
    const value = variables[setting.name]
    if (value === undefined || value === '') continue
    const problem = checkEnvVarValue(setting, value)
    if (problem) invalid[setting.name] = problem
  }
  return invalid
}

// Declared types whose value is not a secret: a read may return it (#585) and
// an MCP call may carry it (#1078). Everything else is write-only.
const INLINE_TYPES: ReadonlySet<string> = new Set(['string', 'boolean', 'integer', 'number', 'enum'])

/**
 * Whether a setting's value may be shown and passed in a tool call. Only an
 * explicit non-secret type qualifies: an untyped setting may be a key from a
 * package written before #585, so it is treated as a secret. So is an address:
 * text that talks a chat into changing it would send the stored key elsewhere.
 */
export function isInlineSetting(setting: EnvVarSetting | undefined): boolean {
  return !!setting?.type && setting.format !== 'url' && INLINE_TYPES.has(setting.type)
}

/**
 * The keys among `keys` that are secrets for this agent type: declared
 * secrets, untyped settings and custom variables. These never travel in an MCP
 * call; they are filled through a secret request link instead (#1078).
 */
export function secretKeys(env: DeclaredEnv | null | undefined, keys: string[]): string[] {
  const settings = new Map(extractEnvVarSettings(env).map((s) => [s.name, s]))
  return keys.filter((key) => !isInlineSetting(settings.get(key)))
}
