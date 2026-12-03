import { describeOpenAIKey } from './openai-key-check.util.js';

// The boot log must never carry any character of the key, only its length (#243).
function allText(result: ReturnType<typeof describeOpenAIKey>): string {
  return result.lines.join('\n');
}

describe('describeOpenAIKey', () => {
  const openAiKey = 'sk-proj-' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0WXYZ';
  const azureKey = '0123456789abcdef0123456789abcdef';

  it('reports a missing key as an error', () => {
    const result = describeOpenAIKey(undefined);
    expect(result.level).toBe('error');
    expect(allText(result)).toContain('not set');
  });

  it('logs only the length of a valid sk- key', () => {
    const result = describeOpenAIKey(openAiKey);
    expect(result.level).toBe('log');
    expect(allText(result)).toContain(`${openAiKey.length} characters`);
    expect(allText(result)).not.toContain(openAiKey.slice(0, 7));
    expect(allText(result)).not.toContain(openAiKey.slice(-4));
  });

  it('logs only the length of a key without the sk- prefix, and mentions Azure', () => {
    const result = describeOpenAIKey(azureKey);
    expect(result.level).toBe('warn');
    expect(allText(result)).toContain(`${azureKey.length} characters`);
    expect(allText(result)).toContain('Azure');
    expect(allText(result)).not.toContain(azureKey.slice(0, 7));
    expect(allText(result)).not.toContain(azureKey.slice(-4));
  });

  it('reports a short sk- key as truncated, with its length only', () => {
    const shortKey = 'sk-abcdefghij';
    const result = describeOpenAIKey(shortKey);
    expect(result.level).toBe('error');
    expect(allText(result)).toContain(`${shortKey.length} chars`);
    expect(allText(result)).not.toContain('abcdefg');
  });

  it('never prints any 4-character run of the key', () => {
    for (const key of [openAiKey, azureKey, 'sk-abcdefghij']) {
      const text = allText(describeOpenAIKey(key));
      for (let i = 0; i + 4 <= key.length; i++) {
        expect(text).not.toContain(key.slice(i, i + 4));
      }
    }
  });
});
