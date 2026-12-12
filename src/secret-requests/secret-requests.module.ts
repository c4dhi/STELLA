import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { EnvVarTemplatesModule } from '../env-var-templates/env-var-templates.module.js';
import { ConnectorsModule } from '../connectors/connectors.module.js';
import { UserMessagesModule } from '../user-messages/user-messages.module.js';
import { SecretRequestsService } from './secret-requests.service.js';
import { SecretRequestsController } from './secret-requests.controller.js';
import { SecretRequestUploadController } from './secret-request-upload.controller.js';

/** Secret request links (#1078): secrets entered in STELLA, never in an MCP chat. */
@Module({
  imports: [PrismaModule, EnvVarTemplatesModule, ConnectorsModule, UserMessagesModule],
  controllers: [SecretRequestsController, SecretRequestUploadController],
  providers: [SecretRequestsService],
  exports: [SecretRequestsService],
})
export class SecretRequestsModule {}
