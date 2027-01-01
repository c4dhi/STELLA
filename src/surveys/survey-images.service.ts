import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service.js';
import { StorageService } from '../storage/storage.service.js';
import { MAX_SURVEY_IMAGE_BYTES, sniffImageType } from './survey-image.util.js';
import { imageIdsIn, unusedImageIds } from './survey-privacy.js';
import { assertPublicHost } from '../connectors/connector-url.util.js';
import {
  createGuardedAgent,
  createGuardedFetch,
  type FetchLike,
} from '../connectors/connector-fetch.util.js';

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
    // Overridable in tests; production never passes this, so every real
    // fetch still goes through the guarded agent below.
    @Optional() private readonly fetchImpl?: FetchLike,
  ) {}

  async upload(userId: string, data: Buffer) {
    if (!data?.length) throw new BadRequestException('No image uploaded');
    return this.store(userId, data);
  }

  /**
   * Fetch an image from a URL the user gave (e.g. an AI client's own upload,
   * over MCP) and store it the same way as a direct upload (#1190). The URL
   * is backend-fetched user input, so it goes through the same public-host
   * guard as a connector's: refused up front if it plainly names a private
   * host, and again at connect time against DNS rebinding.
   */
  async uploadFromUrl(userId: string, url: string) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new BadRequestException('Not a valid URL');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new BadRequestException('URL must start with https:// or http://');
    }
    try {
      await assertPublicHost(url, false);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }

    const agent = this.fetchImpl ? null : createGuardedAgent();
    try {
      const doFetch = this.fetchImpl ?? createGuardedFetch(agent!);
      let response: Response;
      try {
        response = await doFetch(url, { signal: AbortSignal.timeout(15_000) });
      } catch {
        throw new BadRequestException('Could not reach that URL');
      }
      if (!response.ok) {
        throw new BadRequestException(
          `That URL answered with ${response.status}`,
        );
      }
      const data = await this.readBounded(response);
      return this.store(userId, data);
    } finally {
      await agent?.close();
    }
  }

  /** Reads the body, refusing once it would exceed the image size limit, whatever Content-Length claims. */
  private async readBounded(response: Response): Promise<Buffer> {
    if (!response.body) {
      throw new BadRequestException('That URL had no content');
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_SURVEY_IMAGE_BYTES) {
        await reader.cancel();
        throw new BadRequestException('Images can be at most 5 MB');
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  }

  private async store(userId: string, data: Buffer) {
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
