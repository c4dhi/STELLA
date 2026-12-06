import * as express from 'express';
import type { RequestHandler } from 'express';
import { MAX_ENV_FILE_BYTES } from '../secret-requests/secret-request.util.js';

/**
 * How each route's request body is read (main.ts turns Nest's own parser
 * off). Kept here so a spec can mount exactly what production runs.
 *
 * - LiveKit webhooks: raw text, the signed JWT.
 * - A .env file uploaded to a secret request link (#1078): plain text
 *   whatever the content type, capped at 64 KiB. curl --data-binary sends a
 *   form content type by default, and the urlencoded parser would turn its
 *   "+" into spaces and decode "%2B".
 * - Everything else: JSON, then urlencoded forms.
 */
export function bodyParsers(): RequestHandler[] {
  const webhook = express.text({ type: '*/*' });
  const secretUpload = express.text({ type: () => true, limit: MAX_ENV_FILE_BYTES });
  const json = express.json();
  return [
    (req, res, next) => {
      if (req.path === '/webhooks/livekit') {
        webhook(req, res, next);
      } else if (req.method === 'POST' && req.path.startsWith('/secret-requests/upload/')) {
        secretUpload(req, res, (err?: any) => {
          if (!err) return next();
          const status = err.status === 413 ? 413 : 400;
          res.status(status).json({
            statusCode: status,
            message: status === 413 ? 'The file is larger than 64 KB' : 'Could not read the request body',
          });
        });
      } else {
        json(req, res, next);
      }
    },
    express.urlencoded({ extended: true }),
  ];
}
