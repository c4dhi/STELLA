import { describe, expect, it } from 'vitest'
import {
  applicableSettings,
  checkEnvVarValue,
  defaultLabel,
  invalidSettings,
  migrationNotes,
  removedTemplateKeys,
  requiredByDefault,
  settingsFromEnv,
  settingsOfType,
  type DeclaredEnv,
  settingsTabs,
  splitVariables,
  type EnvVarSetting,
} from './agentSettings'

// A manifest's env block, as requirements.env carries it.
const env: DeclaredEnv = {
  required: ['OPENAI_API_KEY'],
  optional: [
    { name: 'BARGE_IN_ENABLED', type: 'boolean', group: 'Conversation', agentDefault: 'true' },
    { name: 'TTS_SPEED', type: 'number', group: 'Voice', min: 0.5, max: 2, unit: '×', agentDefault: '1.0' },
    { name: 'STELLA_TTS_PREROLL_MS', type: 'integer', group: 'Voice', advanced: true, unsetLabel: 'Automatic' },
    { name: 'STELLA_TTS_PLAYBACK', type: 'enum', group: 'Voice', default: 'auto', options: [{ value: 'auto', label: 'Auto' }, { value: 'sentence' }] },
    { name: 'STELLA_EXPERTS_DIR' },
  ],
}

describe('agent settings', () => {
  const settings = settingsFromEnv(env)

  it('lists the required key as a secret and the optional variables as settings', () => {
    expect(settings.map((s) => s.name)).toEqual([
      'OPENAI_API_KEY', 'BARGE_IN_ENABLED', 'TTS_SPEED', 'STELLA_TTS_PREROLL_MS', 'STELLA_TTS_PLAYBACK', 'STELLA_EXPERTS_DIR',
    ])
    expect(settings[0]).toMatchObject({ type: 'secret', required: true })
  })

  it('reads an agent type from its resolved requirements, and nothing without them', () => {
    expect(settingsOfType({ requirements: { env } }).map((s) => s.name)).toEqual(settings.map((s) => s.name))
    expect(settingsOfType({ requirements: null })).toEqual([])
    expect(settingsOfType(undefined)).toEqual([])
  })

  it('checks a string against its fixed format, never a regular expression from the manifest', () => {
    const lang: EnvVarSetting = { name: 'STELLA_LANGUAGE', format: 'language-or-auto' }
    expect(checkEnvVarValue(lang, 'auto')).toBeNull()
    expect(checkEnvVarValue(lang, 'de')).toBeNull()
    expect(checkEnvVarValue(lang, 'deu')).toBe('must be "auto" or a two-letter language code, e.g. "de"')
    expect(checkEnvVarValue({ name: 'TTS_LANGUAGE', format: 'language' }, 'auto')).toBe('must be a two-letter language code, e.g. "de"')
  })

  it('checks a very long number in linear time, as the backend does', () => {
    const started = Date.now()
    expect(checkEnvVarValue({ name: 'N', type: 'number' }, '1'.repeat(100_000) + 'x')).toBe('must be a number')
    expect(Date.now() - started).toBeLessThan(100)
  })

  it('makes tabs: keys first, groups in manifest order, General for ungrouped, Advanced last', () => {
    expect(settingsTabs(settings).map((t) => [t.id, t.settings.map((s) => s.name)])).toEqual([
      ['Keys', ['OPENAI_API_KEY']],
      ['Conversation', ['BARGE_IN_ENABLED']],
      ['Voice', ['TTS_SPEED', 'STELLA_TTS_PLAYBACK']],
      ['General', ['STELLA_EXPERTS_DIR']],
      ['Advanced', ['STELLA_TTS_PREROLL_MS']],
    ])
  })

  it('describes the default in words', () => {
    const by = (n: string) => settings.find((s) => s.name === n) as EnvVarSetting
    expect(defaultLabel(by('BARGE_IN_ENABLED'))).toBe('On')
    expect(defaultLabel(by('TTS_SPEED'))).toBe('1.0 ×')
    expect(defaultLabel(by('STELLA_TTS_PREROLL_MS'))).toBe('Automatic')
    expect(defaultLabel(by('STELLA_TTS_PLAYBACK'))).toBe('Auto')
    expect(defaultLabel(by('STELLA_EXPERTS_DIR'))).toBe('not set')
  })

  it('checks values exactly as the backend does', () => {
    const speed = settings[2]
    expect(checkEnvVarValue(speed, '3')).toBe('must be between 0.5 and 2')
    expect(checkEnvVarValue(speed, 'x')).toBe('must be a number')
    expect(checkEnvVarValue(settings[1], 'yes')).toBe('must be true or false')
    expect(invalidSettings(settings, { TTS_SPEED: '3', STELLA_TTS_PREROLL_MS: '', OPENAI_API_KEY: 'k' })).toEqual({
      TTS_SPEED: 'must be between 0.5 and 2',
    })
  })

  it('splits variables into declared settings and custom ones', () => {
    expect(splitVariables(settings, { TTS_SPEED: '1', STUDY_ARM: 'A' })).toEqual({
      settings: { TTS_SPEED: '1' },
      custom: { STUDY_ARM: 'A' },
    })
  })

  it('takes out the settings reset and the custom rows deleted, never a stored secret', () => {
    const template = {
      variableKeys: ['OPENAI_API_KEY', 'TTS_SPEED', 'BARGE_IN_ENABLED', 'STUDY_ARM', 'SITE'],
      settings: { TTS_SPEED: '0.9', BARGE_IN_ENABLED: 'false' },
    }
    // TTS_SPEED reset, BARGE_IN_ENABLED kept, STUDY_ARM row deleted.
    expect(removedTemplateKeys(template, settings, { BARGE_IN_ENABLED: 'false' }, ['SITE'])).toEqual([
      'TTS_SPEED',
      'STUDY_ARM',
    ])
  })

  it('says what became of each variable of a template written before typed settings', () => {
    const notes = migrationNotes(
      {
        variableKeys: ['OPENAI_API_KEY', 'BARGE_IN_ENABLED', 'TTS_SPEED', 'STELLA_EXPERTS_DIR', 'STUDY_ARM', 'TTS_PLAYBACK_MODE'],
        settings: { BARGE_IN_ENABLED: 'false', TTS_SPEED: '3' },
        invalid: { TTS_SPEED: 'must be between 0.5 and 2' },
      },
      settings,
    )
    expect(notes).toEqual([
      { key: 'OPENAI_API_KEY', note: 'stored key, kept as it is' },
      { key: 'BARGE_IN_ENABLED', value: 'false', note: 'the "BARGE_IN_ENABLED" setting' },
      { key: 'TTS_SPEED', value: '3', note: 'setting, but it must be between 0.5 and 2: needs a value' },
      { key: 'STELLA_EXPERTS_DIR', note: 'stored value, kept as it is' },
      { key: 'STUDY_ARM', note: 'not declared by this agent: kept as a custom variable' },
      { key: 'TTS_PLAYBACK_MODE', note: 'not declared (did you mean STELLA_TTS_PLAYBACK?): kept as a custom variable' },
    ])
  })
})

