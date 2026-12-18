import { Module } from '@nestjs/common';
import { InvitationsService } from './invitations.service.js';
import { InvitationsController } from './invitations.controller.js';
import { LiveKitModule } from '../livekit/livekit.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { EnvVarTemplatesModule } from '../env-var-templates/env-var-templates.module.js';
import { SurveysModule } from '../surveys/surveys.module.js';

@Module({
  imports: [LiveKitModule, AuthModule, EnvVarTemplatesModule, SurveysModule],
  controllers: [InvitationsController],
  providers: [InvitationsService],
  exports: [InvitationsService],
})
export class InvitationsModule {}
