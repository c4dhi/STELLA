-- #1186: each survey participant's journey, outcome and reason.

ALTER TABLE "Session" ADD COLUMN "endReason" TEXT;

ALTER TABLE "SurveyRun" ADD COLUMN "reportedEnding" TEXT,
ADD COLUMN "serverEnding" TEXT,
ADD COLUMN "stopReason" TEXT;

CREATE TABLE "SurveyRunEvent" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "pageId" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "data" JSONB,

    CONSTRAINT "SurveyRunEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SurveyRunEvent_runId_at_idx" ON "SurveyRunEvent"("runId", "at");

ALTER TABLE "SurveyRunEvent" ADD CONSTRAINT "SurveyRunEvent_runId_fkey" FOREIGN KEY ("runId") REFERENCES "SurveyRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Runs from #1185 reported their ending from the browser only.
UPDATE "SurveyRun" SET "reportedEnding" = "sessionEnding" WHERE "sessionEnding" IS NOT NULL;
