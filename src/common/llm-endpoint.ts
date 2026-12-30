/**
 * Which language model service the server's own AI features use (today: the
 * plan generator): OpenAI, or a custom server that speaks the OpenAI chat
 * completions API. The names are the ones agents take (`llm/endpoint.py` in the
 * SDK), but these are the server's own settings. An agent gets its settings
 * from its deployment, so the operator's key never reaches a pod.
 */
export type ServerLlm =
  | { provider: 'openai' }
  | {
      provider: 'custom'
      baseURL: string
      apiKey: string
      model: string
      reasoningEffort?: string
      /** Added to the token limit, for a model that thinks before it answers. */
      extraTokens: number
    }

/** The OpenAI client insists on a key; this is sent when the server needs none. */
const NO_API_KEY = 'not-needed'

/** Throws, naming every problem, when the custom server is only half configured. */
export function serverLlm(get: (name: string) => string | undefined): ServerLlm {
  const read = (name: string) => (get(name) ?? '').trim()

  const provider = read('LLM_PROVIDER') || 'openai'
  if (provider === 'openai') return { provider }
  if (provider !== 'custom') throw new Error(`LLM_PROVIDER must be 'openai' or 'custom', not '${provider}'`)

  const baseURL = read('CUSTOM_LLM_BASE_URL')
  const model = read('CUSTOM_LLM_MODEL')
  const extra = read('CUSTOM_LLM_EXTRA_TOKENS') || '0'
  const problems: string[] = []
  if (!baseURL) problems.push('CUSTOM_LLM_BASE_URL is not set')
  else if (!/^https?:\/\/[^/]/.test(baseURL) || !URL.canParse(baseURL)) {
    problems.push('CUSTOM_LLM_BASE_URL must be an http:// or https:// address')
  }
  if (!model) problems.push('CUSTOM_LLM_MODEL is not set')
  if (!/^\d+$/.test(extra)) problems.push('CUSTOM_LLM_EXTRA_TOKENS must be a whole number, 0 or more')
  if (problems.length > 0) throw new Error(`LLM_PROVIDER is 'custom', but ${problems.join('; ')}`)

  return {
    provider,
    baseURL,
    apiKey: read('CUSTOM_LLM_API_KEY') || NO_API_KEY,
    model,
    reasoningEffort: read('CUSTOM_LLM_REASONING_EFFORT') || undefined,
    extraTokens: Number(extra),
  }
}
