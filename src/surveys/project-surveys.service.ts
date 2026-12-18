import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { SurveyContent } from './survey-content.js';
import { diffCopy, rebaseCopy } from './survey-diff.js';
import { assertValidContent, SurveyTemplatesService } from './survey-templates.service.js';

/**
 * A project's own copy of a survey template (#1184). Template edits never
 * reach it: a running study changes only when a project member changes the
 * copy or pulls a newer template version on purpose. Every save is kept as a
 * ProjectSurveyVersion so answers can point at the exact survey shown.
 */
@Injectable()
export class ProjectSurveysService {
  constructor(
    private prisma: PrismaService,
    private templates: SurveyTemplatesService,
  ) {}

  private async present(projectId: string) {
    const s = await this.prisma.projectSurvey.findUnique({
      where: { projectId },
      include: { template: { select: { id: true, name: true, version: true } } },
    });
    if (!s) return null;
    const changes = s.baseContent
      ? diffCopy(s.baseContent as unknown as SurveyContent, s.content as unknown as SurveyContent)
      : [];
    return {
      ...s,
      changes,
      templateHasNewerVersion: !!s.template && s.templateVersion !== null && s.template.version > s.templateVersion,
    };
  }

  get(projectId: string) {
    return this.present(projectId);
  }

  /** Attaches a copy of a template the caller may use. Replaces any copy the project had. */
  async useTemplate(projectId: string, userId: string, templateId: string) {
    const { template } = await this.templates.load(templateId, userId, 'use');
    const content = template.content as Prisma.InputJsonValue;
    await this.prisma.$transaction(async (tx) => {
      await tx.projectSurvey.deleteMany({ where: { projectId } });
      await tx.projectSurvey.create({
        data: {
          projectId,
          templateId,
          templateVersion: template.version,
          baseContent: content,
          content,
          versions: { create: { version: 1, content } },
        },
      });
    });
    return this.present(projectId);
  }

  private async require(projectId: string) {
    const s = await this.prisma.projectSurvey.findUnique({ where: { projectId } });
    if (!s) throw new NotFoundException('This project has no survey');
    return s;
  }

  private async save(projectId: string, baseVersion: number, data: Prisma.ProjectSurveyUpdateManyMutationInput & { content: Prisma.InputJsonValue }) {
    const s = await this.require(projectId);
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.projectSurvey.updateMany({
        where: { id: s.id, version: baseVersion },
        data: { ...data, version: { increment: 1 } },
      });
      if (res.count === 0) {
        throw new ConflictException({
          message: `Someone saved version ${s.version} of this project's survey while you were editing`,
          currentVersion: s.version,
        });
      }
      await tx.projectSurveyVersion.create({
        data: { projectSurveyId: s.id, version: baseVersion + 1, content: data.content },
      });
    });
    return this.present(projectId);
  }

  async update(projectId: string, baseVersion: number, content: Record<string, unknown>) {
    assertValidContent(content);
    return this.save(projectId, baseVersion, { content: content as Prisma.InputJsonValue });
  }

  /** Moves the copy onto the template's current version, keeping the project's own changes. */
  async pullTemplate(projectId: string, userId: string, baseVersion: number) {
    const s = await this.require(projectId);
    if (!s.templateId || !s.baseContent) throw new NotFoundException('This survey is no longer linked to a template');
    const { template } = await this.templates.load(s.templateId, userId, 'use');
    const { content: next, notCarriedOver } = rebaseCopy(
      s.baseContent as unknown as SurveyContent,
      s.content as unknown as SurveyContent,
      template.content as unknown as SurveyContent,
    );
    assertValidContent(next);
    const saved = await this.save(projectId, baseVersion, {
      content: next as unknown as Prisma.InputJsonValue,
      baseContent: template.content as Prisma.InputJsonValue,
      templateVersion: template.version,
    });
    return { ...saved, notCarriedOver };
  }

  /** Saves the project's copy as a new template owned by the caller. */
  async saveAsTemplate(projectId: string, userId: string, name: string) {
    const s = await this.require(projectId);
    return this.templates.create(userId, { name, content: s.content as Record<string, unknown> });
  }

  async remove(projectId: string) {
    await this.prisma.projectSurvey.deleteMany({ where: { projectId } });
    return { message: 'Survey removed from this project' };
  }
}
