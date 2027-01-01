-- #1191: deleting a session or an invitation deletes the participant's survey
-- record and answers, instead of leaving them behind without a session.
ALTER TABLE "SurveyRun" DROP CONSTRAINT "SurveyRun_invitationId_fkey";
ALTER TABLE "SurveyRun" ADD CONSTRAINT "SurveyRun_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "Invitation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "SurveyRun" DROP CONSTRAINT "SurveyRun_sessionId_fkey";
ALTER TABLE "SurveyRun" ADD CONSTRAINT "SurveyRun_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;
