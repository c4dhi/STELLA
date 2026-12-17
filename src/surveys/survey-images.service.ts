import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { StorageService } from '../storage/storage.service.js';
import { MAX_SURVEY_IMAGE_BYTES, sniffImageType } from './survey-image.util.js';

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

@Injectable()
export class SurveyImagesService {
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
}
