import { BadRequestException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  PlatformSettingsService,
  PlatformSettingsView,
} from '../../platform-settings/platform-settings.service.js';
import { TTS_PLAYBACK_MODES } from '../../platform-settings/tts-playback.util.js';
import { McpToolProvider, READ_ONLY, UPDATES, defineTool } from '../mcp.types.js';

/**
 * The admin switches an assistant may read and change: "Review uploaded
 * agents" and the default TTS playback mode (#238). The MCP switch itself
 * stays in the UI: an assistant shouldn't turn off its own access.
 */
function summarize(view: PlatformSettingsView) {
  return {
    agentReviewRequired: view.agentReviewRequired,
    mcpEnabled: view.mcpEnabled,
    ttsPlayback: view.ttsPlayback,
  };
}

/** Platform defaults (Settings → Platform Defaults), for system admins only. */
@Injectable()
export class PlatformSettingsTools implements McpToolProvider {
  constructor(private readonly platformSettings: PlatformSettingsService) {}

  tools() {
    return [
      defineTool({
        name: 'platform_settings_get',
        title: 'Get platform settings',
        description:
          'The platform-wide admin switches: whether uploaded agents need a system admin\'s approval before they ' +
          'deploy (agentReviewRequired), whether MCP is on, and the default TTS playback mode. System admins only.',
        scope: 'mcp:read',
        systemAdminOnly: true,
        input: {},
        annotations: READ_ONLY,
        handler: async () => summarize(await this.platformSettings.getView()),
      }),
      defineTool({
        name: 'platform_settings_update',
        title: 'Update platform settings',
        description:
          'Change platform-wide admin switches; send at least one. agentReviewRequired: true means no uploaded ' +
          'agent deploys until a system admin approves it, and unreviewed agents stop coming back on restart or ' +
          'wake; false lets users deploy their own uploads as soon as they are built. It is on by default because ' +
          'agent pods still get the platform LiveKit key. ttsPlayback: how agents play synthesized speech unless ' +
          "a deployment sets its own (auto, stream or sentence); null clears it back to the agents' default. It " +
          'applies to agents deployed, restarted or woken afterwards. System admins only.',
        scope: 'mcp:write',
        systemAdminOnly: true,
        input: {
          agentReviewRequired: z
            .boolean()
            .optional()
            .describe('Whether uploaded agents need a system admin\'s approval before they deploy'),
          ttsPlayback: z
            .enum(TTS_PLAYBACK_MODES)
            .nullable()
            .optional()
            .describe('Default TTS playback mode for new deployments; null clears it'),
        },
        annotations: UPDATES,
        // The same order and validation as PUT /admin/platform-settings.
        handler: async (args, { auth }) => {
          const has = (key: string) => Object.prototype.hasOwnProperty.call(args, key);
          if (!has('agentReviewRequired') && !has('ttsPlayback')) {
            throw new BadRequestException('Send at least one of agentReviewRequired, ttsPlayback');
          }
          let view: PlatformSettingsView | undefined;
          if (has('ttsPlayback')) {
            view = await this.platformSettings.setTtsPlayback(args.ttsPlayback, auth.user.userId);
          }
          if (has('agentReviewRequired')) {
            view = await this.platformSettings.setAgentReviewRequired(
              args.agentReviewRequired,
              auth.user.userId,
            );
          }
          return summarize(view!);
        },
      }),
    ];
  }
}
