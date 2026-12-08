import { createHash, randomInt } from 'crypto';

/** Every secret starts with this, so secret scanners and the guard can spot one. */
export const PAT_PREFIX = 'stella_pat_';

const ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
// 43 base62 characters carry just over 256 bits.
const SECRET_LENGTH = 43;
// Characters of the secret kept in clear (after the prefix) to tell tokens apart.
const DISPLAY_CHARS = 6;

// mcp:delete is for the *_delete tools only (#1048), so a token that can
// write can't also delete unless its owner chose that.
export const PAT_SCOPES = ['mcp:read', 'mcp:write', 'mcp:delete'] as const;
export type PatScope = (typeof PAT_SCOPES)[number];

export function isPatScope(scope: string): scope is PatScope {
  return (PAT_SCOPES as readonly string[]).includes(scope);
}

/**
 * The access levels a user picks for a token or a connected app. Each includes
 * the one before it; deleting is never part of the default.
 */
export const ACCESS_LEVELS = ['read', 'read_write', 'read_write_delete'] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

const SCOPES_FOR: Record<AccessLevel, PatScope[]> = {
  read: ['mcp:read'],
  read_write: ['mcp:read', 'mcp:write'],
  read_write_delete: ['mcp:read', 'mcp:write', 'mcp:delete'],
};

export function scopesForAccess(level: AccessLevel): PatScope[] {
  return [...SCOPES_FOR[level]];
}

/** A prefixed random secret; also used for the OAuth tokens and codes behind MCP sign-in. */
export function generateSecret(prefix: string): string {
  let body = '';
  for (let i = 0; i < SECRET_LENGTH; i++)
    body += ALPHABET[randomInt(ALPHABET.length)];
  return prefix + body;
}

export function generatePatSecret(): string {
  return generateSecret(PAT_PREFIX);
}

/** sha256 is enough here: the secret is random and long, so it needs no salt or slow hash. */
export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

export const hashPatSecret = hashSecret;

export function displayPrefixOf(secret: string): string {
  return secret.slice(0, PAT_PREFIX.length + DISPLAY_CHARS);
}

export function looksLikePat(secret: string): boolean {
  return (
    secret.startsWith(PAT_PREFIX) &&
    secret.length === PAT_PREFIX.length + SECRET_LENGTH
  );
}
