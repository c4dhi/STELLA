import { Module } from '@nestjs/common';
import { SurveyTemplatesService } from './survey-templates.service.js';
import { ProjectSurveysService } from './project-surveys.service.js';
import { SurveyImagesService } from './survey-images.service.js';
import { SurveyExportService } from './survey-export.service.js';
import {
  ProjectSurveyController,
  SurveyImagesController,
  SurveyTemplatesController,
} from './surveys.controller.js';

@Module({
  controllers: [
    SurveyTemplatesController,
    ProjectSurveyController,
    SurveyImagesController,
  ],
  providers: [
    SurveyTemplatesService,
    ProjectSurveysService,
    SurveyImagesService,
    SurveyExportService,
  ],
  exports: [
    SurveyTemplatesService,
    ProjectSurveysService,
    SurveyImagesService,
    SurveyExportService,
  ],
})
export class SurveysModule {}
