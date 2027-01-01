import { BadRequestException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ResourceAccessService } from '../../auth/resource-access.service.js';
import { SurveyTemplatesService } from '../../surveys/survey-templates.service.js';
import { ProjectSurveysService } from '../../surveys/project-surveys.service.js';
import { SurveyImagesService } from '../../surveys/survey-images.service.js';
import { SurveyExportService } from '../../surveys/survey-export.service.js';
import { SurveyResultsService } from '../../surveys/survey-results.service.js';
import { SurveyDataService } from '../../surveys/survey-data.service.js';
import { MAX_SURVEY_IMAGE_BYTES } from '../../surveys/survey-image.util.js';
import {
  CreateSurveyTemplateDto,
  PullTemplateVersionDto,
  SaveCopyAsTemplateDto,
  ShareSurveyTemplateDto,
  SurveyResultsQueryDto,
  UpdateProjectSurveyDto,
  UpdateSurveyTemplateDto,
  UseTemplateInProjectDto,
} from '../../surveys/dto/survey.dto.js';
import {
  CREATES,
  DELETES,
  McpToolProvider,
  READ_ONLY,
  UPDATES,
  defineTool,
  idArg,
} from '../mcp.types.js';

const surveyTemplateId = idArg('survey template', 'survey_templates_list');
const projectId = idArg('project', 'projects_list');

const content = z
  .record(z.string(), z.unknown())
  .describe(
    'The survey: { schemaVersion: 1, settings, pages }. Each page is a questions, fulltext or session page; ' +
      'questions pages hold components (text, image, consent, single_choice, multiple_choice, matrix, ' +
      'free_text, number, slider). Read one with survey_templates_get first and follow its structure. ' +
      'Keep the neutral defaults unless the researcher asks otherwise: answer "optional", order ' +
      '"as_entered", no slider start value, progressBar false, agentSeesAnswers false.',
  );

const baseVersion = z
  .number()
  .int()
  .min(1)
  .describe(
    'The version this change is based on, from the _get result. A stale one is refused with 409: ' +
      'get the survey again and reapply the change.',
  );

/** What survey_templates_list shows of one: everything but its content. */
function summary(t: Awaited<ReturnType<SurveyTemplatesService['list']>>[number]) {
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    version: t.version,
    myRole: t.myRole,
    owner: t.owner,
    updatedAt: t.updatedAt,
  };
}

/** Study surveys (#1184): templates, sharing, a project's copy, images and results (#1188). */
@Injectable()
export class SurveysTools implements McpToolProvider {
  constructor(
    private readonly templates: SurveyTemplatesService,
    private readonly projectSurveys: ProjectSurveysService,
    private readonly images: SurveyImagesService,
    private readonly exports: SurveyExportService,
    private readonly access: ResourceAccessService,
    private readonly results: SurveyResultsService,
    private readonly data: SurveyDataService,
  ) {}

  private async projectSurvey(projectId: string) {
    return { survey: await this.projectSurveys.get(projectId) };
  }

