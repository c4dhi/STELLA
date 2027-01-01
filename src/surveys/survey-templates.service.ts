import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { emptySurveyContent, SurveyContent, validateSurveyContent } from './survey-content.js';
import { canDo, templateRole, TemplateAction, TemplateRole } from './survey-access.js';
import { importLss, LssImport } from './lss-import.js';
import { LssFormatError, readLss } from './lss-reader.js';
import {
  CreateSurveyTemplateDto,
  ShareSurveyTemplateDto,
  UpdateSurveyTemplateDto,
} from './dto/survey.dto.js';

/** A LimeSurvey export is text; even large questionnaires stay well under this. */
export const MAX_LSS_BYTES = 10 * 1024 * 1024;

/** A validator problem ("pages[2].components[1].question: must be text") named by the LimeSurvey question it came from. */
function describeProblem(content: SurveyContent, problem: string): string {
  const m = /^pages\[(\d+)\](?:\.components\[(\d+)\])?/.exec(problem);
  const page = m ? content.pages[Number(m[1])] : undefined;
  const comp = m?.[2] !== undefined && page && 'components' in page ? page.components?.[Number(m[2])] : undefined;
  const where = comp ? `question ${comp.id}` : page ? `page "${page.title}"` : '';
  return where ? `${where} (${problem})` : problem;
}

const withShares = {
  shares: { include: { user: { select: { id: true, name: true, email: true } } } },
  owner: { select: { id: true, name: true, email: true } },
} satisfies Prisma.SurveyTemplateInclude;

export function assertValidContent(content: unknown): void {
  const errors = validateSurveyContent(content);
  if (errors.length) {
    // The global filter passes only `message` on, so the list goes there, the
    // same shape ValidationPipe uses.
    throw new BadRequestException({ message: errors.map((e) => `content.${e}`) });
  }
}

@Injectable()
export class SurveyTemplatesService {
  private readonly logger = new Logger(SurveyTemplatesService.name);

  constructor(private prisma: PrismaService) {}

  /** Loads a template and checks the caller may do `action`; no access reads as not found. */
  async load(id: string, userId: string, action: TemplateAction) {
    const template = await this.prisma.surveyTemplate.findUnique({ where: { id }, include: withShares });
    const role: TemplateRole = template ? templateRole(template, userId) : 'none';
    if (!template || role === 'none') throw new NotFoundException(`Survey template ${id} not found`);
    if (!canDo(role, action)) {
      throw new ForbiddenException(
        action === 'share' || action === 'delete'
          ? 'Only the owner can share, unshare or delete this template'
          : 'You can use this template but not change it',
      );
    }
    return { template, role };
  }

  private present<T extends { shares: { userId: string; role: 'EDIT' | 'USE' }[]; ownerId: string }>(
    t: T,
    userId: string,
  ) {
    const role = templateRole(t, userId);
    // Only the owner sees the full share list; others see that it is shared.
    return { ...t, myRole: role, shares: role === 'owner' ? t.shares : [] };
  }

  async create(userId: string, dto: CreateSurveyTemplateDto) {
    const content = dto.content ?? emptySurveyContent();
    assertValidContent(content);
    const t = await this.prisma.surveyTemplate.create({
      data: {
        name: dto.name,
        description: dto.description,
        content: content as Prisma.InputJsonValue,
        ownerId: userId,
        updatedById: userId,
      },
      include: withShares,
    });
    return this.present(t, userId);
  }

  /**
   * A new template from a LimeSurvey survey export (#1192), owned by the user,
   * with a report of what did not carry over. Nothing is created when the file
   * can't be read.
   */
  async importLss(userId: string, data: Buffer | string) {
    const size = typeof data === 'string' ? Buffer.byteLength(data) : data.length;
    if (!size) throw new BadRequestException('No file uploaded');
    if (size > MAX_LSS_BYTES) throw new BadRequestException('A LimeSurvey file can be at most 10 MB');
    let imported: LssImport;
    try {
      imported = importLss(readLss(typeof data === 'string' ? data : data.toString('utf8')));
    } catch (e) {
      if (e instanceof LssFormatError) throw new BadRequestException(`This is not a LimeSurvey survey file (.lss): ${e.message}`);
      throw e;
    }
    const problems = validateSurveyContent(imported.content);
    if (problems.length) {
      throw new BadRequestException(
        `The survey was read but goes past STELLA's limits, so nothing was created. Shorten these in LimeSurvey and export again: ${problems.slice(0, 5).map((p) => describeProblem(imported.content, p)).join('; ')}`,
      );
    }
    const template = await this.create(userId, {
      name: imported.title.slice(0, 255),
      description: imported.description.slice(0, 2000) || undefined,
      content: imported.content as unknown as Record<string, unknown>,
    });
    this.logger.log(`Imported LimeSurvey file as template ${template.id}: ${imported.report.imported} questions, ${imported.report.skipped.length} skipped`);
    return { template, report: imported.report };
  }

