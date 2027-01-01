import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service.js';
import { StorageService } from '../storage/storage.service.js';
import { MAX_SURVEY_IMAGE_BYTES, sniffImageType } from './survey-image.util.js';
import { imageIdsIn, unusedImageIds } from './survey-privacy.js';

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

@Injectable()
export class SurveyImagesService {
  private readonly logger = new Logger(SurveyImagesService.name);

  constructor(
    private prisma: PrismaService,
    private storage: StorageService,
  ) {}

  async upload(userId: string, data: Buffer) {
    if (!data?.length) throw new BadRequestException('No image uploaded');
    if (data.length > MAX_SURVEY_IMAGE_BYTES) throw new BadRequestException('Images can be at most 5 MB');
    const mimeType = sniffImageType(data);
    if (!mimeType) throw new BadRequestException('Use a PNG, JPEG, GIF or WebP image');
    const storagePath = await this.storage.upload(`survey-image.${EXT[mimeType]}`, data);
    const img = await this.prisma.surveyImage.create({
      data: { ownerId: userId, storagePath, mimeType, sizeBytes: data.length },
    });
    return { id: img.id, mimeType, sizeBytes: img.sizeBytes, path: `/survey-images/${img.id}` };
  }

  async read(id: string) {
    const img = await this.prisma.surveyImage.findUnique({ where: { id } });
    if (!img) throw new NotFoundException('Image not found');
    return { data: await this.storage.download(img.storagePath), mimeType: img.mimeType };
  }

  /**
   * Images no template, project copy or saved version places any more, after
   * a grace period (#1191): the row and the file go. Versions count, so the
   * results view can still show what a participant saw.
   */
  @Cron('45 3 * * *')
  async deleteUnused(now = new Date()): Promise<number> {
    const images = await this.prisma.surveyImage.findMany({ select: { id: true, createdAt: true, storagePath: true } });
    if (!images.length) return 0;
    const [templates, copies, versions] = await Promise.all([
      this.prisma.surveyTemplate.findMany({ select: { content: true } }),
      this.prisma.projectSurvey.findMany({ select: { content: true, baseContent: true } }),
      this.prisma.projectSurveyVersion.findMany({ select: { content: true } }),
    ]);
    const used = [
      ...templates.flatMap((t) => imageIdsIn(t.content)),
      ...copies.flatMap((c) => [...imageIdsIn(c.content), ...imageIdsIn(c.baseContent)]),
      ...versions.flatMap((v) => imageIdsIn(v.content)),
    ];
    const gone = new Set(unusedImageIds(images, used, now));
    let deleted = 0;
    for (const img of images) {
      if (!gone.has(img.id)) continue;
      // One failure doesn't stop the rest; the image is tried again next night.
      try {
        await this.storage.delete(img.storagePath);
        await this.prisma.surveyImage.deleteMany({ where: { id: img.id } });
        deleted++;
      } catch (e) {
        this.logger.warn(`Could not delete survey image ${img.id}: ${(e as Error).message}`);
      }
    }
    if (deleted) this.logger.log(`Deleted ${deleted} survey image(s) no survey uses`);
    return deleted;
  }
}
