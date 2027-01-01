import { Module } from '@nestjs/common';
import { PublicProjectsModule } from '../public-projects/public-projects.module.js';
import { SessionsModule } from '../sessions/sessions.module.js';
import { SurveysModule } from './surveys.module.js';
import { SurveyRunsService } from './survey-runs.service.js';
import { SurveyParticipantsController, SurveyRunsController } from './survey-runs.controller.js';
import { SurveyDataService } from './survey-data.service.js';

/**
 * The participant side of surveys (#1185). Separate from SurveysModule so
 * invitations can use survey copies without a module cycle through public
 * projects.
 */
@Module({
  imports: [SurveysModule, PublicProjectsModule, SessionsModule],
  controllers: [SurveyRunsController, SurveyParticipantsController],
  providers: [SurveyRunsService, SurveyDataService],
  exports: [SurveyRunsService, SurveyDataService],
})
export class SurveyRunsModule {}
