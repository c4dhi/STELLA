import type { AgentRequirements } from '../../agents/agent-requirements.js';
import { CONVERSATION_STARTS_ENV } from '../../agents/conversation-starts.js';

/**
 * Which env vars agents_deploy may set directly (#231): the everyday settings
 * an agent type declares under `env.optional`, such as a TTS voice or a
 * language. Secrets never come in as tool input, because they would pass
 * through the chat (#230); they reach a deploy through an env var template.
 *
 * Refused, with why:
 * - a `required` variable: an agent type requires credentials there, such as
 *   an API key, and its manifest doesn't say which are secret;
 * - an optional variable of type `secret`;
 * - an optional address (`format: url`): the agent sends a stored key there;
 * - a name the agent type doesn't declare, except the platform's own
 *   STELLA_CONVERSATION_STARTS (#277), which every agent takes.
 *
 * Whether a value fits its type is checked later, by the deploy itself
 * (assertDeployRequest), the same as for the web deploy dialog.
 */
export function deployEnvVarProblems(
  env: AgentRequirements['env'],
  envVars: Record<string, string>,
): string[] {
  const required = new Set(env.required);
  const optional = new Map(env.optional.map((v) => [v.name, v]));
  const problems: string[] = [];
  for (const name of Object.keys(envVars)) {
    if (name === CONVERSATION_STARTS_ENV && !required.has(name)) continue;
    if (required.has(name)) {
      problems.push(
        `${name} is a required variable of this agent type, which can hold a secret: set it in an env var template and pass envVarTemplateId`,
      );
    } else if (optional.get(name)?.type === 'secret') {
      problems.push(`${name} is a secret: set it in an env var template and pass envVarTemplateId`);
    } else if (optional.get(name)?.format === 'url') {
      problems.push(`${name} is an address a stored key is sent to: set it in an env var template and pass envVarTemplateId`);
    } else if (!optional.has(name)) {
      problems.push(`${name} is not an env var this agent type declares (see agent_types_get: requirements.env)`);
    }
  }
  return problems;
}
