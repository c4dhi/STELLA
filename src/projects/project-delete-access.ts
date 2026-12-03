import { ForbiddenException, NotFoundException } from '@nestjs/common';

/** Who is deleting: the request's user, from JWT or MCP auth alike. */
export interface ProjectDeleter {
  isSystemAdmin?: boolean;
  // Absent on a participant token, which can never delete.
  projectIds?: string[];
  projectRoles?: Record<string, string>;
}

/**
 * Who may delete a whole project, with its sessions and transcripts (#267):
 * its owner, or a system admin (any project). A member who isn't the owner is
 * refused (403); someone outside the project gets 404, as for any project of
 * someone else. One rule for REST, the dashboard and MCP projects_delete.
 */
export function assertCanDeleteProject(
  user: ProjectDeleter | undefined,
  projectId: string,
): void {
  if (user?.isSystemAdmin === true) return;
  if (!user?.projectIds?.includes(projectId)) {
    throw new NotFoundException(`Project ${projectId} not found`);
  }
  if (user.projectRoles?.[projectId] !== 'OWNER') {
    throw new ForbiddenException('Only the project owner can delete a project');
  }
}

