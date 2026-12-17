-- CreateEnum
CREATE TYPE "SurveyShareRole" AS ENUM ('EDIT', 'USE');

-- CreateTable
CREATE TABLE "SurveyTemplate" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "content" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SurveyTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurveyTemplateShare" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "SurveyShareRole" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SurveyTemplateShare_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectSurvey" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "templateId" TEXT,
    "templateVersion" INTEGER,
    "baseContent" JSONB,
    "content" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectSurvey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectSurveyVersion" (
    "id" TEXT NOT NULL,
    "projectSurveyId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "content" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectSurveyVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurveyImage" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SurveyImage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SurveyTemplate_ownerId_idx" ON "SurveyTemplate"("ownerId");

-- CreateIndex
CREATE INDEX "SurveyTemplateShare_userId_idx" ON "SurveyTemplateShare"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "SurveyTemplateShare_templateId_userId_key" ON "SurveyTemplateShare"("templateId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectSurvey_projectId_key" ON "ProjectSurvey"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectSurveyVersion_projectSurveyId_version_key" ON "ProjectSurveyVersion"("projectSurveyId", "version");

-- CreateIndex
CREATE INDEX "SurveyImage_ownerId_idx" ON "SurveyImage"("ownerId");

-- AddForeignKey
ALTER TABLE "SurveyTemplate" ADD CONSTRAINT "SurveyTemplate_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SurveyTemplateShare" ADD CONSTRAINT "SurveyTemplateShare_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "SurveyTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SurveyTemplateShare" ADD CONSTRAINT "SurveyTemplateShare_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectSurvey" ADD CONSTRAINT "ProjectSurvey_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectSurvey" ADD CONSTRAINT "ProjectSurvey_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "SurveyTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectSurveyVersion" ADD CONSTRAINT "ProjectSurveyVersion_projectSurveyId_fkey" FOREIGN KEY ("projectSurveyId") REFERENCES "ProjectSurvey"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SurveyImage" ADD CONSTRAINT "SurveyImage_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

