/**
 * What the backend logs about OPENAI_API_KEY at boot (#243).
 *
 * Only the key's length is ever logged, never any of its characters: a prefix
 * or suffix of a credential in a boot log ends up wherever logs are collected.
 */
export interface OpenAIKeyReport {
  level: 'log' | 'warn' | 'error';
  lines: string[];
}

/** OpenAI keys are typically 48-51 characters; anything shorter looks truncated. */
const MIN_PLAUSIBLE_LENGTH = 40;

export function describeOpenAIKey(apiKey: string | undefined): OpenAIKeyReport {
  if (!apiKey) {
    return {
      level: 'error',
      lines: [
        '❌ OPENAI_API_KEY is not set in environment variables',
        '   Agents will fail to start. Please set OPENAI_API_KEY in .env file',
      ],
    };
  }

  if (!apiKey.startsWith('sk-')) {
    return {
      level: 'warn',
      lines: [
        `⚠️ OPENAI_API_KEY does not start with "sk-" (${apiKey.length} characters)`,
        '   OpenAI keys start with "sk-". Azure OpenAI keys do not, so this is expected when you use Azure',
      ],
    };
  }

  if (apiKey.length < MIN_PLAUSIBLE_LENGTH) {
    return {
      level: 'error',
      lines: [
        `❌ OPENAI_API_KEY appears truncated (${apiKey.length} chars)`,
        '   Expected length: 48-51 characters',
      ],
    };
  }

  return {
    level: 'log',
    lines: [`✅ OPENAI_API_KEY is set (${apiKey.length} characters)`],
  };
}
