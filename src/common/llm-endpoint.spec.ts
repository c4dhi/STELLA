import { serverLlm } from './llm-endpoint.js'

const from = (env: Record<string, string>) => serverLlm((name) => env[name])
const custom = { LLM_PROVIDER: 'custom', CUSTOM_LLM_BASE_URL: 'http://llm:4000/v1', CUSTOM_LLM_MODEL: 'm' }

describe('serverLlm', () => {
  it('is OpenAI unless custom is chosen', () => {
    expect(from({})).toEqual({ provider: 'openai' })
    expect(from({ LLM_PROVIDER: 'openai', CUSTOM_LLM_MODEL: 'm' })).toEqual({ provider: 'openai' })
  })

  it('reads the custom server, whose key is optional and never the OpenAI one', () => {
    expect(from({ ...custom, OPENAI_API_KEY: 'sk-real' })).toEqual({
      provider: 'custom', baseURL: 'http://llm:4000/v1', apiKey: 'not-needed', model: 'm', reasoningEffort: undefined, extraTokens: 0,
    })
    expect(from({ ...custom, CUSTOM_LLM_API_KEY: 'k', CUSTOM_LLM_REASONING_EFFORT: 'low', CUSTOM_LLM_EXTRA_TOKENS: '60' }))
      .toMatchObject({ apiKey: 'k', reasoningEffort: 'low', extraTokens: 60 })
  })

  it('names every problem at once', () => {
    expect(() => from({ LLM_PROVIDER: 'custom' })).toThrow(/CUSTOM_LLM_BASE_URL is not set; CUSTOM_LLM_MODEL is not set/)
    expect(() => from({ ...custom, CUSTOM_LLM_BASE_URL: 'llm:4000' })).toThrow(/http/)
    expect(() => from({ LLM_PROVIDER: 'azure' })).toThrow(/openai.*custom/)
  })
})
