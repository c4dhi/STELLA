-- Panels such as Prolific (#1187): URL parameters kept from the survey link,
-- and a short participant code per run.
ALTER TABLE "SurveyRun" ADD COLUMN "urlParams" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "SurveyRun" ADD COLUMN "participantCode" TEXT;
CREATE UNIQUE INDEX "SurveyRun_participantCode_key" ON "SurveyRun"("participantCode");