  tools() {
    return [
      defineTool({
        name: 'survey_templates_list',
        title: 'List survey templates',
        description:
          "The user's survey templates and those shared with them, with the user's role on each " +
          '(owner, edit, use). survey_templates_get has the content of one.',
        scope: 'mcp:read',
        input: {},
        annotations: READ_ONLY,
        handler: async (_args, { auth }) => ({
          items: (await this.templates.list(auth.user.userId)).map(summary),
        }),
      }),
      defineTool({
        name: 'survey_templates_get',
        title: 'Get a survey template',
        description:
          'One survey template with its content, version and the user\'s role. The owner also sees who it is shared with.',
        scope: 'mcp:read',
        input: { surveyTemplateId },
        annotations: READ_ONLY,
        handler: async ({ surveyTemplateId }, { auth }) => ({
          ...(await this.templates.get(surveyTemplateId, auth.user.userId)),
        }),
      }),
      defineTool({
        name: 'survey_templates_create',
        title: 'Create a survey template',
        description:
          'Create a survey template owned by the user. Without content it starts empty, with neutral settings.',
        scope: 'mcp:write',
        input: {
          name: z.string().min(1).max(255),
          description: z.string().max(2000).optional(),
          content: content.optional(),
        },
        annotations: CREATES,
        handler: async (args, ctx) => ({
          ...(await this.templates.create(
            ctx.auth.user.userId,
            await ctx.validate(CreateSurveyTemplateDto, args),
          )),
        }),
      }),
      defineTool({
        name: 'survey_templates_import_lss',
        title: 'Import a LimeSurvey survey as a template',
        description:
          'Create a survey template owned by the user from a LimeSurvey survey export (.lss, LimeSurvey 3 to 6), ' +
          'as Import LimeSurvey file does in the app. Each question group becomes a page; question types without a ' +
          'STELLA counterpart are left out. Returns the template and a report: imported (how many questions), ' +
          'skipped (code, type, reason) and notes (what changed on the way, such as conditions not imported). ' +
          'Only the base language is imported. LimeSurvey has no consent component: add one before participants start.',
        scope: 'mcp:write',
        input: {
          lss: z.string().min(1).describe("The .lss file's text (XML)."),
        },
        annotations: CREATES,
        handler: async ({ lss }, ctx) => ({ ...(await this.templates.importLss(ctx.auth.user.userId, lss)) }),
      }),
      defineTool({
        name: 'survey_templates_update',
        title: 'Update a survey template',
        description:
          'Change a survey template the user owns or can edit. content replaces the whole survey.',
        scope: 'mcp:write',
        input: {
          surveyTemplateId,
          baseVersion,
          name: z.string().min(1).max(255).optional(),
          description: z.string().max(2000).optional(),
          content: content.optional(),
        },
        annotations: UPDATES,
        handler: async ({ surveyTemplateId, ...changes }, ctx) => ({
          ...(await this.templates.update(
            surveyTemplateId,
            ctx.auth.user.userId,
            await ctx.validate(UpdateSurveyTemplateDto, changes),
          )),
        }),
      }),
      defineTool({
        name: 'survey_templates_duplicate',
        title: 'Duplicate a survey template',
        description:
          'Copy a survey template the user can see into a new one they own, named "<name> (Copy)".',
        scope: 'mcp:write',
        input: { surveyTemplateId },
        annotations: CREATES,
        handler: async ({ surveyTemplateId }, ctx) => ({
          ...(await this.templates.duplicate(surveyTemplateId, ctx.auth.user.userId)),
        }),
      }),
      defineTool({
        name: 'survey_templates_delete',
        title: 'Delete a survey template',
        description:
          "Delete a survey template the user owns. Projects that use it keep their own copy. Only the owner can delete.",
        scope: 'mcp:delete',
        input: { surveyTemplateId },
        annotations: DELETES,
        handler: async ({ surveyTemplateId }, ctx) => ({
          ...(await this.templates.remove(surveyTemplateId, ctx.auth.user.userId)),
        }),
      }),
      defineTool({
        name: 'survey_template_shares_set',
        title: 'Share a survey template',
        description:
          'Share a survey template the user owns with another STELLA user, by their exact email, or change their role. ' +
          'EDIT: change pages and components. USE: use it in their projects and duplicate it, read-only. ' +
          'Sharing never shows anyone participant answers.',
        scope: 'mcp:write',
        input: {
          surveyTemplateId,
          email: z.string().email(),
          role: z.enum(['EDIT', 'USE']),
        },
        annotations: UPDATES,
        handler: async ({ surveyTemplateId, ...dto }, ctx) => ({
          ...(await this.templates.share(
            surveyTemplateId,
            ctx.auth.user.userId,
            await ctx.validate(ShareSurveyTemplateDto, dto),
          )),
        }),
      }),
      defineTool({
        name: 'survey_template_shares_delete',
        title: 'Stop sharing a survey template',
        description:
          'Remove a user\'s access to a survey template. The owner can remove anyone; a user can remove themself.',
        scope: 'mcp:delete',
        input: {
          surveyTemplateId,
          userId: idArg('user', 'survey_templates_get (its shares)'),
        },
        annotations: DELETES,
        handler: async ({ surveyTemplateId, userId }, ctx) => ({
          ...(await this.templates.unshare(surveyTemplateId, ctx.auth.user.userId, userId)),
        }),
      }),
      defineTool({
        name: 'project_survey_get',
        title: "Get a project's survey",
        description:
          "The project's own copy of a survey: content, version, the template version it came from, what it " +
          'changed (changes) and whether the template has a newer version. survey is null when the project has none.',
        scope: 'mcp:read',
        input: { projectId },
        annotations: READ_ONLY,
        handler: async ({ projectId }, { auth }) => {
          this.access.assertProjectMember(auth.user, projectId);
          return this.projectSurvey(projectId);
        },
      }),
      defineTool({
        name: 'project_survey_set',
        title: 'Use a survey template in a project',
        description:
          'Give the project its own copy of a survey template the user can use. Replaces any survey the project had. ' +
          'Later template edits never reach the copy.',
        scope: 'mcp:write',
        input: { projectId, surveyTemplateId },
        annotations: CREATES,
        handler: async ({ projectId, surveyTemplateId }, ctx) => {
          this.access.assertProjectMember(ctx.auth.user, projectId);
          await ctx.validate(UseTemplateInProjectDto, { templateId: surveyTemplateId });
          await this.projectSurveys.useTemplate(projectId, ctx.auth.user.userId, surveyTemplateId);
          return this.projectSurvey(projectId);
        },
      }),
      defineTool({
        name: 'project_survey_update',
        title: "Update a project's survey",
        description:
          "Change the project's own copy of its survey. content replaces the whole survey; the template is untouched.",
        scope: 'mcp:write',
        input: { projectId, baseVersion, content },
        annotations: UPDATES,
        handler: async ({ projectId, ...dto }, ctx) => {
          this.access.assertProjectMember(ctx.auth.user, projectId);
          const v = await ctx.validate(UpdateProjectSurveyDto, dto);
          await this.projectSurveys.update(projectId, v.baseVersion, v.content);
          return this.projectSurvey(projectId);
        },
      }),
      defineTool({
        name: 'project_survey_pull_template',
        title: 'Move a project survey to the newest template version',
        description:
          "Move the project's copy onto its template's current version, keeping the project's own changes. " +
          'notCarriedOver lists what could not be kept.',
        scope: 'mcp:write',
        input: { projectId, baseVersion },
        annotations: UPDATES,
        handler: async ({ projectId, ...dto }, ctx) => {
          this.access.assertProjectMember(ctx.auth.user, projectId);
          const v = await ctx.validate(PullTemplateVersionDto, dto);
          return { ...(await this.projectSurveys.pullTemplate(projectId, ctx.auth.user.userId, v.baseVersion)) };
        },
      }),
      defineTool({
        name: 'project_survey_save_as_template',
        title: "Save a project's survey as a template",
        description: "Save the project's copy as a new survey template owned by the user.",
        scope: 'mcp:write',
        input: { projectId, name: z.string().min(1).max(255) },
        annotations: CREATES,
        handler: async ({ projectId, name }, ctx) => {
          this.access.assertProjectMember(ctx.auth.user, projectId);
          const v = await ctx.validate(SaveCopyAsTemplateDto, { name });
          return { ...(await this.projectSurveys.saveAsTemplate(projectId, ctx.auth.user.userId, v.name)) };
        },
      }),
      defineTool({
        name: 'project_survey_delete',
        title: "Remove a project's survey",
        description: "Remove the survey from the project. The template it came from is untouched.",
        scope: 'mcp:delete',
        input: { projectId },
        annotations: DELETES,
        handler: async ({ projectId }, ctx) => {
          this.access.assertProjectMember(ctx.auth.user, projectId);
          return { ...(await this.projectSurveys.remove(projectId)) };
        },
      }),
      defineTool({
        name: 'project_survey_export_get',
        title: "Export a project's survey answers",
        description:
          'One CSV row per participant: a pseudonymous id, where the run is and how it ended, the reason for ' +
          'stopping, session metrics, a transcript link, the panel id(s) kept from the link and the participant ' +
          'code if the survey shows one, then every question. A cell holds the label a participant would ' +
          'recognize, not its internal id; project_survey_export_codebook_get lists what each column means. ' +
          'Multiple choice is the chosen labels joined with "; "; an unanswered or unreached question is blank. ' +
          'The file holds personal data when a panel id or participant code is kept.',
        scope: 'mcp:read',
        input: { projectId },
        annotations: READ_ONLY,
        handler: async ({ projectId }, ctx) => {
          this.access.assertProjectMember(ctx.auth.user, projectId);
          const { csv, rowCount } = await this.exports.build(projectId);
          return { csv, rowCount };
        },
      }),
      defineTool({
        name: 'project_survey_export_codebook_get',
        title: "A project's survey export, explained",
        description:
          'Every column project_survey_export_get can produce, in the same order, with what it means. For a ' +
          'question column, values gives the id=label mapping behind each label the export would show.',
        scope: 'mcp:read',
        input: { projectId },
        annotations: READ_ONLY,
        handler: async ({ projectId }, ctx) => {
          this.access.assertProjectMember(ctx.auth.user, projectId);
          const { codebookCsv } = await this.exports.codebook(projectId);
          return { codebookCsv };
        },
      }),
      defineTool({
        name: 'survey_results_get',
        title: "Get a project's survey results",
        description:
          "What participants did in one of the project's surveys: overview counts, the drop-out funnel, how sessions " +
          'ended and the reasons given by those who ended early, a summary per question (option counts, matrix ' +
          'distributions and means, number and slider stats with bins, up to 100 free texts), and one row per ' +
          'participant (outcome, session ending and length, reason, last step). surveyId picks a copy from ' +
          "surveys (the public link's by default; invitations with their own copy are listed too). from and to " +
          'are ISO dates on when a participant started.',
        scope: 'mcp:read',
        input: {
          projectId,
          surveyId: z.string().optional().describe("A survey copy's id, from this tool's surveys; default the public link's."),
          from: z.string().optional().describe('ISO date: only participants who started at or after it.'),
          to: z.string().optional().describe('ISO date: only participants who started at or before it.'),
        },
        annotations: READ_ONLY,
        handler: async ({ projectId, surveyId, from, to }, ctx) => {
          this.access.assertProjectMember(ctx.auth.user, projectId);
          await ctx.validate(SurveyResultsQueryDto, { surveyId, from, to });
          const [surveys, results] = await Promise.all([
            this.results.surveys(projectId),
            this.results.results(projectId, { surveyId, from, to }),
          ]);
          return { surveys, ...results };
        },
      }),
      defineTool({
        name: 'survey_participant_get',
        title: "Get one participant's survey record",
        description:
          "One participant in a project's survey: their journey step by step, their answers by page with the " +
          'labels of the survey version they saw (and which pages they were not shown), and, if they reached the ' +
          'conversation, its transcript, number of turns and agent errors. participantId is an id from ' +
          "survey_results_get's participants.",
        scope: 'mcp:read',
        input: { projectId, participantId: idArg('survey participant', 'survey_results_get') },
        annotations: READ_ONLY,
        handler: async ({ projectId, participantId }, { auth }) => {
          this.access.assertProjectMember(auth.user, projectId);
          return this.results.participant(projectId, participantId);
        },
      }),
      defineTool({
        name: 'survey_participant_delete',
        title: "Delete one participant's survey data",
        description:
          "Delete one participant in a project's survey, as the Delete button on their page does: their answers " +
          'and journey, and their session with its transcript and invitation. If other participants share that ' +
          'session it is kept and only this participant\'s survey record goes (sessionKept says so). Cannot be ' +
          "undone. participantId is an id from survey_results_get's participants.",
        scope: 'mcp:delete',
        input: { projectId, participantId: idArg('survey participant', 'survey_results_get') },
        annotations: DELETES,
        handler: async ({ projectId, participantId }, { auth }) => {
          this.access.assertProjectMember(auth.user, projectId);
          return { ...(await this.data.deleteParticipant(projectId, participantId)) };
        },
      }),
      defineTool({
        name: 'survey_images_upload',
        title: 'Upload a survey image',
        description:
          'Upload a PNG, JPEG, GIF or WebP image (at most 5 MB) for an image component, either as data or from ' +
          "a URL. Put the returned id in the component's imageId. Participants see it without logging in.",
        scope: 'mcp:write',
        input: {
          dataBase64: z
            .string()
            .min(1)
            .optional()
            .describe(
              'The image file, base64-encoded. Exactly one of dataBase64 or url.',
            ),
          url: z
            .string()
            .url()
            .optional()
            .describe(
              'A public http(s) URL to fetch the image from. Exactly one of dataBase64 or url.',
            ),
        },
        annotations: CREATES,
        handler: async ({ dataBase64, url }, ctx) => {
          if (!dataBase64 === !url) {
            throw new BadRequestException(
              'Give exactly one of dataBase64 or url',
            );
          }
          if (url) {
            return {
              ...(await this.images.uploadFromUrl(ctx.auth.user.userId, url)),
            };
          }
          // base64 is 4/3 of the bytes: refuse before decoding something huge.
          if (
            dataBase64!.length >
            Math.ceil((MAX_SURVEY_IMAGE_BYTES * 4) / 3) + 4
          ) {
            throw new BadRequestException('Images can be at most 5 MB');
          }
          return {
            ...(await this.images.upload(
              ctx.auth.user.userId,
              Buffer.from(dataBase64!, 'base64'),
            )),
          };
        },
      }),
    ];
  }
}
