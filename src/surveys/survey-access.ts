/**
 * Who may do what with a survey template (#1184). Pure, so each role is pinned
 * by a spec.
 *
 * - owner: everything, and the only one who shares, unshares or deletes
 * - edit:  change pages and components, duplicate, use in their own projects
 * - use:   read it, duplicate it, use it in their own projects
 * - none:  nothing; the template is reported as not found
 */
export type TemplateRole = 'owner' | 'edit' | 'use' | 'none';
export type TemplateAction = 'read' | 'use' | 'duplicate' | 'edit' | 'share' | 'delete';

export function templateRole(
  template: { ownerId: string; shares: { userId: string; role: 'EDIT' | 'USE' }[] },
  userId: string,
): TemplateRole {
  if (template.ownerId === userId) return 'owner';
  const share = template.shares.find((s) => s.userId === userId);
  if (!share) return 'none';
  return share.role === 'EDIT' ? 'edit' : 'use';
}

const ALLOWED: Record<TemplateRole, TemplateAction[]> = {
  owner: ['read', 'use', 'duplicate', 'edit', 'share', 'delete'],
  edit: ['read', 'use', 'duplicate', 'edit'],
  use: ['read', 'use', 'duplicate'],
  none: [],
};

export function canDo(role: TemplateRole, action: TemplateAction): boolean {
  return ALLOWED[role].includes(action);
}