describe('settings that depend on another one (when)', () => {
  const env: DeclaredEnv = {
    required: [],
    optional: [
      { name: 'KIND', type: 'enum', group: 'Keys', default: 'cloud', options: [{ value: 'cloud' }, { value: 'own' }] },
      { name: 'CLOUD_KEY', type: 'secret', group: 'Keys', when: { name: 'KIND', is: 'cloud' }, required: true },
      { name: 'OWN_URL', type: 'string', format: 'url', group: 'Keys', when: { name: 'KIND', is: 'own' }, required: true },
    ],
  }
  const settings = settingsFromEnv(env)
  const shown = (values: Record<string, string>) =>
    settingsTabs(applicableSettings(settings, values)).map((t) => [t.id, t.settings.map((s) => s.name)])

  it('shows the choice first, then what it needs', () => {
    expect(shown({})).toEqual([['Keys', ['KIND', 'CLOUD_KEY']]])
    expect(shown({ KIND: 'own' })).toEqual([['Keys', ['KIND', 'OWN_URL']]])
  })

  it('names what an unchanged deploy needs', () => {
    expect(requiredByDefault(env)).toEqual(['CLOUD_KEY'])
  })

  it('checks a typed value against the choice a template made', () => {
    expect(invalidSettings(settings, { KIND: 'own', OWN_URL: 'x' }, { OWN_URL: 'x' })).toHaveProperty('OWN_URL')
    expect(invalidSettings(settings, { OWN_URL: 'x' })).toEqual({})
  })
})
