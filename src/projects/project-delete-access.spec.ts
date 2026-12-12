import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { assertCanDeleteProject } from './project-delete-access.js';

describe('assertCanDeleteProject (#267)', () => {
  const owner = { projectIds: ['p1'], projectRoles: { p1: 'OWNER' } };
  const member = { projectIds: ['p1'], projectRoles: { p1: 'MEMBER' } };
  const projectAdmin = { projectIds: ['p1'], projectRoles: { p1: 'ADMIN' } };
  const stranger = { projectIds: ['p9'], projectRoles: { p9: 'OWNER' } };
  const systemAdmin = { isSystemAdmin: true, projectIds: [], projectRoles: {} };

  it('lets the owner delete', () => {
    expect(() => assertCanDeleteProject(owner, 'p1')).not.toThrow();
  });

  it('lets a system admin delete any project, member or not', () => {
    expect(() => assertCanDeleteProject(systemAdmin, 'p1')).not.toThrow();
  });

  it('refuses a member who is not the owner, a project admin role included', () => {
    expect(() => assertCanDeleteProject(member, 'p1')).toThrow(ForbiddenException);
    expect(() => assertCanDeleteProject(projectAdmin, 'p1')).toThrow(ForbiddenException);
  });

  it('answers 404 to someone outside the project', () => {
    expect(() => assertCanDeleteProject(stranger, 'p1')).toThrow(NotFoundException);
  });

  it('answers 404 to a participant token or no user', () => {
    expect(() =>
      assertCanDeleteProject({ type: 'participant' } as any, 'p1'),
    ).toThrow(NotFoundException);
    expect(() => assertCanDeleteProject(undefined, 'p1')).toThrow(NotFoundException);
  });

  it('refuses a member whose roles are missing', () => {
    expect(() => assertCanDeleteProject({ projectIds: ['p1'] }, 'p1')).toThrow(
      ForbiddenException,
    );
  });
});
