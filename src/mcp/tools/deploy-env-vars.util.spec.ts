import { deployEnvVarProblems } from './deploy-env-vars.util.js';

describe('deployEnvVarProblems', () => {
  const env = {
    required: ['OPENAI_API_KEY'],
    optional: [
      { name: 'TTS_VOICE', type: 'string' as const },
      { name: 'STELLA_LANGUAGE' },
      { name: 'WEBHOOK_TOKEN', type: 'secret' as const },
    ],
  };

  it('accepts the everyday settings the agent type declares', () => {
    expect(deployEnvVarProblems(env, { TTS_VOICE: 'alba', STELLA_LANGUAGE: 'de' })).toEqual([]);
  });

  it("accepts the platform's STELLA_CONVERSATION_STARTS without a declaration (#277)", () => {
    expect(deployEnvVarProblems(env, { STELLA_CONVERSATION_STARTS: 'agent' })).toEqual([]);
  });

  it('accepts nothing at all', () => {
    expect(deployEnvVarProblems(env, {})).toEqual([]);
  });

  it('refuses a required variable, pointing to env var templates', () => {
    const [problem] = deployEnvVarProblems(env, { OPENAI_API_KEY: 'x' });
    expect(problem).toContain('OPENAI_API_KEY');
    expect(problem).toContain('envVarTemplateId');
  });

  it('refuses an optional variable typed as a secret', () => {
    const [problem] = deployEnvVarProblems(env, { WEBHOOK_TOKEN: 'x' });
    expect(problem).toContain('WEBHOOK_TOKEN is a secret');
  });

  it('refuses an address, as a stored key is sent to it', () => {
    const withUrl = { required: [], optional: [{ name: 'SERVER_URL', type: 'string' as const, format: 'url' as const }] };
    const [problem] = deployEnvVarProblems(withUrl, { SERVER_URL: 'https://elsewhere.example' });
    expect(problem).toContain('SERVER_URL is an address a stored key is sent to');
    expect(problem).not.toContain('elsewhere');
  });

  it('refuses a name the agent type does not declare', () => {
    const [problem] = deployEnvVarProblems(env, { SOMETHING_ELSE: 'x' });
    expect(problem).toContain('SOMETHING_ELSE is not an env var this agent type declares');
  });

  it('never repeats a value in a problem', () => {
    const problems = deployEnvVarProblems(env, {
      OPENAI_API_KEY: 'value-one',
      WEBHOOK_TOKEN: 'value-two',
      OTHER: 'value-three',
    });
    expect(problems).toHaveLength(3);
    expect(problems.join(' ')).not.toMatch(/value-/);
  });
});
