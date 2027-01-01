import { Module, forwardRef } from '@nestjs/common';
import { ProjectsService } from './projects.service.js';
import { ProjectsController } from './projects.controller.js';
import { AgentsModule } from '../agents/agents.module.js';
import { LiveKitModule } from '../livekit/livekit.module.js';
import { SurveysModule } from '../surveys/surveys.module.js';

@Module({
  imports: [forwardRef(() => AgentsModule), LiveKitModule, SurveysModule],
  controllers: [ProjectsController],
  providers: [ProjectsService],
  exports: [ProjectsService],
})
export class ProjectsModule {}
