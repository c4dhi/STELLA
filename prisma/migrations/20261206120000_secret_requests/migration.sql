-- CreateEnum
CREATE TYPE "SecretRequestKind" AS ENUM ('TEMPLATE_KEYS', 'CONNECTOR_TOKEN', 'DEPLOY_OVERRIDE');

-- AlterEnum
ALTER TYPE "UserMessageType" ADD VALUE 'SECRETS_SET';

-- CreateTable
CREATE TABLE "SecretRequest" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "kind" "SecretRequestKind" NOT NULL,
    "envVarTemplateId" TEXT,
    "connectorId" TEXT,
    "agentTypeId" TEXT,
    "keys" TEXT[],
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "cancelledAt" TIMESTAMP(3),
    "openedAt" TIMESTAMP(3),
    "filledAt" TIMESTAMP(3),
    "filledVia" TEXT,
    "filledIp" TEXT,
    "filledUserAgent" TEXT,
    "keysSet" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "valuesEncrypted" TEXT,
    "consumedAt" TIMESTAMP(3),
    "consumedByAgentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SecretRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SecretRequest_tokenHash_key" ON "SecretRequest"("tokenHash");

-- CreateIndex
CREATE INDEX "SecretRequest_userId_createdAt_idx" ON "SecretRequest"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "SecretRequest_envVarTemplateId_idx" ON "SecretRequest"("envVarTemplateId");

-- CreateIndex
CREATE INDEX "SecretRequest_connectorId_idx" ON "SecretRequest"("connectorId");

-- CreateIndex
CREATE INDEX "SecretRequest_agentTypeId_idx" ON "SecretRequest"("agentTypeId");

-- AddForeignKey
ALTER TABLE "SecretRequest" ADD CONSTRAINT "SecretRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecretRequest" ADD CONSTRAINT "SecretRequest_envVarTemplateId_fkey" FOREIGN KEY ("envVarTemplateId") REFERENCES "EnvVarTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecretRequest" ADD CONSTRAINT "SecretRequest_connectorId_fkey" FOREIGN KEY ("connectorId") REFERENCES "Connector"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecretRequest" ADD CONSTRAINT "SecretRequest_agentTypeId_fkey" FOREIGN KEY ("agentTypeId") REFERENCES "AgentType"("id") ON DELETE CASCADE ON UPDATE CASCADE;

