import { describe, expect, it } from 'vitest'
import { accessLabel, accessOptionsFor } from './mcpAccess'

describe('mcpAccess', () => {
  it('offers an app only the levels it asked for', () => {
    expect(accessOptionsFor(['mcp:read']).map(o => o.value)).toEqual(['read'])
    expect(accessOptionsFor(['mcp:read', 'mcp:write']).map(o => o.value)).toEqual(['read_write', 'read'])
    expect(accessOptionsFor(['mcp:read', 'mcp:write', 'mcp:delete']).map(o => o.value)).toEqual([
      'read_write',
      'read_write_delete',
      'read',
    ])
  })

  it('labels tokens from before mcp:delete as read and write', () => {
    expect(accessLabel(['mcp:read', 'mcp:write'])).toBe('Read and write')
    expect(accessLabel(['mcp:read', 'mcp:write', 'mcp:delete'])).toBe('Read, write and delete')
    expect(accessLabel(['mcp:read'])).toBe('Read only')
  })
})
