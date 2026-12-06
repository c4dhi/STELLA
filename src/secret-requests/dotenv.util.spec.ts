import { parseDotenv } from './dotenv.util.js';

describe('parseDotenv (#1078)', () => {
  it('reads plain, exported, quoted and commented lines', () => {
    const { values, problems } = parseDotenv(
      [
        '# keys for the agent',
        '',
        'OPENAI_API_KEY=sk-abc+def/ghi==',
        'export DEEPGRAM_API_KEY = dg_123',
        "SINGLE='literal \\n stays'",
        'DOUBLE="tab\\there \\"quoted\\""',
        'WITH_COMMENT=value # trailing comment',
        'HASH_IN_VALUE=abc#def',
        'EMPTY=',
        'AMP=a&b=c%2B',
      ].join('\n'),
    );
    expect(problems).toEqual([]);
    expect(values).toEqual({
      OPENAI_API_KEY: 'sk-abc+def/ghi==',
      DEEPGRAM_API_KEY: 'dg_123',
      SINGLE: 'literal \\n stays',
      DOUBLE: 'tab\there "quoted"',
      WITH_COMMENT: 'value',
      HASH_IN_VALUE: 'abc#def',
      EMPTY: '',
      AMP: 'a&b=c%2B',
    });
  });

  it('reads a quoted value spanning several lines, like a PEM key', () => {
    const pem = '-----BEGIN PRIVATE KEY-----\nMIIEv+QIBADANBg==\n-----END PRIVATE KEY-----';
    const { values, problems } = parseDotenv(`A=1\r\nKEY="${pem}"\r\nB=2\n`);
    expect(problems).toEqual([]);
    expect(values.KEY).toBe(pem);
    expect(values.B).toBe('2');
  });

  it('names the line of a problem, never its value', () => {
    const { values, problems } = parseDotenv('GOOD=1\nnot a pair sk-leak\n9BAD=x\nOPEN="sk-unclosed\n');
    expect(values).toEqual({ GOOD: '1' });
    expect(problems).toEqual([
      'line 2: no "=" after the key',
      'line 3: "9BAD" is not a variable name',
      'line 4: the value of OPEN has no closing quote',
    ]);
    expect(problems.join(' ')).not.toContain('sk-');
  });

  it('ignores a byte order mark', () => {
    expect(parseDotenv('﻿A=1').values).toEqual({ A: '1' });
  });
});
