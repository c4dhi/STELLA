import {
  hashSecretRequestToken,
  newSecretRequestToken,
  planFill,
  secretRequestState,
} from './secret-request.util.js';
import { secretKeys } from '../agent-package/env-var-settings.js';

describe('secret request rules (#1078)', () => {
  it('stores only the hash of a long random token', () => {
    const a = newSecretRequestToken();
    const b = newSecretRequestToken();
    expect(a.token).not.toBe(b.token);
    expect(a.token.length).toBeGreaterThanOrEqual(43);
    expect(a.tokenHash).toBe(hashSecretRequestToken(a.token));
    expect(a.tokenHash).not.toContain(a.token);
  });

  it('reads the state of a link', () => {
    const base = {
      expiresAt: new Date('2026-12-06T12:10:00Z'),
      cancelledAt: null,
      filledAt: null,
      consumedAt: null,
    };
    const at = new Date('2026-12-06T12:05:00Z');
    expect(secretRequestState(base, at)).toBe('pending');
    expect(secretRequestState(base, new Date('2026-12-06T12:10:00Z'))).toBe('expired');
    expect(secretRequestState({ ...base, cancelledAt: at }, at)).toBe('cancelled');
    expect(secretRequestState({ ...base, filledAt: at }, at)).toBe('filled');
    expect(secretRequestState({ ...base, filledAt: at, consumedAt: at }, at)).toBe('used');
  });

  it('expires a filled deploy override an hour after its fill, if no deploy took it', () => {
    const filledAt = new Date('2026-12-06T12:05:00Z');
    const row = {
      kind: 'DEPLOY_OVERRIDE' as const,
      expiresAt: new Date('2026-12-06T12:10:00Z'),
      cancelledAt: null,
      filledAt,
      consumedAt: null,
    };
    expect(secretRequestState(row, new Date('2026-12-06T13:04:59Z'))).toBe('filled');
    expect(secretRequestState(row, new Date('2026-12-06T13:05:00Z'))).toBe('expired');
    expect(secretRequestState({ ...row, consumedAt: filledAt }, new Date('2026-12-07T00:00:00Z'))).toBe('used');
    // A template's fill is written at once and stays filled.
    expect(secretRequestState({ ...row, kind: 'TEMPLATE_KEYS' }, new Date('2026-12-07T00:00:00Z'))).toBe('filled');
  });

  it('lets a template link take every key in a file, leaving empty values out', () => {
    const plan = planFill('TEMPLATE_KEYS', ['OPENAI_API_KEY'], {
      OPENAI_API_KEY: 'sk-1',
      EXTRA: 'x',
      BLANK: '',
    });
    expect(plan.values).toEqual({ OPENAI_API_KEY: 'sk-1', EXTRA: 'x' });
    // Named, so the page can show them before anything is saved.
    expect(plan.extra).toEqual(['EXTRA']);
    expect(plan.missing).toEqual([]);
    expect(plan.problem).toBeUndefined();
  });

  it('lets a deploy override link take only the keys it asked for', () => {
    const plan = planFill('DEPLOY_OVERRIDE', ['A', 'B'], { A: '1', C: '3' });
    expect(plan.values).toEqual({ A: '1' });
    expect(plan.ignored).toEqual(['C']);
    expect(plan.missing).toEqual(['B']);
    expect(planFill('DEPLOY_OVERRIDE', ['A'], { C: '3' }).problem).toContain('None of the keys');
  });

  it('takes a connector token from token, a named key, or a one-key file', () => {
    expect(planFill('CONNECTOR_TOKEN', ['token'], { token: ' t1 ' }).values).toEqual({ token: 't1' });
    expect(planFill('CONNECTOR_TOKEN', ['token'], { ELIAS_TOKEN: 't2' }).values).toEqual({ token: 't2' });
    const two = { A: 'a', B: 'b' };
    expect(planFill('CONNECTOR_TOKEN', ['token'], two).problem).toContain('name the one that is the token');
    expect(planFill('CONNECTOR_TOKEN', ['token'], two, 'B')).toMatchObject({
      values: { token: 'b' },
      ignored: ['A'],
    });
    expect(planFill('CONNECTOR_TOKEN', ['token'], two, 'C').problem).toContain('no value for C');
  });
});

describe('secretKeys (#1078)', () => {
  const env = {
    required: ['OPENAI_API_KEY'],
    optional: [
      { name: 'TTS_SPEED', type: 'number' as const },
      { name: 'LANGUAGE', type: 'string' as const },
      { name: 'DEEPGRAM_API_KEY', type: 'secret' as const },
      { name: 'OLD_UNTYPED' },
    ],
  };

  it('lets only explicitly non-secret settings travel inline', () => {
    expect(
      secretKeys(env, ['OPENAI_API_KEY', 'TTS_SPEED', 'LANGUAGE', 'DEEPGRAM_API_KEY', 'OLD_UNTYPED', 'CUSTOM']),
    ).toEqual(['OPENAI_API_KEY', 'DEEPGRAM_API_KEY', 'OLD_UNTYPED', 'CUSTOM']);
    expect(secretKeys(null, ['ANYTHING'])).toEqual(['ANYTHING']);
  });
});
