-- CreateEnum
CREATE TYPE "SurveyCopyScope" AS ENUM ('PROJECT', 'INVITATION');

-- CreateEnum
CREATE TYPE "SurveyRunStatus" AS ENUM ('IN_PROGRESS', 'IN_SESSION', 'FINISHED');

-- DropIndex
DROP INDEX "ProjectSurvey_projectId_key";

-- AlterTable
ALTER TABLE "Invitation" ADD COLUMN     "surveyId" TEXT;

-- AlterTable
ALTER TABLE "ProjectSurvey" ADD COLUMN     "scope" "SurveyCopyScope" NOT NULL DEFAULT 'PROJECT';

-- CreateTable
CREATE TABLE "SurveyRun" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "projectSurveyId" TEXT NOT NULL,
    "surveyVersion" INTEGER NOT NULL,
    "invitationId" TEXT,
    "sessionId" TEXT,
    "status" "SurveyRunStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "outcome" TEXT,
    "currentPageId" TEXT,
    "history" JSONB NOT NULL DEFAULT '[]',
    "answers" JSONB NOT NULL DEFAULT '{}',
    "shownOrders" JSONB NOT NULL DEFAULT '{}',
    "sessionEnding" TEXT,
    "deviceType" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "SurveyRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SurveyRun_token_key" ON "SurveyRun"("token");

-- CreateIndex
CREATE UNIQUE INDEX "SurveyRun_invitationId_key" ON "SurveyRun"("invitationId");

-- CreateIndex
CREATE INDEX "SurveyRun_projectId_idx" ON "SurveyRun"("projectId");

-- CreateIndex
CREATE INDEX "SurveyRun_sessionId_idx" ON "SurveyRun"("sessionId");

-- CreateIndex
CREATE INDEX "ProjectSurvey_projectId_scope_idx" ON "ProjectSurvey"("projectId", "scope");

-- AddForeignKey
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_surveyId_fkey" FOREIGN KEY ("surveyId") REFERENCES "ProjectSurvey"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SurveyRun" ADD CONSTRAINT "SurveyRun_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SurveyRun" ADD CONSTRAINT "SurveyRun_projectSurveyId_fkey" FOREIGN KEY ("projectSurveyId") REFERENCES "ProjectSurvey"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SurveyRun" ADD CONSTRAINT "SurveyRun_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "Invitation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SurveyRun" ADD CONSTRAINT "SurveyRun_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE SET NULL ON UPDATE CASCADE;

