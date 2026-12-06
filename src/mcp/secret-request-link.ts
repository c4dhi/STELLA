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
    // The same link, for a .env file on the user's own disk. Without a login,
    // so it is shown only as a command for the user to run themselves.
    uploadCommand:
      `curl --fail-with-body -H 'Content-Type: text/plain' --data-binary @.env ` +
      `'${urls.apiUrl(`secret-requests/upload/${issued.token}`)}'`,
    keys: issued.keys,
    expiresAt: issued.expiresAt,
    howTo:
      'Give the user the url. It opens a STELLA page, for them only, where they type the values or drop a ' +
      '.env file. Or the user runs uploadCommand next to a .env file' +
      (issued.kind === 'template'
        ? ' holding only the keys for this template: every key in the file is saved to it, and keys it did ' +
          'not ask for become custom variables that reach the agent'
        : issued.kind === 'connector'
          ? '. A file with several keys needs ?key=NAME added to the URL, with NAME the key that holds the token'
          : '; only the keys asked for are taken') +
      '. Either works once, within 10 minutes. Never ask for the values in the chat, and never read or print ' +
      'the .env file yourself. secret_requests_get shows when it has been filled.',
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
