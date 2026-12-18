import { useState, useEffect, useMemo } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Globe, Lock, Check, Clock, Power } from 'lucide-react'
import CloseWhenEmptySetting from '../shared/CloseWhenEmptySetting'
import ParticipantCodesSetting from '../shared/ParticipantCodesSetting'
import { closesOnTypeChange } from '../../lib/closeWhenEmpty'
import { useThemeStore } from '../../store/themeStore'
import { apiClient } from '../../services/ApiClient'
import EmojiPicker from '../EmojiPicker'
import type { VisualizerType } from '../face/types'
import type {
  AgentType,
  PlanTemplate,
  EnvVarTemplate,
  UpdatePublicConfigDto,
  PublicAgentConfig,
  Project,
  AgentConfiguration,
  TtsCapabilities,
  Persona,
  AvailableConnector,
  SurveyTemplate,
} from '../../lib/api-types'
import { deployNeeds, effectiveMode } from '../../lib/deployNeeds'
import { publicSetupSteps } from '../../lib/publicSetupSteps'
import type { AgentMode } from '../../lib/deployNeeds'
import { settingsSteps } from '../../lib/agentSettings'
import { assignSlots, bindingsFromChoices, initialSelection, unboundRequiredSlots } from '../../lib/connectorBindings'
import ConnectorsStep from '../shared/ConnectorsStep'
import VoiceSelectionStep from '../shared/VoiceSelectionStep'
import WizardProgress from '../shared/WizardProgress'
import { planDeclaredLanguage, showsVoiceStep, languageEnvVars } from '../../lib/sessionLanguage'
import {
  AgentGalleryStep,
  ConfigurationSelectionStep,
  PersonaSelectionStep,
  PlanSelectionStep,
  ModeSelectionStep,
  ActivitySelectionStep,
  VisualizerSelectionStep,
  ExpirationSelectionStep,
  DEFAULT_EXPIRATION_OPTIONS,
  SessionDurationSelectionStep,
} from '../shared'
import WelcomeMessageStep from '../shared/WelcomeMessageStep'
import { WIZARD_MODAL_SIZE, WIZARD_OVERLAY_ALIGN } from '../shared/wizardLayout'
import { choiceCardClass } from '../shared/wizardChoice'
import DeployAgentSettings, { EnvTemplatePicker, useDeploySettings } from '../shared/AgentSettings/DeployAgentSettings'
import PublicLinkDisplay from '../shared/PublicLinkDisplay'

interface ProjectModalProps {
  isOpen: boolean
  onClose: () => void
  project?: Project  // If provided = edit mode, else = create mode
  onProjectCreated?: (projectId: string) => void
  onProjectUpdated?: (project: Project) => void
}

type Step = 'basic' | 'agent' | 'configure' | 'configuration' | 'persona' | 'mode' | 'activities' | 'voice' | 'plan' | 'connectors' | 'envtemplate' | 'envvars' | 'visualizer' | 'duration' | 'message' | 'expiration' | 'complete'
type ProjectType = 'private' | 'public'

// Predefined timeout options for auto-stop
const TIMEOUT_OPTIONS = [
  { value: null, label: 'Disabled', description: 'Agents run until manually stopped' },
  { value: 5, label: '5 minutes', description: 'Quick sessions' },
  { value: 15, label: '15 minutes', description: 'Short breaks' },
  { value: 30, label: '30 minutes', description: 'Standard timeout' },
  { value: 60, label: '1 hour', description: 'Extended sessions' },
] as const

// Step configuration for easy extension (excluding basic which has no number)
const STEPS_CONFIG: { id: Step; number: number; label: string }[] = [
  { id: 'agent', number: 1, label: 'Select Agent' },
  { id: 'configure', number: 2, label: 'Configure' },
  { id: 'configuration', number: 3, label: 'Configuration' },
  { id: 'mode', number: 4, label: 'Mode' },
  { id: 'persona', number: 4, label: 'Persona' },
  { id: 'plan', number: 5, label: 'Plan' },
  { id: 'activities', number: 5, label: 'Activities' },
  { id: 'connectors', number: 7, label: 'Connectors' },
  { id: 'voice', number: 8, label: 'Voice & Language' },
  { id: 'envtemplate', number: 7, label: 'Start From' },
  { id: 'envvars', number: 7, label: 'Agent Settings' },
  { id: 'visualizer', number: 8, label: 'Visualizer' },
  { id: 'duration', number: 9, label: 'Session Duration' },
  { id: 'message', number: 10, label: 'Welcome Message' },
  { id: 'expiration', number: 10, label: 'Expiration' },
]

