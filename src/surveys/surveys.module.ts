import { Module } from '@nestjs/common';
import { SurveyTemplatesService } from './survey-templates.service.js';
import { ProjectSurveysService } from './project-surveys.service.js';
import { SurveyImagesService } from './survey-images.service.js';
import { SurveyResultsService } from './survey-results.service.js';
import {
  ProjectSurveyController,
  SurveyImagesController,
  SurveyResultsController,
  SurveyTemplatesController,
} from './surveys.controller.js';

@Module({
  controllers: [SurveyTemplatesController, ProjectSurveyController, SurveyImagesController, SurveyResultsController],
  providers: [SurveyTemplatesService, ProjectSurveysService, SurveyImagesService, SurveyResultsService],
  exports: [SurveyTemplatesService, ProjectSurveysService, SurveyImagesService, SurveyResultsService],
})
export class SurveysModule {}
