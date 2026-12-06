import { createHash, randomBytes } from 'crypto';
import type { SecretRequestKind } from '@prisma/client';

/**
 * Rules of a secret request link (#1078), as plain functions. The service only
 * fetches, calls and persists; what a link may fill, and for how long, is here.
 */

/** A link is good for 10 minutes, and for one fill. */
export const SECRET_REQUEST_TTL_MS = 10 * 60 * 1000;

/**
 * How long a filled deploy override waits for its deploy. After that it reads
 * as expired and its values are dropped, so secrets never sit unused for long.
 */
export const FILLED_OVERRIDE_TTL_MS = 60 * 60 * 1000;

/** The largest .env file a link takes, from the browser or curl. */
export const MAX_ENV_FILE_BYTES = 64 * 1024;

/** The key a connector's token goes under, in `keys` and `keysSet`. */
export const CONNECTOR_TOKEN_KEY = 'token';

/** An env var name a request may name. */
export const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;

/** A new link token: 256 random bits, URL-safe. Only its hash is stored. */
export function newSecretRequestToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: hashSecretRequestToken(token) };
}

export function hashSecretRequestToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export type SecretRequestState = 'pending' | 'filled' | 'used' | 'expired' | 'cancelled';

export function secretRequestState(
  row: {
    kind?: SecretRequestKind;
    expiresAt: Date;
    cancelledAt: Date | null;
    filledAt: Date | null;
    consumedAt: Date | null;
  },
  now = new Date(),
): SecretRequestState {
  if (row.consumedAt) return 'used';
  if (row.filledAt) {
    // A deploy override holds its values until a deploy takes them: only
    // for FILLED_OVERRIDE_TTL_MS after the fill.
    const stale =
      row.kind === 'DEPLOY_OVERRIDE' && row.filledAt.getTime() + FILLED_OVERRIDE_TTL_MS <= now.getTime();
    return stale ? 'expired' : 'filled';
  }
  if (row.cancelledAt) return 'cancelled';
  if (row.expiresAt <= now) return 'expired';
  return 'pending';
}

export interface FillPlan {
  /** What gets written, key to value. Never shown to anyone. */
  values: Record<string, string>;
  /** Keys in the file the link does not take. */
  ignored: string[];
  /**
   * Keys a template link saves that it did not ask for: they become custom
   * variables of the template and reach the agent's pod. Shown before saving.
   */
  extra: string[];
  /** Keys the link asked for that are still not set. */
  missing: string[];
  /** Why nothing can be written, if so. */
  problem?: string;
}

/**
 * Which of `given` a fill writes, for a link of `kind` asking for `keys`.
 * Empty values are left out: they would set nothing.
 *
 * - A template link takes every key: those it did not ask for become custom
 *   variables, as decided on #1078.
 * - A deploy override link takes only the keys it asked for.
 * - A connector link takes one value: under `token`, under `pick`, or the only
 *   key the file holds.
 */
export function planFill(
  kind: SecretRequestKind,
  keys: string[],
  given: Record<string, string>,
  pick?: string,
): FillPlan {
  const nonEmpty = Object.fromEntries(
    Object.entries(given).filter(([, v]) => v !== ''),
  );

  if (kind === 'CONNECTOR_TOKEN') {
    const names = Object.keys(nonEmpty);
    const chosen =
      pick ??
      (CONNECTOR_TOKEN_KEY in nonEmpty
        ? CONNECTOR_TOKEN_KEY
        : names.length === 1
          ? names[0]
          : undefined);
    if (!chosen) {
      return {
        values: {},
        ignored: names,
        extra: [],
        missing: [CONNECTOR_TOKEN_KEY],
        problem:
          names.length === 0
            ? 'No token was given'
            : `The file holds ${names.length} keys; name the one that is the token (key=NAME)`,
      };
    }
    if (!(chosen in nonEmpty)) {
      return {
        values: {},
        ignored: names,
        extra: [],
        missing: [CONNECTOR_TOKEN_KEY],
        problem: `The file has no value for ${chosen}`,
      };
    }
    return {
      values: { [CONNECTOR_TOKEN_KEY]: nonEmpty[chosen].trim() },
      ignored: names.filter((n) => n !== chosen),
      extra: [],
      missing: [],
    };
  }

  const takesAll = kind === 'TEMPLATE_KEYS';
  const values: Record<string, string> = {};
  const ignored: string[] = [];
  for (const [key, value] of Object.entries(nonEmpty)) {
    if (takesAll || keys.includes(key)) values[key] = value;
    else ignored.push(key);
  }
  const missing = keys.filter((k) => !(k in values));
  const extra = takesAll ? Object.keys(values).filter((k) => !keys.includes(k)) : [];
  const problem =
    Object.keys(values).length === 0
      ? ignored.length > 0
        ? `None of the keys given is one this link asks for (${keys.join(', ')})`
        : 'No values were given'
      : undefined;
  return { values, ignored, extra, missing, problem };
}
