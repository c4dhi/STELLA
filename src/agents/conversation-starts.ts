/**
 * Who opens a conversation (#277), set per deployment as the env var
 * STELLA_CONVERSATION_STARTS (in an env var template or the deploy's own env vars).
 *
 * - `agent`: the agent speaks first. The participant's chat asks them to wait
 *   and takes no typing until the agent's first message, so nothing typed while
 *   the agent loads is lost.
 * - `participant`, or unset: the agent waits to be spoken to. Today's screen.
 *
 * It is a platform variable: every agent receives it like any other env var and
 * no manifest has to declare it. Deploy, restart and wake refuse any other value.
 */
export const CONVERSATION_STARTS_ENV = 'STELLA_CONVERSATION_STARTS'
export const CONVERSATION_STARTERS = ['agent', 'participant'] as const
export type ConversationStarter = (typeof CONVERSATION_STARTERS)[number]
export const DEFAULT_CONVERSATION_STARTER: ConversationStarter = 'participant'

function valueIn(env: Record<string, string> | null | undefined): string {
  return (env?.[CONVERSATION_STARTS_ENV] ?? '').trim()
}

/** Why the deployment's value is refused, or null when it is unset or allowed. */
export function conversationStartsProblem(env: Record<string, string>): string | null {
  const value = valueIn(env)
  if (value === '' || (CONVERSATION_STARTERS as readonly string[]).includes(value)) return null
  return `${CONVERSATION_STARTS_ENV} must be "agent" or "participant", not "${value}"`
}

/** Who opens the conversation for a deployment with this env. */
export function conversationStartsFrom(env: Record<string, string> | null | undefined): ConversationStarter {
  const value = valueIn(env)
  return (CONVERSATION_STARTERS as readonly string[]).includes(value)
    ? (value as ConversationStarter)
    : DEFAULT_CONVERSATION_STARTER
}
