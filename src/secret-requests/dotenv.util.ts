/**
 * The one .env parser STELLA uses (#1078): for files uploaded to a secret
 * request link, from the browser (through the preview and fill endpoints) and
 * from curl alike, so both read a file the same way.
 *
 * Understands what .env files hold in practice:
 * - blank lines and `#` comments; `export KEY=value`;
 * - unquoted values, trimmed, with a ` #` starting a trailing comment;
 * - single-quoted values, taken literally;
 * - double-quoted values with `\n`, `\r`, `\t`, `\"` and `\\` escapes;
 * - quoted values spanning several lines (PEM keys).
 *
 * Problems name the line, never its value. A line that can't be read sets
 * nothing, rather than a value that may be cut short.
 */

import { ENV_KEY_RE } from './secret-request.util.js';

export interface ParsedDotenv {
  values: Record<string, string>;
  /** e.g. `line 4: no "=" after the key`. Never contains a value. */
  problems: string[];
}

export function parseDotenv(text: string): ParsedDotenv {
  const values: Record<string, string> = {};
  const problems: string[] = [];
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    let line = lines[i].trim();
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trimStart();

    const eq = line.indexOf('=');
    if (eq <= 0) {
      problems.push(`line ${lineNo}: no "=" after the key`);
      continue;
    }
    const key = line.slice(0, eq).trim();
    if (!ENV_KEY_RE.test(key)) {
      problems.push(`line ${lineNo}: "${key.slice(0, 64)}" is not a variable name`);
      continue;
    }
    let rest = line.slice(eq + 1).trimStart();

    const quote = rest[0];
    if (quote === '"' || quote === "'") {
      // Collect lines until the closing quote, which may be on a later line.
      const start = i;
      let body = rest.slice(1);
      let close = findClosingQuote(body, quote);
      while (close < 0 && i + 1 < lines.length) {
        i++;
        body += '\n' + lines[i];
        close = findClosingQuote(body, quote);
      }
      if (close < 0) {
        // Read on from the next line, so one stray quote costs only its key.
        problems.push(`line ${lineNo}: the value of ${key} has no closing quote`);
        i = start;
        continue;
      }
      // After the closing quote only a comment may follow: anything else
      // means the quote ended the value early (KEY='it's'), which would
      // otherwise save a cut-short secret.
      const after = body.slice(close + 1);
      if (after.trim() !== '' && !/^\s+#/.test(after) && !after.trimStart().startsWith('#')) {
        problems.push(`line ${lineNo}: the value of ${key} has text after its closing quote`);
        continue;
      }
      const raw = body.slice(0, close);
      values[key] = quote === '"' ? unescapeDouble(raw) : raw;
      continue;
    }

    const comment = rest.search(/\s#/);
    if (comment >= 0) rest = rest.slice(0, comment);
    values[key] = rest.trim();
  }

  return { values, problems };
}

function findClosingQuote(body: string, quote: string): number {
  for (let j = 0; j < body.length; j++) {
    if (quote === '"' && body[j] === '\\') {
      j++;
      continue;
    }
    if (body[j] === quote) return j;
  }
  return -1;
}

function unescapeDouble(raw: string): string {
  return raw.replace(/\\([nrt"\\])/g, (_m, c: string) =>
    c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : c,
  );
}
