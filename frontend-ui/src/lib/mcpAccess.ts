import type { AccessTokenAccess, AccessTokenScope } from './api-types'

/** The scopes each access level grants; the same mapping as the backend's scopesForAccess. */
const SCOPES: Record<AccessTokenAccess, AccessTokenScope[]> = {
  read: ['mcp:read'],
  read_write: ['mcp:read', 'mcp:write'],
  read_write_delete: ['mcp:read', 'mcp:write', 'mcp:delete'],
}

export const accessOptions: { value: AccessTokenAccess; label: string; description: string }[] = [
  {
    value: 'read_write',
    label: 'Read and write',
    description: 'Everything read only allows, and also create or change your personas, plans and agent configs, and start and end sessions, agents and invitation links. Cannot delete anything.',
  },
  {
    value: 'read_write_delete',
    label: 'Read, write and delete',
    description: 'Everything read and write allows, and also permanently delete what you may delete in STELLA: personas, plans, agent configs, env var templates, uploaded agents, connectors, sessions, projects, invitation links and messages.',
  },
  {
    value: 'read',
    label: 'Read only',
    description: 'Read your personas, plans and agent configs, and the sessions, transcripts and agent logs in your projects.',
  },
]

/** The access levels an app may be given: only those whose scopes it all asked for. */
export function accessOptionsFor(requestedScopes: string[]) {
  return accessOptions.filter(o => SCOPES[o.value].every(s => requestedScopes.includes(s)))
}

/** The badge for a token or a connected app, from the scopes it holds. */
export function accessLabel(scopes: string[]): string {
  if (scopes.includes('mcp:delete')) return 'Read, write and delete'
  if (scopes.includes('mcp:write')) return 'Read and write'
  return 'Read only'
}
