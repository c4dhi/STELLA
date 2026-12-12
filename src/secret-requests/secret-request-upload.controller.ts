import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../common/decorators/public.decorator.js';
import { SecretRequestsService } from './secret-requests.service.js';
import { ENV_KEY_RE } from './secret-request.util.js';

/**
 * `curl --data-binary @.env <link>` (#1078): a .env file uploaded straight to
 * a secret request link, so the values go from the user's disk to STELLA and
 * never through a chat. No login: the link is the credential, which is why it
 * works once, within 10 minutes, and its owner hears about every fill.
 *
 * main.ts reads this route's body as plain text whatever its content type,
 * capped at MAX_ENV_FILE_BYTES, so curl's default form encoding cannot turn a
 * "+" into a space.
 */
@Controller('secret-requests/upload')
export class SecretRequestUploadController {
  constructor(private readonly secretRequests: SecretRequestsService) {}

  @Public()
  @Post(':token')
  @HttpCode(200)
  upload(
    @Param('token') token: string,
    @Body() body: unknown,
    @Query('key') key: string | undefined,
    @Req() req: Request,
  ) {
    if (typeof body !== 'string' || body.trim() === '') {
      throw new BadRequestException('Send the .env file as the request body, e.g. curl --data-binary @.env');
    }
    if (key !== undefined && !ENV_KEY_RE.test(key)) {
      throw new BadRequestException('key must be an env var name');
    }
    return this.secretRequests.fill(
      token,
      { envFile: body, key },
      { via: 'upload', ip: req.ip, userAgent: req.headers['user-agent'] },
    );
  }
}
