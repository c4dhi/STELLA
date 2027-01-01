import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../common/decorators/public.decorator.js';
import { ProjectAccessGuard } from '../auth/guards/project-access.guard.js';
import { SurveyDataService } from './survey-data.service.js';
import { SurveyRunsService } from './survey-runs.service.js';
import { EndSurveySessionDto, StartSurveyRunDto, SubmitSurveyPageDto } from './dto/survey.dto.js';

/**
 * The participant side of a survey (#1185). No login: the run token in the
 * link is the participant's credential, like an invitation token.
 */
@Controller()
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class SurveyRunsController {
  constructor(private readonly runs: SurveyRunsService) {}

  /** A new participant on a public link whose project has a survey. */
  @Public()
  @Post('p/:publicToken/survey')
  @HttpCode(200)
  startPublic(@Param('publicToken') publicToken: string, @Req() req: Request, @Body() dto: StartSurveyRunDto) {
    return this.runs.startPublic(publicToken, req.headers['user-agent'], dto.query);
  }

  /** An invited participant whose invitation has a survey; the same run every time. */
  @Public()
  @Post('join/:token/survey')
  @HttpCode(200)
  forInvitation(@Param('token') token: string, @Req() req: Request, @Body() dto: StartSurveyRunDto) {
    return this.runs.forInvitation(token, req.headers['user-agent'], dto.query);
  }

  @Public()
  @Get('s/:token')
  view(@Param('token') token: string) {
    return this.runs.view(token);
  }

  @Public()
  @Post('s/:token/pages/:pageId')
  @HttpCode(200)
  submit(@Param('token') token: string, @Param('pageId') pageId: string, @Body() dto: SubmitSurveyPageDto) {
    return this.runs.submit(token, pageId, dto.answers, dto.acknowledged === true);
  }

  @Public()
  @Post('s/:token/back')
  @HttpCode(200)
  back(@Param('token') token: string) {
    return this.runs.back(token);
  }

  @Public()
  @Post('s/:token/session/start')
  @HttpCode(200)
  startSession(@Param('token') token: string) {
    return this.runs.startSession(token);
  }

  @Public()
  @Post('s/:token/session/end')
  @HttpCode(200)
  endSession(@Param('token') token: string, @Body() dto: EndSurveySessionDto) {
    return this.runs.endSession(token, dto.ending);
  }
}

/**
 * Deleting a participant's survey data (#1191), beside the results view.
 * Here and not in SurveyResultsController, because it deletes sessions and
 * SurveysModule can't reach them without a module cycle.
 */
@Controller('projects/:projectId/survey-results')
@UseGuards(ProjectAccessGuard)
export class SurveyParticipantsController {
  constructor(private readonly data: SurveyDataService) {}

  @Delete('participants/:runId')
  deleteParticipant(@Param('projectId') projectId: string, @Param('runId') runId: string) {
    return this.data.deleteParticipant(projectId, runId);
  }
}
