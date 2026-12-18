import { Module } from '@nestjs/common';
import { PublicProjectsModule } from '../public-projects/public-projects.module.js';
import { SurveysModule } from './surveys.module.js';
import { SurveyRunsService } from './survey-runs.service.js';
import { SurveyRunsController } from './survey-runs.controller.js';

/**
 * The participant side of surveys (#1185). Separate from SurveysModule so
 * invitations can use survey copies without a module cycle through public
 * projects.
 */
@Module({
  imports: [SurveysModule, PublicProjectsModule],
  controllers: [SurveyRunsController],
  providers: [SurveyRunsService],
  exports: [SurveyRunsService],
})
export class SurveyRunsModule {}
