import { Module } from '@nestjs/common';
import { AccessTokensModule } from '../access-tokens/access-tokens.module.js';
import { AdminModule } from '../admin/admin.module.js';
import { AgentUploadModule } from '../agent-upload/agent-upload.module.js';
import { AgentConfigurationsModule } from '../agent-configurations/agent-configurations.module.js';
import { AgentImageModule } from '../agent-image/agent-image.module.js';
import { AgentsModule } from '../agents/agents.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { ConnectorsModule } from '../connectors/connectors.module.js';
import { EnvVarTemplatesModule } from '../env-var-templates/env-var-templates.module.js';
import { InvitationsModule } from '../invitations/invitations.module.js';
import { McpOAuthModule } from '../mcp-oauth/mcp-oauth.module.js';
import { MetricsModule } from '../metrics/metrics.module.js';
import { PersonasModule } from '../personas/personas.module.js';
import { PlanTemplatesModule } from '../plan-templates/plan-templates.module.js';
import { PlatformSettingsModule } from '../platform-settings/platform-settings.module.js';
import { ProjectInvitationsModule } from '../project-invitations/project-invitations.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { SecretRequestsModule } from '../secret-requests/secret-requests.module.js';
import { SessionsModule } from '../sessions/sessions.module.js';
import { SurveysModule } from '../surveys/surveys.module.js';
import { SurveyRunsModule } from '../surveys/survey-runs.module.js';
import { StateMachineModule } from '../state-machine/state-machine.module.js';
import { UserMessagesModule } from '../user-messages/user-messages.module.js';
import { McpEnabledGuard } from './guards/mcp-enabled.guard.js';
import { McpOriginGuard } from './guards/mcp-origin.guard.js';
import { McpBearerGuard } from './guards/mcp-bearer.guard.js';
import { McpAuditService } from './mcp-audit.service.js';
import { McpServerFactory } from './mcp-server.factory.js';
import { McpController } from './mcp.controller.js';
import { MCP_TOOL_PROVIDERS } from './mcp.types.js';
import { AdminTools } from './tools/admin.tools.js';
import { AgentConfigurationsTools } from './tools/agent-configurations.tools.js';
import { AgentReviewsTools } from './tools/agent-reviews.tools.js';
import { AgentsTools } from './tools/agents.tools.js';
import { AgentUploadsTools } from './tools/agent-uploads.tools.js';
import { CatalogTools } from './tools/catalog.tools.js';
import { ConnectorsTools } from './tools/connectors.tools.js';
import { SecretRequestsTools } from './tools/secret-requests.tools.js';
import { EnvVarTemplatesTools } from './tools/env-var-templates.tools.js';
import { PersonasTools } from './tools/personas.tools.js';
import { PlanTemplatesTools } from './tools/plan-templates.tools.js';
import { PlatformSettingsTools } from './tools/platform-settings.tools.js';
import { ProjectsTools } from './tools/projects.tools.js';
import { SessionsTools } from './tools/sessions.tools.js';
import { UserMessagesTools } from './tools/user-messages.tools.js';
import { SurveysTools } from './tools/surveys.tools.js';

// Adding a domain: write a *.tools.ts provider and list it here.
const TOOL_PROVIDERS = [
  CatalogTools,
  PersonasTools,
  PlanTemplatesTools,
  AgentConfigurationsTools,
  ProjectsTools,
  SessionsTools,
  AgentsTools,
  EnvVarTemplatesTools,
  PlatformSettingsTools,
  AgentReviewsTools,
  ConnectorsTools,
  SecretRequestsTools,
  AgentUploadsTools,
  UserMessagesTools,
  SurveysTools,
  AdminTools,
];

/** Remote MCP server for AI clients (#772). Holds no business logic of its own. */
import { TtsModule } from '../tts/tts.module.js';
@Module({
  imports: [
    AuthModule,
    AccessTokensModule,
    McpOAuthModule,
    PlatformSettingsModule,
    AgentImageModule,
    PersonasModule,
    PlanTemplatesModule,
    AgentConfigurationsModule,
    ProjectsModule,
    ProjectInvitationsModule,
    SessionsModule,
    SurveysModule,
    SurveyRunsModule,
    StateMachineModule,
    InvitationsModule,
    AgentsModule,
    EnvVarTemplatesModule,
    ConnectorsModule,
    SecretRequestsModule,
    AgentUploadModule,
    MetricsModule,
    UserMessagesModule,
    AdminModule,
    TtsModule,
  ],
  controllers: [McpController],
  providers: [
    McpEnabledGuard,
    McpOriginGuard,
    McpBearerGuard,
    McpAuditService,
    McpServerFactory,
    ...TOOL_PROVIDERS,
    {
      provide: MCP_TOOL_PROVIDERS,
      useFactory: (...providers) => providers,
      inject: TOOL_PROVIDERS,
    },
  ],
})
export class McpModule {}
