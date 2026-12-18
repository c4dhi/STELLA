-- A project has at most one survey copy of its own (scope PROJECT); copies
-- for single invitations (scope INVITATION) are not limited (#1185).
-- Prisma can't express a partial unique index, so it lives here only.
CREATE UNIQUE INDEX "ProjectSurvey_projectId_project_scope_key" ON "ProjectSurvey"("projectId") WHERE "scope" = 'PROJECT';