  /** Mine and shared with me, newest first. */
  async list(userId: string) {
    const all = await this.prisma.surveyTemplate.findMany({
      where: { OR: [{ ownerId: userId }, { shares: { some: { userId } } }] },
      include: withShares,
      orderBy: { updatedAt: 'desc' },
    });
    return all.map((t) => this.present(t, userId));
  }

  async get(id: string, userId: string) {
    const { template } = await this.load(id, userId, 'read');
    return this.present(template, userId);
  }

  /**
   * Saves an edit. The save names the version it was based on; if someone
   * saved since, it is refused with 409 and the current version, so the editor
   * can load it and reapply. The check and the bump are one conditional
   * update, so two saves on the same version can't both win.
   */
  async update(id: string, userId: string, dto: UpdateSurveyTemplateDto) {
    const { template } = await this.load(id, userId, 'edit');
    if (dto.content !== undefined) assertValidContent(dto.content);

    const res = await this.prisma.surveyTemplate.updateMany({
      where: { id, version: dto.baseVersion },
      data: {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.content !== undefined && { content: dto.content as Prisma.InputJsonValue }),
        version: { increment: 1 },
        updatedById: userId,
      },
    });
    if (res.count === 0) {
      const current = await this.prisma.surveyTemplate.findUnique({ where: { id }, include: withShares });
      throw new ConflictException({
        // The builder re-reads the template on 409 to learn who saved what.
        message: `Someone saved version ${current?.version ?? template.version} while you were editing`,
        currentVersion: current?.version,
        updatedById: current?.updatedById,
      });
    }
    return this.get(id, userId);
  }

  async remove(id: string, userId: string) {
    await this.load(id, userId, 'delete');
    await this.prisma.surveyTemplate.delete({ where: { id } });
    return { message: 'Survey template deleted' };
  }

  async duplicate(id: string, userId: string) {
    const { template } = await this.load(id, userId, 'duplicate');
    const t = await this.prisma.surveyTemplate.create({
      data: {
        name: `${template.name} (Copy)`,
        description: template.description,
        content: template.content as Prisma.InputJsonValue,
        ownerId: userId,
        updatedById: userId,
      },
      include: withShares,
    });
    return this.present(t, userId);
  }

  /** Shares with a registered user by exact email. Re-sharing changes the role. */
  async share(id: string, userId: string, dto: ShareSurveyTemplateDto) {
    await this.load(id, userId, 'share');
    const user = await this.prisma.user.findUnique({ where: { email: dto.email.toLowerCase() } })
      ?? await this.prisma.user.findFirst({ where: { email: { equals: dto.email, mode: 'insensitive' } } });
    if (!user) throw new NotFoundException('No STELLA user has that email address');
    if (user.id === userId) throw new BadRequestException('You already own this template');
    await this.prisma.surveyTemplateShare.upsert({
      where: { templateId_userId: { templateId: id, userId: user.id } },
      create: { templateId: id, userId: user.id, role: dto.role },
      update: { role: dto.role },
    });
    this.logger.log(`Template ${id} shared with user ${user.id} as ${dto.role}`);
    return this.get(id, userId);
  }

  async updateShare(id: string, userId: string, sharedUserId: string, role: 'EDIT' | 'USE') {
    await this.load(id, userId, 'share');
    const res = await this.prisma.surveyTemplateShare.updateMany({
      where: { templateId: id, userId: sharedUserId },
      data: { role },
    });
    if (!res.count) throw new NotFoundException('This template is not shared with that user');
    return this.get(id, userId);
  }

  /** The owner unshares; anyone shared with may also leave by removing themself. */
  async unshare(id: string, userId: string, sharedUserId: string) {
    if (sharedUserId !== userId) await this.load(id, userId, 'share');
    else await this.load(id, userId, 'read');
    await this.prisma.surveyTemplateShare.deleteMany({ where: { templateId: id, userId: sharedUserId } });
    return { message: 'Access removed' };
  }
}
