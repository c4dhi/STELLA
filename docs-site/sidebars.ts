import type {SidebarsConfig} from '@docusaurus/plugin-content-docs';

const sidebars: SidebarsConfig = {
  docsSidebar: [
    {
      type: 'doc',
      id: 'index',
      label: '🏠 Welcome',
    },
    {
      type: 'html',
      value: '<div class="sidebar-section-spacer"></div>',
    },
    {
      type: 'category',
      label: '🚀 Guides',
      collapsed: false,
      items: [
        'guides/getting-started',
        'guides/build-your-own-agent',
        'guides/custom-tools',
        'guides/add-custom-ui',
        'guides/authentication',
        'guides/text-sessions',
        'guides/public-projects',
        'guides/survey-templates',
      ],
    },
    {
      type: 'html',
      value: '<div class="sidebar-section-spacer"></div>',
    },
    {
      type: 'category',
      label: '🏗️ Architecture',
      collapsed: false,
      items: [
        'architecture/overview',
        'architecture/data-flow',
        'architecture/session-lifecycle',
        'architecture/tts-pipeline',
        'architecture/database',
        'architecture/kubernetes-orchestration',
        'architecture/environment-variables',
      ],
    },
    {
      type: 'html',
      value: '<div class="sidebar-section-spacer"></div>',
    },
    {
      type: 'category',
      label: '🤖 Agents',
      collapsed: false,
      items: [
        'agents/overview',
        'agents/personas',
        {
          type: 'category',
          label: '🧠 stella-v2',
          collapsed: true,
          link: {
            type: 'doc',
            id: 'agents/stella-v2/index',
          },
          items: [
            'agents/stella-v2/pipeline-configurator',
            'agents/stella-v2/companion-mode',
            'agents/stella-v2/pipeline-schema',
          ],
        },
        {
          type: 'category',
          label: '🌟 stella-agent',
          collapsed: true,
          link: {
            type: 'doc',
            id: 'agents/stella-agent/index',
          },
          items: [
            'agents/stella-agent/expert-pool-overview',
            'agents/stella-agent/default-experts',
            'agents/stella-agent/configuration',
            'agents/stella-agent/custom-experts',
          ],
        },
        'agents/stella-jev',
        'agents/echo-agent',
        // Deprecated — kept in the sidebar so existing links resolve and the
        // migration guidance stays findable, but last, after what to actually use.
        'agents/stella-light-agent',
      ],
    },
    {
      type: 'html',
      value: '<div class="sidebar-section-spacer"></div>',
    },
    {
      type: 'category',
      label: '📋 Plan Structure',
      collapsed: false,
      items: [
        'plan-structure/index',
        'plan-structure/plan-builder',
        'plan-structure/states',
        'plan-structure/tasks',
        'plan-structure/deliverables',
        'plan-structure/examples',
        'plan-structure/json-schema-reference',
      ],
    },
    {
      type: 'html',
      value: '<div class="sidebar-section-spacer"></div>',
    },
    {
      type: 'category',
      label: '📦 SDK Reference',
      collapsed: false,
      items: [
        'agent-sdk/overview',
        'agent-sdk/getting-started',
        'agent-sdk/base-agent',
        'agent-sdk/message-types',
        'agent-sdk/audio-pipeline',
        'agent-sdk/streaming',
        'agent-sdk/tools',
        'agent-sdk/progress-tracking',
        'agent-sdk/connectors',
        'agent-sdk/agent-manifest',
        'agent-sdk/building-custom-agent',
        'agent-sdk/platform-contract',
        'agent-sdk/prompt-compiler',
        'agent-sdk/typescript-types',
      ],
    },
    {
      type: 'html',
      value: '<div class="sidebar-section-spacer"></div>',
    },
    {
      type: 'category',
      label: '🚢 Deployment',
      collapsed: false,
      items: [
        'deployment/kubernetes',
        'deployment/production',
        'deployment/azure-speech',
        'deployment/message-recording',
        'deployment/production-checklist',
        'deployment/monitoring',
        'deployment/capacity',
        'deployment/agent-validation',
        'deployment/backup-restore',
        'deployment/upgrading',
      ],
    },
    {
      type: 'html',
      value: '<div class="sidebar-section-spacer"></div>',
    },
    {
      type: 'category',
      label: '🔗 Integration',
      collapsed: false,
      items: [
        'integration/livekit',
        'integration/livekit-production',
        'integration/frontend',
      ],
    },
    {
      type: 'html',
      value: '<div class="sidebar-section-spacer"></div>',
    },
    {
      type: 'category',
      label: '🔌 MCP',
      collapsed: false,
      items: ['mcp/index', 'mcp/tools'],
    },
    {
      type: 'html',
      value: '<div class="sidebar-section-spacer"></div>',
    },
    {
      type: 'category',
      label: '🤝 Contributing',
      collapsed: false,
      items: [
        'contributing/index',
        'contributing/development-setup',
        {
          type: 'category',
          label: 'Coding Standards',
          collapsed: true,
          link: {
            type: 'doc',
            id: 'contributing/coding-standards/index',
          },
          items: [
            'contributing/coding-standards/typescript',
            'contributing/coding-standards/python',
            'contributing/coding-standards/react',
            'contributing/coding-standards/git',
            'contributing/coding-standards/testing',
          ],
        },
        'contributing/agent-failure-collection',
        'contributing/pull-request-process',
        'contributing/release-process',
      ],
    },
  ],
};

export default sidebars;
