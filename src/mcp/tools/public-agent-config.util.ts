/**
 * How projects_public_update merges an MCP client's changes onto the stored
 * public agent config (#229).
 *
 * The REST route replaces the stored config whole, because the web UI always
 * sends all of it. An MCP client sends only what it changes, and never gets
 * stored values back (raw plan, pipeline config and env var values stay on the
 * server), so its update is merged here instead:
 * - `fields` (name, icon, ids, mode, …) overwrite by key;
 * - `plan` is the chosen plan template's content, or null to remove it;
 * - `pipelineConfig` is the chosen configuration's snapshot, stored next to
 *   its id as the web UI does;
 * - `envVars` add or overwrite by name and `removeEnvVarKeys` delete by name,
 *   as env_var_templates_update does, so untouched values are kept.
 */
export interface PublicAgentConfigChange {
  fields?: Record<string, unknown>;
  plan?: Record<string, unknown> | null;
  pipelineConfig?: Record<string, unknown>;
  envVars?: Record<string, string>;
  removeEnvVarKeys?: string[];
}

export function mergePublicAgentConfig(
  stored: Record<string, unknown> | null | undefined,
  change: PublicAgentConfigChange,
): Record<string, unknown> {
  const fields = change.fields ?? {};
  const merged: Record<string, unknown> = { ...(stored ?? {}), ...fields };

  // Switching away from companion mode without resending the plan list would
  // otherwise keep the old availablePlanIds and trip the "needs companion
  // mode" refusal on an update that never meant to touch them.
  if (fields.mode !== undefined && fields.mode !== 'companion' && fields.availablePlanIds === undefined) {
    delete merged.availablePlanIds;
  }
  // A companion offers plans as activities and follows no single plan, the
  // same as the web UI, which never stores both.
  if (fields.mode === 'companion') {
    delete merged.plan;
  }

  if (change.plan === null) {
    delete merged.plan;
  } else if (change.plan !== undefined) {
    merged.plan = change.plan;
  }

  if (change.pipelineConfig !== undefined) {
    merged.pipelineConfig = change.pipelineConfig;
  }

  if (change.envVars !== undefined || change.removeEnvVarKeys !== undefined) {
    const storedEnv =
      merged.envVars && typeof merged.envVars === 'object'
        ? (merged.envVars as Record<string, string>)
        : {};
    const envVars: Record<string, string> = { ...storedEnv, ...(change.envVars ?? {}) };
    for (const key of change.removeEnvVarKeys ?? []) {
      delete envVars[key];
    }
    if (Object.keys(envVars).length > 0) {
      merged.envVars = envVars;
    } else {
      delete merged.envVars;
    }
  }

  return merged;
}
