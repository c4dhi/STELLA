import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { ProjectAccessGuard } from '../auth/guards/project-access.guard.js';
import { MAX_LSS_BYTES, SurveyTemplatesService } from './survey-templates.service.js';
import { ProjectSurveysService } from './project-surveys.service.js';
import { SurveyImagesService } from './survey-images.service.js';
import { SurveyExportService } from './survey-export.service.js';
import { SurveyResultsService } from './survey-results.service.js';
import { MAX_SURVEY_IMAGE_BYTES } from './survey-image.util.js';
import {
  CreateSurveyTemplateDto,
  PullTemplateVersionDto,
  SaveCopyAsTemplateDto,
  SurveyResultsQueryDto,
  ShareSurveyTemplateDto,
  UpdateProjectSurveyDto,
  UpdateShareDto,
  UpdateSurveyTemplateDto,
  UseTemplateInProjectDto,
} from './dto/survey.dto.js';

/** Survey templates under Settings, shared between users (#1184). */
@Controller('survey-templates')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class SurveyTemplatesController {
  constructor(private readonly templates: SurveyTemplatesService) {}

  @Post()
  create(@CurrentUser() user: any, @Body() dto: CreateSurveyTemplateDto) {
    return this.templates.create(user.userId, dto);
  }

  /** A new template from a LimeSurvey .lss file (#1192), with what did not carry over. */
  @Post('import-lss')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_LSS_BYTES } }))
  importLss(@UploadedFile() file: Express.Multer.File, @CurrentUser() user: any) {
    if (!file) throw new BadRequestException('No file uploaded');
    return this.templates.importLss(user.userId, file.buffer);
  }

  @Get()
  list(@CurrentUser() user: any) {
    return this.templates.list(user.userId);
  }

  @Get(':id')
  get(@Param('id') id: string, @CurrentUser() user: any) {
    return this.templates.get(id, user.userId);
  }

  @Patch(':id')
  update(@Param('id') id: string, @CurrentUser() user: any, @Body() dto: UpdateSurveyTemplateDto) {
    return this.templates.update(id, user.userId, dto);
  }

  @Delete(':id')
  remove(@Param('id') id: string, @CurrentUser() user: any) {
    return this.templates.remove(id, user.userId);
  }

  @Post(':id/duplicate')
  duplicate(@Param('id') id: string, @CurrentUser() user: any) {
    return this.templates.duplicate(id, user.userId);
  }

  @Post(':id/shares')
  share(@Param('id') id: string, @CurrentUser() user: any, @Body() dto: ShareSurveyTemplateDto) {
    return this.templates.share(id, user.userId, dto);
  }

  @Patch(':id/shares/:userId')
  updateShare(
    @Param('id') id: string,
    @Param('userId') sharedUserId: string,
    @CurrentUser() user: any,
    @Body() dto: UpdateShareDto,
  ) {
    return this.templates.updateShare(id, user.userId, sharedUserId, dto.role);
  }

  @Delete(':id/shares/:userId')
  unshare(@Param('id') id: string, @Param('userId') sharedUserId: string, @CurrentUser() user: any) {
    return this.templates.unshare(id, user.userId, sharedUserId);
  }
}

/** A project's own copy of a survey (#1184). */
@Controller('projects/:projectId/survey')
@UseGuards(ProjectAccessGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class ProjectSurveyController {
  constructor(
    private readonly surveys: ProjectSurveysService,
    private readonly exports: SurveyExportService,
  ) {}

  @Get()
  get(@Param('projectId') projectId: string) {
    return this.surveys.get(projectId);
  }

  /** One CSV, one row per participant (#1189). */
  @Get('export')
  async exportCsv(@Param('projectId') projectId: string, @Res() res: Response) {
    const { csv } = await this.exports.build(projectId);
    const filename = `survey-export-${projectId}-${new Date().toISOString().split('T')[0]}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  }

  /** What each column in the export means (#1189). */
  @Get('export/codebook')
  async exportCodebook(
    @Param('projectId') projectId: string,
    @Res() res: Response,
  ) {
    const { codebookCsv } = await this.exports.codebook(projectId);
    const filename = `survey-export-${projectId}-codebook-${new Date().toISOString().split('T')[0]}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(codebookCsv);
  }

  @Post()
  use(@Param('projectId') projectId: string, @CurrentUser() user: any, @Body() dto: UseTemplateInProjectDto) {
    return this.surveys.useTemplate(projectId, user.userId, dto.templateId);
  }

  @Patch()
  update(@Param('projectId') projectId: string, @Body() dto: UpdateProjectSurveyDto) {
    return this.surveys.update(projectId, dto.baseVersion, dto.content);
  }

  @Post('pull-template')
  pull(@Param('projectId') projectId: string, @CurrentUser() user: any, @Body() dto: PullTemplateVersionDto) {
    return this.surveys.pullTemplate(projectId, user.userId, dto.baseVersion);
  }

  @Post('save-as-template')
  saveAsTemplate(@Param('projectId') projectId: string, @CurrentUser() user: any, @Body() dto: SaveCopyAsTemplateDto) {
    return this.surveys.saveAsTemplate(projectId, user.userId, dto.name);
  }

  @Delete()
  remove(@Param('projectId') projectId: string) {
    return this.surveys.remove(projectId);
  }
}

/** What participants did in a project's surveys (#1188). Project members only. */
@Controller('projects/:projectId/survey-results')
@UseGuards(ProjectAccessGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class SurveyResultsController {
  constructor(private readonly results: SurveyResultsService) {}

  @Get('surveys')
  surveys(@Param('projectId') projectId: string) {
    return this.results.surveys(projectId);
  }

  @Get()
  get(@Param('projectId') projectId: string, @Query() query: SurveyResultsQueryDto) {
    return this.results.results(projectId, query);
  }

  @Get('participants/:runId')
  participant(@Param('projectId') projectId: string, @Param('runId') runId: string) {
    return this.results.participant(projectId, runId);
  }
}

/** Images on survey pages. Upload needs login; reading doesn't, since participants see them. */
@Controller('survey-images')
export class SurveyImagesController {
  constructor(private readonly images: SurveyImagesService) {}

  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_SURVEY_IMAGE_BYTES } }))
  upload(@UploadedFile() file: Express.Multer.File, @CurrentUser() user: any) {
    if (!file) throw new BadRequestException('No image uploaded');
    return this.images.upload(user.userId, file.buffer);
  }

  @Public()
  @Get(':id')
  async read(@Param('id') id: string, @Res() res: Response) {
    const { data, mimeType } = await this.images.read(id);
    res.set({
      'Content-Type': mimeType,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Security-Policy': "default-src 'none'",
    });
    res.send(data);
  }
}
