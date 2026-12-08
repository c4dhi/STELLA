import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { SecretRequestsService } from './secret-requests.service.js';
import { FillSecretRequestDto } from './dto/fill-secret-request.dto.js';

/**
 * The page behind a secret request link (#1078), for its logged-in owner.
 * Anyone else, like a wrong token, gets 404. No response holds a value.
 */
@Controller('secret-requests/link')
export class SecretRequestsController {
  constructor(private readonly secretRequests: SecretRequestsService) {}

  @Get(':token')
  page(@Param('token') token: string, @CurrentUser() user: any) {
    return this.secretRequests.pageForOwner(token, this.userIdOf(user));
  }

  /** What a .env file would set, before anything is saved. */
  @Post(':token/preview')
  @HttpCode(200)
  preview(
    @Param('token') token: string,
    @Body() dto: FillSecretRequestDto,
    @CurrentUser() user: any,
  ) {
    return this.secretRequests.preview(token, this.userIdOf(user), checked(dto));
  }

  @Post(':token/fill')
  @HttpCode(200)
  fill(
    @Param('token') token: string,
    @Body() dto: FillSecretRequestDto,
    @CurrentUser() user: any,
    @Req() req: Request,
  ) {
    return this.secretRequests.fill(token, checked(dto), {
      via: 'browser',
      userId: this.userIdOf(user),
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  // Participant tokens pass the global guard too; they own no secrets.
  private userIdOf(user: any): string {
    if (!user?.userId) throw new ForbiddenException('Only signed-in users have secret requests');
    return user.userId;
  }
}

function checked(dto: FillSecretRequestDto): FillSecretRequestDto {
  for (const [key, value] of Object.entries(dto.values ?? {})) {
    if (typeof value !== 'string') throw new BadRequestException(`The value of ${key} must be text`);
  }
  return dto;
}
