import { BadRequestException } from '@nestjs/common';
import type { McpOAuthUrls } from '../mcp-oauth/mcp-oauth.urls.js';
import type { IssuedSecretRequest } from '../secret-requests/secret-requests.service.js';

/**
 * A secret request as a tool hands it to the assistant (#1078): the link the
 * user opens, never a value. The assistant passes `url` on to the user; the
 * user enters the secrets in STELLA, so they never pass through the chat.
 */
export function secretRequestLink(issued: IssuedSecretRequest, urls: McpOAuthUrls) {
  return {
    secretRequestId: issued.secretRequestId,
    url: urls.frontendUrl(`secrets/${issued.token}`),
    keys: issued.keys,
    expiresAt: issued.expiresAt,
    howTo:
      'Give the user this link. It opens a STELLA page, for them only, where they type the values or ' +
      'drop a .env file. It works once, within 10 minutes. Never ask the user for the values in the chat. ' +
      'secret_requests_get shows when it has been filled.',
  };
}

/** Plural-aware "KEY is" / "A, B are". */
function named(keys: string[]): string {
  return `${keys.join(', ')} ${keys.length === 1 ? 'is a secret' : 'are secrets'}`;
}

/**
 * The refusal for secrets sent in a tool call: nothing is saved. With a link,
 * the refusal carries it, so the assistant can carry on without a dead end.
 */
export function refuseSecrets(
  keys: string[],
  next: string,
  link?: ReturnType<typeof secretRequestLink>,
): never {
  throw new BadRequestException({
    message: `${named(keys)} and can't be sent in a tool call, so nothing was saved. ${next}`,
    ...(link ? { details: { secretRequest: link } } : {}),
  });
}
