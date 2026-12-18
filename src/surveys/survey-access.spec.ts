import { canDo, templateRole } from './survey-access.js';

const t = { ownerId: 'owner', shares: [{ userId: 'ed', role: 'EDIT' as const }, { userId: 'us', role: 'USE' as const }] };

describe('survey template roles', () => {
  it('finds each role', () => {
    expect(templateRole(t, 'owner')).toBe('owner');
    expect(templateRole(t, 'ed')).toBe('edit');
    expect(templateRole(t, 'us')).toBe('use');
    expect(templateRole(t, 'stranger')).toBe('none');
  });

  it.each([
    ['owner', ['read', 'use', 'duplicate', 'edit', 'share', 'delete'], []],
    ['edit', ['read', 'use', 'duplicate', 'edit'], ['share', 'delete']],
    ['use', ['read', 'use', 'duplicate'], ['edit', 'share', 'delete']],
    ['none', [], ['read', 'use', 'duplicate', 'edit', 'share', 'delete']],
  ] as const)('%s may do exactly what it should', (role, yes, no) => {
    for (const a of yes) expect(canDo(role, a)).toBe(true);
    for (const a of no) expect(canDo(role, a)).toBe(false);
  });
});
