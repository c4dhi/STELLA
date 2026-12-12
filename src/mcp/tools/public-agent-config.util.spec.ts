import { mergePublicAgentConfig } from './public-agent-config.util.js';

// projects_public_update merges what an MCP client sends onto the stored public
// agent config (#229). The web UI writes the same shape: plan as the template's
// content, pipelineConfig as the configuration's snapshot, envVars by name.
describe('mergePublicAgentConfig', () => {
  const stored = {
    name: 'Grace',
    plan: { states: ['old'] },
    agentConfigurationId: 'cfg-old',
    pipelineConfig: { old: true },
    envVars: { TTS_VOICE: 'alba', API_TOKEN: 'secret-1' },
  };

  it('keeps everything stored when only the name changes', () => {
    const merged = mergePublicAgentConfig(stored, { fields: { name: 'Gracie' } });
    expect(merged).toEqual({ ...stored, name: 'Gracie' });
  });

  it('sets the plan from a plan template and removes it with null', () => {
    const withPlan = mergePublicAgentConfig(stored, { plan: { states: ['new'] } });
    expect(withPlan.plan).toEqual({ states: ['new'] });
    const withoutPlan = mergePublicAgentConfig(stored, { plan: null });
    expect(withoutPlan).not.toHaveProperty('plan');
  });

  it('stores the configuration id together with its pipeline snapshot', () => {
    const merged = mergePublicAgentConfig(stored, {
      fields: { agentConfigurationId: 'cfg-new' },
      pipelineConfig: { fresh: 1 },
    });
    expect(merged.agentConfigurationId).toBe('cfg-new');
    expect(merged.pipelineConfig).toEqual({ fresh: 1 });
  });

  it('adds and overwrites env vars by name, removes by name, and keeps the rest', () => {
    const merged = mergePublicAgentConfig(stored, {
      envVars: { TTS_VOICE: 'kokoro', STELLA_LANGUAGE: 'de' },
      removeEnvVarKeys: ['API_TOKEN'],
    });
    expect(merged.envVars).toEqual({ TTS_VOICE: 'kokoro', STELLA_LANGUAGE: 'de' });
  });

  it('keeps a stored secret it was not told about', () => {
    const merged = mergePublicAgentConfig(stored, { envVars: { STELLA_LANGUAGE: 'en' } });
    expect(merged.envVars).toEqual({
      TTS_VOICE: 'alba',
      API_TOKEN: 'secret-1',
      STELLA_LANGUAGE: 'en',
    });
  });

  it('drops envVars entirely once the last key is removed', () => {
    const merged = mergePublicAgentConfig(
      { name: 'Grace', envVars: { ONLY: 'x' } },
      { removeEnvVarKeys: ['ONLY'] },
    );
    expect(merged).not.toHaveProperty('envVars');
  });

  it('drops the stored plan list when switching away from companion mode', () => {
    const merged = mergePublicAgentConfig(
      { name: 'Grace', mode: 'companion', availablePlanIds: ['p1'] },
      { fields: { mode: 'plan' } },
    );
    expect(merged).not.toHaveProperty('availablePlanIds');
  });

  it('drops the single plan when switching to companion mode', () => {
    const merged = mergePublicAgentConfig(stored, {
      fields: { mode: 'companion', availablePlanIds: ['p1'] },
    });
    expect(merged).not.toHaveProperty('plan');
    expect(merged.availablePlanIds).toEqual(['p1']);
  });

  it('starts from nothing when no config is stored', () => {
    expect(mergePublicAgentConfig(null, { fields: { name: 'New' } })).toEqual({ name: 'New' });
  });
});
