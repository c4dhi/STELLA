import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { EnvVarSetting } from '../../../lib/agentSettings'
import AgentSettingsForm from './AgentSettingsForm'

// The language model settings, as the built-in agents declare them.
const settings: EnvVarSetting[] = [
  { name: 'LLM_PROVIDER', type: 'enum', label: 'Language model', group: 'Keys', default: 'openai', options: [{ value: 'openai' }, { value: 'custom' }] },
  { name: 'OPENAI_API_KEY', type: 'secret', group: 'Keys', when: { name: 'LLM_PROVIDER', is: 'openai' }, required: true },
  { name: 'CUSTOM_LLM_BASE_URL', type: 'string', format: 'url', group: 'Keys', when: { name: 'LLM_PROVIDER', is: 'custom' }, required: true },
  { name: 'CUSTOM_LLM_API_KEY', type: 'secret', group: 'Keys', when: { name: 'LLM_PROVIDER', is: 'custom' } },
]
const render = (values: Record<string, string>, stored: string[] = []) =>
  renderToStaticMarkup(
    <AgentSettingsForm
      settings={settings} values={values} onChange={() => {}} isDark={false}
      storedSecrets={new Set(stored)} custom={null} customCount={0} initialTab="Keys"
    />,
  )

describe('AgentSettingsForm: settings that depend on another one', () => {
  it('asks for an OpenAI key by default', () => {
    const html = render({})
    expect(html).toContain('OPENAI_API_KEY')
    expect(html).not.toContain('CUSTOM_LLM')
    expect(html).toContain('needs attention')
  })

  it('asks for the server instead once a custom one is chosen', () => {
    const html = render({ LLM_PROVIDER: 'custom' })
    expect(html).not.toContain('OPENAI_API_KEY')
    expect(html).toContain('CUSTOM_LLM_BASE_URL')
    expect(html).toContain('CUSTOM_LLM_API_KEY')
    expect(html).toContain('needs attention')
  })

  it('says an address is stored without showing it', () => {
    const html = render({ LLM_PROVIDER: 'custom' }, ['CUSTOM_LLM_BASE_URL'])
    expect(html).toContain('stored — type to replace')
    expect(html).not.toContain('needs attention')
  })
})