export default function ProjectModal({
  isOpen,
  onClose,
  project,
  onProjectCreated,
  onProjectUpdated,
}: ProjectModalProps) {
  // Theme
  const { resolvedTheme } = useThemeStore()
  const isDark = resolvedTheme === 'dark'

  // Mode detection
  const isEditMode = !!project

  // Step navigation
  const [step, setStep] = useState<Step>('basic')

  // Basic info
  const [name, setName] = useState('')
  const [projectType, setProjectType] = useState<ProjectType>('private')

  // Auto-stop timeout
  const [agentInactivityTimeout, setAgentInactivityTimeout] = useState<number | null>(5)
  // When everyone has left a session (#162): keep it open unless set otherwise.
  const [closeSessionWhenEmpty, setCloseSessionWhenEmpty] = useState(false)
  // Set once the organiser picks keep/close themselves; until then the choice
  // follows the project type (public closes, private keeps open).
  const [closeChosen, setCloseChosen] = useState(false)
  // Codes participants copy into a survey: off unless asked for.
  const [showParticipantCodes, setShowParticipantCodes] = useState(false)
  const [customTimeout, setCustomTimeout] = useState('')
  const [showCustomInput, setShowCustomInput] = useState(false)

  // Agent selection (AgentGalleryStep manages its own loading/fetching)
  const [selectedAgentType, setSelectedAgentType] = useState<AgentType | null>(null)

  // Agent config
  const [agentName, setAgentName] = useState('')
  const [agentIcon, setAgentIcon] = useState('🤖')

  // Plan selection (PlanSelectionStep manages its own loading/fetching)
  const [planTemplates, setPlanTemplates] = useState<PlanTemplate[]>([])
  const [selectedPlan, setSelectedPlan] = useState<PlanTemplate | null>(null)
  // Companion mode (#207): the agent talks freely and offers these plans as activities.
  const [mode, setMode] = useState<AgentMode>('plan')
  const [activityPlanIds, setActivityPlanIds] = useState<string[]>([])
  const [selectedConfiguration, setSelectedConfiguration] = useState<AgentConfiguration | null>(null)
  // Persona (agent identity). Null = the system default, resolved server-side.
  const [selectedPersona, setSelectedPersona] = useState<Persona | null>(null)
  const [personaPickedByUser, setPersonaPickedByUser] = useState(false)
  const [personas, setPersonas] = useState<Persona[]>([])

  // The picked agent's env var templates (#892): with any, the wizard first asks where the settings start from.
  const [envVarTemplates, setEnvVarTemplates] = useState<EnvVarTemplate[]>([])
  const [isLoadingEnvVars, setIsLoadingEnvVars] = useState(false)

  // Voice/language for the agent every participant gets. '' = provider default
  // voice / Auto language. Persisted into publicAgentConfig.envVars, the same
  // keys a normal deployment writes, so the spawn path needs no special case.
  const [ttsCapabilities, setTtsCapabilities] = useState<TtsCapabilities | null>(null)
  const [isLoadingTtsCaps, setIsLoadingTtsCaps] = useState(false)
  const [ttsVoice, setTtsVoice] = useState('')
  const [ttsLanguage, setTtsLanguage] = useState('')

  // Visualizer
  const [visualizerType, setVisualizerType] = useState<VisualizerType | undefined>(undefined)
  const [visualizerLocked, setVisualizerLocked] = useState(false)

  // Expiration
  const [expiresInHours, setExpiresInHours] = useState<number | undefined>(undefined)

  // Max session duration (seconds); null = no limit (default)
  const [maxSessionDurationSeconds, setMaxSessionDurationSeconds] = useState<number | null>(null)
  const [welcomeMessage, setWelcomeMessage] = useState('')
  // Optional survey around the session for a new public project (#1185).
  const [surveyTemplateId, setSurveyTemplateId] = useState('')
  const [surveyTemplates, setSurveyTemplates] = useState<SurveyTemplate[]>([])
  const [surveyError, setSurveyError] = useState<string | null>(null)
  useEffect(() => {
    if (!isOpen || project) return
    let alive = true
    apiClient
      .listSurveyTemplates()
      .then((list) => alive && setSurveyTemplates(list.filter((t) => ['owner', 'edit', 'use'].includes(t.myRole))))
      .catch(() => {
        // No templates to offer; the project works without a survey.
      })
    return () => {
      alive = false
    }
  }, [isOpen, project])

  // Submission
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Created project result
  const [publicLink, setPublicLink] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  // What this agent needs, as the server resolved it from its agent.yaml.
  // Every mode it declares is offered, as in the deploy dialog (#207).
  const needs = useMemo(() => deployNeeds(selectedAgentType), [selectedAgentType])
  const runsPlans = needs.modes.length > 0
  // An agent that runs only one mode is not asked; it simply runs in it.
  const runMode = effectiveMode(needs, mode)

  const requirements = selectedAgentType?.requirements

  // Connectors. The project does not exist yet while this wizard runs, so
  // nothing is shared with it: the owner's own connectors are offered. Public
  // agents are deployed as the owner, so those are the ones they can use.
  const connectorSlots = useMemo(() => requirements?.connectors ?? [], [requirements])
  const [ownConnectors, setOwnConnectors] = useState<AvailableConnector[]>([])
  const [connectorsLoading, setConnectorsLoading] = useState(false)
  const [connectorsError, setConnectorsError] = useState<string | null>(null)
  // Ticked connectors, in ticking order; the agent's slots are filled from them.
  const [selectedConnectors, setSelectedConnectors] = useState<string[]>([])
  useEffect(() => {
    setSelectedConnectors(initialSelection(connectorSlots, ownConnectors))
  }, [connectorSlots, ownConnectors])
  const slotChoices = useMemo(
    () => assignSlots(connectorSlots, ownConnectors, selectedConnectors),
    [connectorSlots, ownConnectors, selectedConnectors],
  )

  // The language the selected plan declares, if it declares one. A plan written
  // in German is German wherever it is deployed, so it — not the operator —
  // decides the session language, and the picker is skipped.
  const planLanguage = runMode === 'companion' ? '' : planDeclaredLanguage(selectedPlan)

  const supportsVoiceSelection = useMemo(
    () => showsVoiceStep(ttsCapabilities, planLanguage),
    [ttsCapabilities, planLanguage],
  )

  // The settings draft outlives both settings screens, as in the deploy dialog (#892).
  const settingsDraft = useDeploySettings(
    selectedAgentType?.requirements?.env,
    // The voice step decides these when it is shown.
    supportsVoiceSelection ? ['TTS_VOICE', 'TTS_LANGUAGE', 'STELLA_LANGUAGE'] : [],
  )
  const selectedAgentTypeId = selectedAgentType?.id
  useEffect(() => {
    setEnvVarTemplates([])
    settingsDraft.clear()
    if (!selectedAgentTypeId) return
    let cancelled = false
    setIsLoadingEnvVars(true)
    apiClient.listEnvVarTemplates(selectedAgentTypeId)
      .then((list) => !cancelled && setEnvVarTemplates(list))
      .catch((err) => console.error('Failed to fetch env var templates:', err))
      .finally(() => !cancelled && setIsLoadingEnvVars(false))
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAgentTypeId, isOpen])

  // Dynamic steps for public project (excluding basic)
  const publicSteps = useMemo((): Step[] => [
    ...publicSetupSteps(needs, runMode, {
      configurator: !!selectedAgentType?.pipelineSchema,
      voice: supportsVoiceSelection,
    }),
    ...settingsSteps(isLoadingEnvVars, envVarTemplates.length),
    'visualizer', 'duration', 'message', 'expiration',
  ], [needs, runMode, selectedAgentType?.pipelineSchema, supportsVoiceSelection, isLoadingEnvVars, envVarTemplates.length])

  // Start From drops out of the steps when the templates finish loading and
  // there are none (or the fetch failed). Move on to the settings rather than
  // leave the wizard on a step it no longer has.
  useEffect(() => {
    if (step === 'envtemplate' && !publicSteps.includes('envtemplate')) setStep('envvars')
  }, [step, publicSteps])

  // Get visible step configs (filtered based on requirements)
  const visibleStepConfigs = useMemo(() => {
    return STEPS_CONFIG.filter(s => publicSteps.includes(s.id)).map((s, idx) => ({ ...s, number: idx + 1 }))
  }, [publicSteps])

  const getStepNumber = (s: Step): number => {
    const config = visibleStepConfigs.find(c => c.id === s)
    return config?.number ?? 0
  }

  const getTotalSteps = () => visibleStepConfigs.length

  const pickProjectType = (type: ProjectType) => {
    setProjectType(type)
    setCloseSessionWhenEmpty((current) => closesOnTypeChange(type, current, closeChosen))
  }

  const isPublicWizard = !isEditMode && projectType === 'public' && step !== 'basic'

  // Reset state when modal opens
  useEffect(() => {
    if (isOpen) {
      setStep('basic')
      setError(null)
      setPublicLink(null)
      setCopied(false)

      // Fetch TTS capabilities so the voice step (and its place in the wizard)
      // reflects what the active provider can actually produce. Failures are
      // non-fatal: the step is simply omitted.
      setIsLoadingTtsCaps(true)
      apiClient.getTtsCapabilities()
        .then(setTtsCapabilities)
        .catch((err) => {
          console.error('Failed to fetch TTS capabilities:', err)
          setTtsCapabilities(null)
        })
        .finally(() => setIsLoadingTtsCaps(false))

      // The owner's own connectors, for the public agent's Connectors step.
      setOwnConnectors([])
      setConnectorsError(null)
      if (!project) {
        setConnectorsLoading(true)
        apiClient.listConnectors()
          .then((list) =>
            setOwnConnectors(
              list.map((c) => ({
                id: c.id,
                name: c.name,
                icon: c.icon,
                description: c.description,
                handle: c.handle,
                kind: c.kind,
                url: c.url,
                status: c.status,
                tools: c.tools,
                owned: true,
                ownerName: null,
              })),
            ),
          )
          .catch((err) => setConnectorsError(err instanceof Error ? err.message : String(err)))
          .finally(() => setConnectorsLoading(false))
      }

      if (project) {
        // Edit mode - load project values
        setName(project.name)
        const timeout = project.agentInactivityTimeoutMinutes ?? null
        setAgentInactivityTimeout(timeout)
        setCloseSessionWhenEmpty(project.closeSessionWhenEmpty ?? false)
        setShowParticipantCodes(project.showParticipantCodes ?? false)

        // Check if current timeout is a custom value
        const isPreset = TIMEOUT_OPTIONS.some(opt => opt.value === timeout)
        setShowCustomInput(!isPreset && timeout !== null)
        if (!isPreset && timeout !== null) {
          setCustomTimeout(timeout.toString())
        } else {
          setCustomTimeout('')
        }
      } else {
        // Create mode - reset to defaults
        setName('')
        setProjectType('private')
        setAgentInactivityTimeout(5)
        setCloseSessionWhenEmpty(false)
        setShowParticipantCodes(false)
        setCloseChosen(false)
        setCustomTimeout('')
        setShowCustomInput(false)
        setSelectedAgentType(null)
        setAgentName('')
        setAgentIcon('🤖')
        setSelectedPlan(null)
        setMode('plan')
        setActivityPlanIds([])
        setSelectedConfiguration(null)
        // Not reset when the agent type changes, unlike the configuration: a
        // persona is deliberately agent-type independent (#467).
        setSelectedPersona(null)
        setPersonaPickedByUser(false)
        setTtsVoice('')
        setTtsLanguage('')
        setVisualizerType(undefined)
        setVisualizerLocked(false)
        setExpiresInHours(undefined)
        setMaxSessionDurationSeconds(null)
        setWelcomeMessage('')
        setSurveyTemplateId('')
        setSurveyError(null)
      }
    }
  }, [isOpen, project])

  // Update agent name/icon when agent type is selected
  useEffect(() => {
    if (selectedAgentType) {
      setAgentName(selectedAgentType.name)
      setAgentIcon(selectedAgentType.icon || '🤖')
      // Configurations are agent-type specific, reset on agent switch.
      setSelectedConfiguration(null)
    }
  }, [selectedAgentType])

  const handleClose = () => {
    if (!isSubmitting) {
      onClose()
    }
  }

  const handleBack = () => {
    if (step === 'basic') return

    const currentIndex = publicSteps.indexOf(step as any)
    if (currentIndex === 0) {
      setStep('basic')
    } else if (currentIndex > 0) {
      setStep(publicSteps[currentIndex - 1])
    }
  }

  const handleTimeoutChange = (value: number | null) => {
    setAgentInactivityTimeout(value)
    setShowCustomInput(false)
    setCustomTimeout('')
  }

  const handleCustomTimeoutChange = (value: string) => {
    setCustomTimeout(value)
    const num = parseInt(value, 10)
    if (!isNaN(num) && num >= 1 && num <= 1440) {
      setAgentInactivityTimeout(num)
    }
  }

  const handleContinue = () => {
    if (step === 'basic') {
      if (isEditMode || projectType === 'private') {
        handleSubmit()
      } else {
        setStep('agent')
      }
      return
    }

    const currentIndex = publicSteps.indexOf(step as any)
    if (currentIndex < publicSteps.length - 1) {
      setStep(publicSteps[currentIndex + 1])
    } else {
      handleSubmit()
    }
  }

  const canProceed = useMemo(() => {
    switch (step) {
      case 'basic':
        if (isEditMode) {
          // In edit mode, check if there are changes
          const hasChanges =
            name !== project?.name ||
            agentInactivityTimeout !== (project?.agentInactivityTimeoutMinutes ?? null) ||
            closeSessionWhenEmpty !== (project?.closeSessionWhenEmpty ?? false) ||
            showParticipantCodes !== (project?.showParticipantCodes ?? false)
          return name.trim().length > 0 && name.length <= 255 && hasChanges
        }
        return name.trim().length > 0 && name.length <= 255
      case 'agent':
        return selectedAgentType !== null
      case 'configure':
        return agentName.trim().length > 0
      case 'plan':
        return selectedPlan !== null || !needs.planRequired
      case 'mode':
      case 'activities':
        return true
      case 'connectors':
        return unboundRequiredSlots(connectorSlots, slotChoices).length === 0
      case 'configuration':
        return selectedConfiguration !== null
      case 'persona':
        // Optional: skipping means the system default, which is what every
        // public project got before this step existed.
        return true
      case 'envtemplate':
        // Required keys block only the settings screen (#892).
        return !isLoadingEnvVars
      case 'envvars':
        // Every required key is provided and every setting fits.
        return settingsDraft.state.ready
      case 'voice':
        // Both choices are optional — Auto / provider default is a valid answer.
        return true
      case 'visualizer':
        return true
      case 'duration':
        return true
      case 'message':
        // Optional; the textarea already caps it at the DTO's 500.
        return true
      case 'expiration':
        return true
      default:
        return false
    }
  }, [step, name, selectedAgentType, agentName, selectedPlan, selectedConfiguration, isLoadingEnvVars, settingsDraft.state.ready, isEditMode, project, agentInactivityTimeout, closeSessionWhenEmpty, showParticipantCodes, needs, connectorSlots, slotChoices, ownConnectors])

  const handleSubmit = async () => {
    if (!name.trim()) {
      setError('Project name is required')
      return
    }

    // Validate custom timeout if shown
    if (showCustomInput) {
      const num = parseInt(customTimeout, 10)
      if (isNaN(num) || num < 1 || num > 1440) {
        setError('Custom timeout must be between 1 and 1440 minutes')
        return
      }
    }

    setIsSubmitting(true)
    setError(null)

    try {
      if (isEditMode && project) {
        // Edit mode - update existing project
        const updatedProject = await apiClient.updateProject(project.id, {
          name: name !== project.name ? name : undefined,
          agentInactivityTimeoutMinutes: agentInactivityTimeout,
          closeSessionWhenEmpty,
          showParticipantCodes,
        })
        onProjectUpdated?.(updatedProject)
        onClose()
      } else {
        // Create mode - create new project
        const newProject = await apiClient.createProject({
          name,
          agentInactivityTimeoutMinutes: agentInactivityTimeout,
          closeSessionWhenEmpty,
          showParticipantCodes,
        })

        // If public, update the public config
        if (projectType === 'public' && selectedAgentType) {
          const agentConfig: PublicAgentConfig = {
            name: agentName,
            icon: agentIcon,
          }

          if (runsPlans && runMode === 'companion') {
            // Stored by id; each spawn snapshots them, as a normal deploy does.
            agentConfig.mode = 'companion'
            agentConfig.availablePlanIds = activityPlanIds
          } else if (selectedPlan && runsPlans) {
            agentConfig.plan = selectedPlan.content as unknown as Record<string, unknown>
          }

          const bindings = bindingsFromChoices(connectorSlots, slotChoices, selectedConnectors)
          if (bindings.length > 0) agentConfig.connectorBindings = bindings

          if (selectedConfiguration) {
            // Preferred: store the ID so the spawn resolves a type/version-checked,
            // defaults-merged config. Keep the inline snapshot as a fallback.
            agentConfig.agentConfigurationId = selectedConfiguration.id
            agentConfig.pipelineConfig = selectedConfiguration.configuration as unknown as Record<string, unknown>
          }

          if (selectedPersona && needs.persona) {
            agentConfig.personaId = selectedPersona.id
          }

          if (settingsDraft.state.templateId) {
            agentConfig.envVarTemplateId = settingsDraft.state.templateId
          }

          // Include manual env vars / overrides for public deployment.
          // Skip masked placeholders coming from template preview.
          const filteredEnvVars: Record<string, string> = {}
          for (const [key, value] of Object.entries(settingsDraft.state.envVars)) {
            if (value && value !== '••••••••' && value.trim() !== '') {
              filteredEnvVars[key] = value
            }
          }
          // Voice/language ride in as the env vars the agent SDK already reads,
          // exactly as DeployAgentModal writes them. STELLA_LANGUAGE pins the
          // conversation (STT + reply + voice); TTS_LANGUAGE makes the first
          // synthesis correct before any turn has resolved. Empty = Auto, so we
          // omit rather than pinning a value.
          if (ttsVoice) {
            filteredEnvVars['TTS_VOICE'] = ttsVoice
          }
          Object.assign(filteredEnvVars, languageEnvVars(ttsLanguage, planLanguage))
          if (Object.keys(filteredEnvVars).length > 0) {
            agentConfig.envVars = filteredEnvVars
          }

          const publicConfig: UpdatePublicConfigDto = {
            isPublic: true,
            agentTypeId: selectedAgentType.id,
            agentConfig,
            visualizerType: visualizerType || undefined,
            visualizerLocked,
            expiresAt: expiresInHours
              ? new Date(Date.now() + expiresInHours * 60 * 60 * 1000).toISOString()
              : undefined,
            enabled: true,
            maxSessionDurationSeconds,
            welcomeMessage: welcomeMessage.trim() || undefined,
          }

          await apiClient.updateProjectPublicConfig(newProject.id, publicConfig)

          // The survey copy is added last: the project and its link exist
          // either way, and a failure here is said, not retried by a resubmit.
          if (surveyTemplateId) {
            try {
              await apiClient.useSurveyTemplateInProject(newProject.id, surveyTemplateId)
            } catch (err) {
              const m = (err as { message?: unknown } | null)?.message
              setSurveyError(
                `The project was created, but the survey could not be added${typeof m === 'string' && m ? `: ${m}` : ''}. Add it from "Invite Participants".`,
              )
            }
          }

          // Get the public link
          const linkResponse = await apiClient.getProjectPublicLink(newProject.id)
          setPublicLink(linkResponse.publicLink)
          setStep('complete')
          onProjectCreated?.(newProject.id)
        } else {
          // Private project - just close
          onProjectCreated?.(newProject.id)
          onClose()
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : isEditMode ? 'Failed to update project' : 'Failed to create project')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleCopyLink = async () => {
    if (publicLink) {
      try {
        await navigator.clipboard.writeText(publicLink)
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
      } catch (err) {
        console.error('Failed to copy link:', err)
      }
    }
  }

  const getStepTitle = (): string => {
    if (isEditMode) return 'Project Settings'
    switch (step) {
      case 'basic': return 'Create Project'
      case 'agent': return 'Select Agent'
      case 'configure': return 'Configure Agent'
      case 'configuration': return 'Pipeline Configuration'
      case 'voice': return 'Voice & Language'
      case 'mode': return 'How should it run?'
      case 'activities': return 'Available Activities'
      case 'plan': return 'Select Plan'
      case 'connectors': return 'Connectors'
      case 'envtemplate': return 'Start From'
      case 'envvars': return 'Agent Settings'
      case 'visualizer': return 'Choose Visualizer'
      case 'duration': return 'Session Duration'
      case 'message': return 'Welcome Message'
      case 'expiration': return 'Set Expiration'
      case 'complete': return 'Project Created'
      default: return ''
    }
  }

  const getStepDescription = (): string => {
    if (isEditMode) return 'Configure project behavior'
    switch (step) {
      case 'basic': return 'Start a new project to organize your sessions'
      case 'agent': return 'Choose the agent that will be deployed for each participant'
      case 'configure': return 'Customize the agent appearance and settings'
      case 'voice': return 'Choose the voice and language every participant\'s agent uses'
      case 'mode': return 'Follow one plan from the start, or talk freely and run activities on request'
      case 'activities': return 'Plans the companion can offer when a participant asks what they can do'
      case 'plan': return 'Select a conversation plan for this agent'
      case 'connectors': return 'Outside tools every participant\'s agent may use, with your credentials'
      case 'envtemplate': return `Start from ${selectedAgentType?.name || 'the agent'}'s defaults or one of your saved templates`
      case 'envvars': return `Settings ${selectedAgentType?.name || 'the agent'} declares, plus any custom variables`
      case 'visualizer': return 'Set a default visualizer for participants'
      case 'duration': return 'Optionally cap how long each session runs after the agent starts speaking'
      case 'message': return 'Optionally show every participant a message before their session starts'
      case 'expiration': return 'Set how long the public link remains valid'
      case 'complete': return 'Share this link with participants'
      default: return ''
    }
  }

  // Determine modal size. WIZARD_MODAL_SIZE is only a height cap (#146), not a fixed
  // height, so the complete step already sizes to its own short content without having
  // to escape it — escaping would narrow the box and move its top edge on the last step,
  // which #146 exists to prevent between steps.
  const isWizardSized = isPublicWizard || step === 'complete'
  const modalSizeClass = isWizardSized ? WIZARD_MODAL_SIZE : 'max-w-lg max-h-[calc(100dvh-2rem)]'
  // Centering a dialog whose height follows its step would move its top edge,
  // and with it the header and step bar, as steps differ in height. The
  // plain dialog doesn't resize per step, so it stays centered as before.
  const overlayAlignClass = isWizardSized ? WIZARD_OVERLAY_ALIGN : 'items-center'

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className={`fixed inset-0 z-[100] flex justify-center p-4 ${overlayAlignClass} bg-black/20 backdrop-blur-sm`}
          onClick={handleClose}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
            layout
            className={`
              backdrop-blur-xl rounded-[20px] w-full ${modalSizeClass} overflow-hidden
              flex flex-col
              ${isDark
                ? 'bg-zinc-800 border border-zinc-700 shadow-[0_8px_40px_rgba(0,0,0,0.5)]'
                : 'bg-white border border-neutral-200 shadow-[0_1px_40px_rgba(0,0,0,0.12)]'
              }
            `}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            {step !== 'complete' && (
              <div className={`shrink-0 px-6 pt-6 pb-4 ${isPublicWizard ? `border-b ${isDark ? 'border-zinc-700' : 'border-neutral-200'}` : ''}`}>
                <div className="relative">
                  <button
                    onClick={handleClose}
                    disabled={isSubmitting}
                    className={`
                      absolute -top-1 -right-1 p-2 rounded-lg transition-all duration-200
                      disabled:opacity-60 disabled:cursor-not-allowed
                      ${isDark
                        ? 'text-zinc-400 hover:text-zinc-200 hover:bg-white/10'
                        : 'text-neutral-400 hover:text-neutral-600 hover:bg-neutral-100'
                      }
                    `}
                    title="Close"
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <path d="M18 6L6 18M6 6l12 12" />
                    </svg>
                  </button>

                  {isPublicWizard && (
                    <WizardProgress current={getStepNumber(step)} total={getTotalSteps()} isDark={isDark} />
                  )}

                  <h2 className={`text-2xl font-light tracking-wide ${isDark ? 'text-zinc-100' : 'text-neutral-900'}`}>
                    {getStepTitle()}
                  </h2>
                  <p className={`text-sm font-light mt-1 ${isDark ? 'text-zinc-400' : 'text-neutral-500'}`}>
                    {getStepDescription()}
                  </p>
                </div>
              </div>
            )}

            {/* Content: the only part that scrolls, so the footer stays on screen */}
            <div className="flex-1 min-h-0 overflow-y-auto">
            <AnimatePresence mode="wait">
              {/* Basic Step */}
              {step === 'basic' && (
                <motion.div
                  key="basic"
                  initial={{ opacity: 0, x: -20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.2 }}
                  className="p-6 space-y-6"
                >
                  {/* Project Name */}
                  <div>
                    <label className={`block text-xs font-medium uppercase tracking-wider mb-2 ${
                      isDark ? 'text-zinc-400' : 'text-neutral-500'
                    }`}>
                      Project Name
                    </label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      autoFocus
                      required
                      maxLength={255}
                      disabled={isSubmitting}
                      className={`
                        w-full px-4 py-3 rounded-xl text-sm font-light
                        focus:outline-none transition-all duration-200
                        disabled:opacity-60 disabled:cursor-not-allowed
                        ${isDark
                          ? 'bg-zinc-700/50 border border-zinc-600 text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500'
                          : 'bg-neutral-50/50 border border-neutral-200/60 text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-400/60 focus:bg-white'
                        }
                      `}
                      placeholder="Enter project name"
                    />
                    <div className={`mt-2 text-xs font-light text-right ${isDark ? 'text-zinc-500' : 'text-neutral-500'}`}>
                      {name.length}/255
                    </div>
                  </div>

                  {/* Project Type Selection - Only in create mode */}
                  {!isEditMode && (
                    <div>
                      <label className={`block text-xs font-medium uppercase tracking-wider mb-3 ${
                        isDark ? 'text-zinc-400' : 'text-neutral-500'
                      }`}>
                        Project Type
                      </label>
                      <div className="grid grid-cols-2 gap-3">
                        {/* Private Option */}
                        <button
                          onClick={() => pickProjectType('private')}
                          disabled={isSubmitting}
                          className={`
                            relative p-4 rounded-xl text-left transition-all duration-200
                            disabled:opacity-60 disabled:cursor-not-allowed
                            ${choiceCardClass(projectType === 'private', isDark)}
                          `}
                        >
                          <div className="flex items-start gap-3">
                            <div className={`
                              w-10 h-10 rounded-xl flex items-center justify-center
                              ${projectType === 'private'
                                ? isDark ? 'bg-violet-500 text-white' : 'bg-neutral-900 text-white'
                                : isDark ? 'bg-zinc-600 text-zinc-300' : 'bg-neutral-100 text-neutral-500'
                              }
                            `}>
                              <Lock className="w-5 h-5" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <h3 className={`text-sm font-medium ${isDark ? 'text-zinc-100' : 'text-neutral-900'}`}>
                                Private
                              </h3>
                              <p className={`text-xs mt-0.5 ${isDark ? 'text-zinc-400' : 'text-neutral-500'}`}>
                                Manual session setup
                              </p>
                            </div>
                          </div>
                        </button>

                        {/* Public Option */}
                        <button
                          onClick={() => pickProjectType('public')}
                          disabled={isSubmitting}
                          className={`
                            relative p-4 rounded-xl text-left transition-all duration-200
                            disabled:opacity-60 disabled:cursor-not-allowed
                            ${choiceCardClass(projectType === 'public', isDark)}
                          `}
                        >
                          <div className="flex items-start gap-3">
                            <div className={`
                              w-10 h-10 rounded-xl flex items-center justify-center
                              ${projectType === 'public'
                                ? isDark ? 'bg-violet-500 text-white' : 'bg-neutral-900 text-white'
                                : isDark ? 'bg-zinc-600 text-zinc-300' : 'bg-neutral-100 text-neutral-500'
                              }
                            `}>
                              <Globe className="w-5 h-5" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <h3 className={`text-sm font-medium ${isDark ? 'text-zinc-100' : 'text-neutral-900'}`}>
                                Public
                              </h3>
                              <p className={`text-xs mt-0.5 ${isDark ? 'text-zinc-400' : 'text-neutral-500'}`}>
                                Shareable link access
                              </p>
                            </div>
                          </div>
                        </button>
                      </div>

                      {/* Description based on selection */}
                      <p className={`mt-3 text-xs ${isDark ? 'text-zinc-500' : 'text-neutral-500'}`}>
                        {projectType === 'private'
                          ? 'You manually create sessions and invite participants one by one.'
                          : 'Anyone with the link can start their own session with a pre-configured agent.'}
                      </p>
                    </div>
                  )}

                  {/* Agent Auto-Stop */}
                  <div>
                    <div className="flex items-center gap-2 mb-3">
                      <Clock className={`w-4 h-4 ${isDark ? 'text-zinc-400' : 'text-neutral-500'}`} />
                      <label className={`text-xs font-medium uppercase tracking-wider ${
                        isDark ? 'text-zinc-400' : 'text-neutral-500'
                      }`}>
                        Agent Auto-Stop
                      </label>
                    </div>

                    <p className={`text-sm mb-4 ${isDark ? 'text-zinc-400' : 'text-neutral-500'}`}>
                      Automatically stop agents when no users are present
                    </p>

                    <div className="grid grid-cols-2 gap-2">
                      {TIMEOUT_OPTIONS.map((option) => (
                        <button
                          key={option.value ?? 'disabled'}
                          onClick={() => handleTimeoutChange(option.value)}
                          disabled={isSubmitting}
                          className={`
                            p-3 rounded-xl text-left transition-all duration-200
                            disabled:opacity-60 disabled:cursor-not-allowed
                            ${choiceCardClass(agentInactivityTimeout === option.value && !showCustomInput, isDark)}
                          `}
                        >
                          <div className="flex items-center gap-2">
                            {option.value === null ? (
                              <Power className={`w-4 h-4 ${
                                agentInactivityTimeout === null && !showCustomInput
                                  ? isDark ? 'text-violet-400' : 'text-neutral-900'
                                  : isDark ? 'text-zinc-400' : 'text-neutral-500'
                              }`} />
                            ) : (
                              <Clock className={`w-4 h-4 ${
                                agentInactivityTimeout === option.value && !showCustomInput
                                  ? isDark ? 'text-violet-400' : 'text-neutral-900'
                                  : isDark ? 'text-zinc-400' : 'text-neutral-500'
                              }`} />
                            )}
                            <span className={`text-sm font-medium ${
                              isDark ? 'text-zinc-100' : 'text-neutral-900'
                            }`}>
                              {option.label}
                            </span>
                          </div>
                          <p className={`text-xs mt-1 ${isDark ? 'text-zinc-500' : 'text-neutral-500'}`}>
                            {option.description}
                          </p>
                        </button>
                      ))}

                      {/* Custom option */}
                      <button
                        onClick={() => setShowCustomInput(true)}
                        disabled={isSubmitting}
                        className={`
                          p-3 rounded-xl text-left transition-all duration-200 col-span-2
                          disabled:opacity-60 disabled:cursor-not-allowed
                          ${choiceCardClass(showCustomInput, isDark)}
                        `}
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <Clock className={`w-4 h-4 ${
                              showCustomInput
                                ? isDark ? 'text-violet-400' : 'text-neutral-900'
                                : isDark ? 'text-zinc-400' : 'text-neutral-500'
                            }`} />
                            <span className={`text-sm font-medium ${
                              isDark ? 'text-zinc-100' : 'text-neutral-900'
                            }`}>
                              Custom
                            </span>
                          </div>
                          {showCustomInput && (
                            <div className="flex items-center gap-2">
                              <input
                                type="number"
                                value={customTimeout}
                                onChange={(e) => handleCustomTimeoutChange(e.target.value)}
                                onClick={(e) => e.stopPropagation()}
                                min={1}
                                max={1440}
                                disabled={isSubmitting}
                                className={`
                                  w-20 px-2 py-1 rounded-lg text-sm text-center
                                  focus:outline-none
                                  ${isDark
                                    ? 'bg-zinc-600 border border-zinc-500 text-zinc-100'
                                    : 'bg-white border border-neutral-300 text-neutral-900'
                                  }
                                `}
                                placeholder="min"
                              />
                              <span className={`text-sm ${isDark ? 'text-zinc-400' : 'text-neutral-500'}`}>
                                minutes
                              </span>
                            </div>
                          )}
                        </div>
                        {!showCustomInput && (
                          <p className={`text-xs mt-1 ${isDark ? 'text-zinc-500' : 'text-neutral-500'}`}>
                            Set a custom timeout (1-1440 min)
                          </p>
                        )}
                      </button>
                    </div>

                    {/* Info note */}
                    <div className={`mt-4 p-3 rounded-xl ${
                      isDark ? 'bg-zinc-700/30' : 'bg-neutral-50'
                    }`}>
                      <p className={`text-xs ${isDark ? 'text-zinc-400' : 'text-neutral-600'}`}>
                        When enabled, agents will automatically stop after the timeout period when all users leave the session.
                        Agents will automatically restart when a user rejoins.
                      </p>
                    </div>
                  </div>

                  {/* When everyone has left (#162) */}
                  <CloseWhenEmptySetting
                    closes={closeSessionWhenEmpty}
                    onChange={(closes) => { setCloseSessionWhenEmpty(closes); setCloseChosen(true) }}
                    disabled={isSubmitting}
                    isDark={isDark}
                  />

                  <ParticipantCodesSetting
                    shows={showParticipantCodes}
                    onChange={setShowParticipantCodes}
                    disabled={isSubmitting}
                    isDark={isDark}
                  />
                </motion.div>
              )}

              {/* Agent Selection Step */}
              {step === 'agent' && (
                <motion.div
                  key="agent"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.2 }}
                  className="p-6"
                >
                  <AgentGalleryStep
                    selectedAgentType={selectedAgentType}
                    onSelectAgentType={setSelectedAgentType}
                    projectId={project?.id ?? null}
                  />
                </motion.div>
              )}

              {/* Configure Step - matching DeployAgentModal layout */}
              {step === 'configure' && (
                <motion.div
                  key="configure"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.2 }}
                  className="p-6 space-y-4"
                >
                  {/* Selected Agent Type info banner */}
                  {selectedAgentType && (
                    <div className={`
                      flex items-center gap-3 p-3 rounded-xl
                      ${isDark ? 'bg-zinc-700/50' : 'bg-neutral-50'}
                    `}>
                      <div className={`
                        w-10 h-10 rounded-lg flex items-center justify-center text-xl
                        ${isDark ? 'bg-zinc-600' : 'bg-white border border-neutral-200'}
                      `}>
                        {selectedAgentType.icon || '🤖'}
                      </div>
                      <div>
                        <div className={`text-sm font-medium ${isDark ? 'text-zinc-100' : 'text-neutral-900'}`}>
                          {selectedAgentType.name}
                        </div>
                        <div className={`text-xs ${isDark ? 'text-zinc-400' : 'text-neutral-500'}`}>
                          {selectedAgentType.description}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Icon & Name Row - matching DeployAgentModal layout */}
                  <div className="flex gap-3">
                    {/* Icon Picker */}
                    <div>
                      <label className={`block text-xs font-light tracking-wider uppercase mb-2 ${isDark ? 'text-zinc-400' : 'text-neutral-600'}`}>
                        Icon
                      </label>
                      <EmojiPicker value={agentIcon} onChange={setAgentIcon} />
                    </div>

                    {/* Name */}
                    <div className="flex-1">
                      <label className={`block text-xs font-light tracking-wider uppercase mb-2 ${isDark ? 'text-zinc-400' : 'text-neutral-600'}`}>
                        Agent Name
                      </label>
                      <input
                        type="text"
                        value={agentName}
                        onChange={(e) => setAgentName(e.target.value)}
                        required
                        maxLength={255}
                        autoFocus
                        className={`
                          w-full px-4 py-3 rounded-xl text-sm font-light
                          focus:outline-none transition-all duration-200
                          ${isDark
                            ? 'bg-zinc-800 border border-zinc-700 text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-600'
                            : 'bg-neutral-50/50 border border-neutral-200/60 text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-400/60 focus:bg-white'
                          }
                        `}
                        placeholder="e.g., Memory Coach"
                      />
                    </div>
                  </div>

                  {error && (
                    <motion.div
                      initial={{ opacity: 0, y: -10 }}
                      animate={{ opacity: 1, y: 0 }}
                      className={`p-3 rounded-lg text-xs font-light ${isDark
                        ? 'bg-red-500/10 border border-red-500/20 text-red-400'
                        : 'bg-red-50/80 border border-red-200/60 text-red-600'
                        }`}
                    >
                      {error}
                    </motion.div>
                  )}
                </motion.div>
              )}

              {/* Configuration Step */}
              {step === 'configuration' && selectedAgentType?.pipelineSchema && (
                <motion.div
                  key="configuration"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.2 }}
                  className="p-6"
                >
                  <ConfigurationSelectionStep
                    agentTypeId={selectedAgentType.id}
                    pipelineSchema={selectedAgentType.pipelineSchema}
                    runtimeVariables={selectedAgentType.runtimeVariables}
                    expertDefaults={selectedAgentType.expertDefaults}
                    capabilities={selectedAgentType.capabilities}
                    selectedConfiguration={selectedConfiguration}
                    onSelectConfiguration={setSelectedConfiguration}
                  />
                </motion.div>
              )}

              {/* Persona Step */}
              {step === 'persona' && (
                <motion.div
                  key="persona"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.2 }}
                  className="p-6"
                >
                  <PersonaSelectionStep
                    selectedPersona={selectedPersona}
                    pickedByUser={personaPickedByUser}
                    onSelectPersona={(persona, pickedByUser) => {
                      setSelectedPersona(persona)
                      setPersonaPickedByUser(pickedByUser)
                    }}
                    personas={personas}
                    onPersonasChange={setPersonas}
                    mode={runsPlans ? runMode : undefined}
                  />
                </motion.div>
              )}

              {/* Mode Step */}
              {step === 'mode' && (
                <motion.div
                  key="mode"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.2 }}
                  className="p-6"
                >
                  <ModeSelectionStep mode={mode} onSelectMode={setMode} />
                </motion.div>
              )}

              {/* Activities Step (companion mode) */}
              {step === 'activities' && (
                <motion.div
                  key="activities"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.2 }}
                  className="p-6"
                >
                  <ActivitySelectionStep
                    selectedPlanIds={activityPlanIds}
                    onChange={setActivityPlanIds}
                  />
                </motion.div>
              )}

              {/* Voice & Language Step */}
              {step === 'voice' && (
                <motion.div
                  key="voice"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.2 }}
                  className="p-6"
                >
                  <VoiceSelectionStep
                    capabilities={ttsCapabilities}
                    loading={isLoadingTtsCaps}
                    voice={ttsVoice}
                    language={ttsLanguage}
                    planLanguage={planLanguage}
                    onVoiceChange={setTtsVoice}
                    onLanguageChange={setTtsLanguage}
                  />
                </motion.div>
              )}

              {/* Plan Step */}
              {step === 'plan' && (
                <motion.div
                  key="plan"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.2 }}
                  className="p-6"
                >
                  <PlanSelectionStep
                    selectedPlan={selectedPlan}
                    onSelectPlan={setSelectedPlan}
                    planTemplates={planTemplates}
                    onPlanTemplatesChange={setPlanTemplates}
                  />
                </motion.div>
              )}

              {/* Connectors Step */}
              {step === 'connectors' && (
                <motion.div
                  key="connectors"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.2 }}
                  className="p-6"
                >
                  <ConnectorsStep
                    slots={connectorSlots}
                    available={ownConnectors}
                    loading={connectorsLoading}
                    loadError={connectorsError}
                    selected={selectedConnectors}
                    onToggle={(connectorId, on) =>
                      setSelectedConnectors((prev) => (on ? [...prev, connectorId] : prev.filter((id) => id !== connectorId)))
                    }
                    choices={slotChoices}
                  />
                </motion.div>
              )}

              {/* Where the settings start from (#892) */}
              {step === 'envtemplate' && (
                <motion.div
                  key="envtemplate"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.2 }}
                  className="p-6"
                >
                  <EnvTemplatePicker
                    draft={settingsDraft}
                    templates={envVarTemplates}
                    isLoading={isLoadingEnvVars}
                    isDark={isDark}
                  />
                </motion.div>
              )}

              {/* Environment Variables Step */}
              {step === 'envvars' && (
                <motion.div
                  key="envvars"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.2 }}
                  className="p-6"
                >
                  {selectedAgentType && (
                    <DeployAgentSettings
                      draft={settingsDraft}
                      agentTypeId={selectedAgentType.id}
                      templates={envVarTemplates}
                      onTemplatesChange={setEnvVarTemplates}
                      isDark={isDark}
                    />
                  )}
                </motion.div>
              )}

              {/* Visualizer Step */}
              {step === 'visualizer' && (
                <motion.div
                  key="visualizer"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.2 }}
                  className="p-6"
                >
                  <VisualizerSelectionStep
                    visualizerType={visualizerType}
                    visualizerLocked={visualizerLocked}
                    onVisualizerTypeChange={setVisualizerType}
                    onVisualizerLockedChange={setVisualizerLocked}
                  />
                </motion.div>
              )}

              {/* Session Duration Step */}
              {step === 'duration' && (
                <motion.div
                  key="duration"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.2 }}
                  className="p-6"
                >
                  <SessionDurationSelectionStep
                    maxSessionDurationSeconds={maxSessionDurationSeconds}
                    onMaxSessionDurationSecondsChange={setMaxSessionDurationSeconds}
                  />
                </motion.div>
              )}

              {/* Welcome Message Step */}
              {step === 'message' && (
                <motion.div
                  key="message"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.2 }}
                  className="p-6"
                >
                  <WelcomeMessageStep
                    value={welcomeMessage}
                    onChange={setWelcomeMessage}
                    surveyTemplates={surveyTemplates}
                    surveyTemplateId={surveyTemplateId}
                    onSurveyTemplateChange={setSurveyTemplateId}
                  />
                </motion.div>
              )}

              {/* Expiration Step */}
              {step === 'expiration' && (
                <motion.div
                  key="expiration"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.2 }}
                  className="p-6"
                >
                  <ExpirationSelectionStep
                    expiresInHours={expiresInHours}
                    onExpiresInHoursChange={setExpiresInHours}
                    options={DEFAULT_EXPIRATION_OPTIONS}
                  />
                </motion.div>
              )}

              {/* Complete Step - Success Screen */}
              {step === 'complete' && publicLink && (
                <motion.div
                  key="complete"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.3 }}
                  className="p-8 text-center"
                >
                  {/* Close button */}
                  <button
                    onClick={handleClose}
                    className={`
                      absolute top-4 right-4 p-2 rounded-lg transition-all duration-200
                      ${isDark
                        ? 'text-zinc-400 hover:text-zinc-200 hover:bg-white/10'
                        : 'text-neutral-400 hover:text-neutral-600 hover:bg-neutral-100'
                      }
                    `}
                    title="Close"
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <path d="M18 6L6 18M6 6l12 12" />
                    </svg>
                  </button>

                  {surveyError && (
                    <p role="alert" className={`mb-4 text-sm ${isDark ? 'text-amber-300' : 'text-amber-700'}`}>
                      {surveyError}
                    </p>
                  )}

                  {/* Success icon */}
                  <div className="relative w-20 h-20 mx-auto mb-6">
                    <motion.div
                      initial={{ scale: 0.8, opacity: 0 }}
                      animate={{ scale: 1.4, opacity: 0 }}
                      transition={{ duration: 1.5, repeat: Infinity, ease: 'easeOut' }}
                      className={`absolute inset-0 rounded-full ${isDark ? 'bg-green-500/20' : 'bg-green-100'}`}
                    />
                    <div className={`
                      absolute inset-0 rounded-full flex items-center justify-center
                      ${isDark ? 'bg-green-500/30' : 'bg-green-100'}
                    `}>
                      <Check className="w-10 h-10 text-green-500" />
                    </div>
                  </div>

                  <h2 className={`text-2xl font-light mb-2 ${isDark ? 'text-zinc-100' : 'text-neutral-900'}`}>
                    Public Project Created!
                  </h2>
                  <p className={`text-sm mb-6 ${isDark ? 'text-zinc-400' : 'text-neutral-500'}`}>
                    Share this link with participants to let them join
                  </p>

                  {/* Link display, QR code above it, same as the participant connection screen */}
                  <PublicLinkDisplay
                    value={publicLink}
                    isDark={isDark}
                    copied={copied}
                    onCopy={handleCopyLink}
                    marginBottomClassName="mb-6"
                  />

                  <button
                    onClick={handleClose}
                    className={`
                      w-full py-3 rounded-xl text-sm font-medium transition-all
                      ${isDark
                        ? 'bg-violet-600 text-white hover:bg-violet-500'
                        : 'bg-neutral-900 text-white hover:bg-neutral-800'
                      }
                    `}
                  >
                    Done
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
            </div>

            {/* Error message */}
            {error && step !== 'configure' && (
              <div className={`shrink-0 mx-6 mb-4 p-3 rounded-xl text-sm ${
                isDark
                  ? 'bg-red-500/10 border border-red-500/20 text-red-400'
                  : 'bg-red-50 border border-red-200 text-red-700'
              }`}>
                {error}
              </div>
            )}

            {/* Footer Actions */}
            {step !== 'complete' && (
              <div className={`shrink-0 px-6 py-4 flex gap-3 ${isPublicWizard || isEditMode ? `border-t ${isDark ? 'border-zinc-700' : 'border-neutral-200'}` : ''}`}>
                {isPublicWizard && (
                  <button
                    onClick={handleBack}
                    disabled={isSubmitting}
                    className={`
                      px-4 py-2.5 rounded-xl text-sm font-medium transition-all
                      disabled:opacity-60 disabled:cursor-not-allowed
                      ${isDark
                        ? 'text-zinc-300 hover:bg-zinc-700'
                        : 'text-neutral-600 hover:bg-neutral-100'
                      }
                    `}
                  >
                    Back
                  </button>
                )}
                {isEditMode && (
                  <button
                    type="button"
                    onClick={handleClose}
                    disabled={isSubmitting}
                    className={`
                      px-4 py-2.5 rounded-xl text-sm font-medium transition-all
                      disabled:opacity-60 disabled:cursor-not-allowed
                      ${isDark
                        ? 'text-zinc-300 hover:bg-zinc-700'
                        : 'text-neutral-600 hover:bg-neutral-100'
                      }
                    `}
                  >
                    Cancel
                  </button>
                )}
                <div className="flex-1" />
                <button
                  onClick={handleContinue}
                  disabled={isSubmitting || !canProceed}
                  className={`
                    px-6 py-2.5 rounded-xl text-sm font-medium transition-all
                    disabled:opacity-60 disabled:cursor-not-allowed
                    ${isDark
                      ? 'bg-violet-600 text-white hover:bg-violet-500'
                      : 'bg-neutral-900 text-white hover:bg-neutral-800'
                    }
                  `}
                >
                  {isSubmitting
                    ? isEditMode ? 'Saving...' : 'Creating...'
                    : isEditMode
                      ? 'Save Changes'
                      : step === 'basic' && projectType === 'private'
                        ? 'Create Project'
                        : step === 'basic'
                          ? 'Continue'
                          : publicSteps.indexOf(step as any) === publicSteps.length - 1
                            ? 'Create Project'
                            : 'Continue'}
                </button>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
