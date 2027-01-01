import type { DeclaredEnv } from './agentSettings'
import type { SurveyContent, SurveyPage } from '../components/settings/SurveyBuilder/surveyContent'
// TypeScript types for Session Management Server API
// Based on session-management-server/docs/TYPESCRIPT_TYPES.md

// ============================================================================
// Enums
// ============================================================================

export enum SessionStatus {
  ACTIVE = 'ACTIVE',
  CLOSED = 'CLOSED'
}

export enum AgentStatus {
  STARTING = 'STARTING',
  RUNNING = 'RUNNING',
  STOPPING = 'STOPPING',
  STOPPED = 'STOPPED',
  FAILED = 'FAILED'
}

export enum AgentValidationStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED'
}

/** Which uploads Settings → Agent Review lists. */
export type AgentReviewState = 'pending' | 'approved' | 'rejected'

/** One build of an uploaded agent, as review shows it. */
export interface AgentReviewBuild {
  id: string
  status: string
  imageName: string | null
  errorMessage: string | null
  startedAt: string
  completedAt: string | null
}

/** An uploaded agent in a review list (GET /admin/agent-types/status/:state). */
export interface AgentReviewItem {
  /** The latest build, or null when it never started one. */
  lastBuild: AgentReviewBuild | null
  id: string
  slug: string
  name: string
  description: string | null
  icon: string | null
  version: string
  authorName: string | null
  authorEmail: string | null
  resourceGpu: boolean
  packageSize: number | null
  validationStatus: AgentValidationStatus
  /** The approval notes or the rejection reason. */
  validationNotes: string | null
  validatedAt: string | null
  createdAt: string
  sdkVersion: string | null
  capabilities: string[]
  /** What agent.yaml declares; null when STELLA cannot read it (manifestError says why). */
  requirements: DeployRequirements | null
  manifestError: string | null
  owner: { id: string; email: string; name: string | null } | null
}

/** What a reviewer opens for one upload (GET /admin/agent-types/:id). */
export interface AgentReviewDetail extends AgentReviewItem {
  resourceCpu: string | null
  resourceMemory: string | null
  sdkMinVersion: string | null
  tags: string[]
  /** The five latest builds, newest first. */
  buildLogs: AgentReviewBuild[]
}

export type MessageType = 'text' | 'transcript' | 'system' | 'task_update' | 'deliverable' | 'state_change' | 'participant_event'

export type PodPhase = 'Pending' | 'Running' | 'Succeeded' | 'Failed' | 'Unknown'

// ============================================================================
// TTS capabilities (what the active TTS provider can synthesize)
// ============================================================================

export interface TtsVoiceInfo {
  id: string
  displayName: string
  languages: string[]      // ISO 639-1 codes this voice has a native clip for
  defaultLanguage: string
}

export interface TtsCapabilities {
  provider: string
  voices: TtsVoiceInfo[]
  languages: string[]      // ISO codes the provider can speak (broad set)
  defaultVoice: string
  supportsVoiceSelection: boolean
}

// ============================================================================
// Entity Types
// ============================================================================

export interface Project {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  agentInactivityTimeoutMinutes?: number | null
  /** When everyone has left a session: true closes it, false keeps it open (#162). */
  closeSessionWhenEmpty?: boolean
  /** Participants get a completion, time limit or error code to copy into a survey. */
  showParticipantCodes?: boolean
}

export interface ProjectWithCounts extends Project {
  activeSessions: number
  activeAgents: number
  totalSessions: number
  isPublic?: boolean
  publicToken?: string
  publicEnabled?: boolean
  ownerId?: string
  isOwner?: boolean
}

export interface ProjectWithSessions extends Project {
  sessions: Session[]
  isPublic?: boolean
  publicToken?: string
  publicEnabled?: boolean
  publicWelcomeMessage?: string | null
  ownerId?: string
  isOwner?: boolean
}

export interface ProjectStats {
  totalSessions: number
  activeSessions: number
  totalAgents: number
  activeAgents: number
  totalMessages: number
  totalParticipants: number
}

export interface Session {
  id: string
  projectId: string
  name: string | null
  status: SessionStatus
  createdAt: string
  closedAt: string | null
  /** When everyone has left: true closes, false keeps open, null follows the project (#162). */
  closeWhenEmpty?: boolean | null
  /** Set when everyone left and the session was kept open; cleared when somebody joins. */
  keptOpenAt?: string | null
}

export interface Room {
  id: string
  sessionId: string
  livekitRoomName: string
  serverUrl: string
}

export interface SessionWithRoom extends Session {
  room: Room
}

export interface SessionDetail extends SessionWithRoom {
  /** What the project does when everyone has left (#162). */
  project?: { closeSessionWhenEmpty: boolean }
  agents: AgentInstance[]
  participants: Participant[]
  _count: {
    messages: number
    events: number
  }
}

export interface SessionListItem extends SessionWithRoom {
  /** The latest agent only, for Restart agent (#162). */
  agents?: { id: string; name: string; status: AgentStatus }[]
  _count: {
    agents: number
    participants: number
    messages: number
  }
}

export interface AgentInstance {
  id: string
  sessionId: string
  name: string
  icon?: string | null
  status: AgentStatus
  podName: string | null
  secretName: string | null
  configMapName: string | null
  agentConfig: Record<string, unknown> | null
  createdAt: string
  stoppedAt: string | null
}

export interface AgentWithSession extends AgentInstance {
  session: {
    id: string
    room: {
      livekitRoomName: string
      serverUrl: string
    }
  }
}

export interface PodStatus {
  phase: PodPhase
  conditions: any[]
  containerStatuses: any[]
}

export interface AgentWithPodStatus extends AgentWithSession {
  podStatus: PodStatus | null
}

export interface Participant {
  id: string
  sessionId: string
  name: string
  identity: string
  joinedAt: string
  leftAt: string | null
}

export interface Message {
  id: string
  sessionId: string
  participantId: string | null
  content: string
  messageType: MessageType
  category?: string | null  // 'transcript' | 'processing' | 'task_update'
  role?: string | null  // 'user' | 'assistant' | 'system'
  status?: string | null  // 'partial' | 'final'
  metadata?: Record<string, any> | null  // JSON metadata for complex messages
  timestamp: string
  createdAt: string
}

export interface MessageWithParticipant extends Message {
  participant: Participant | null
}

export interface MessagesResponse {
  messages: MessageWithParticipant[]
  hasMore: boolean
  nextCursor: string | null
}

export interface LatestMessagesResponse {
  messages: MessageWithParticipant[]
}

export interface RoomEvent {
  id: string
  sessionId: string
  eventType: string
  data: Record<string, any>
  timestamp: string
}

export type TimelineItem =
  | { type: 'message'; data: MessageWithParticipant }
  | { type: 'event'; data: RoomEvent }

export interface Timeline {
  timeline: TimelineItem[]
  total: number
}

// ============================================================================
// Request DTOs
// ============================================================================

export interface CreateProjectDto {
  name: string // 1-255 characters
  agentInactivityTimeoutMinutes?: number | null
  closeSessionWhenEmpty?: boolean
  /** Participants get a completion, time limit or error code to copy into a survey. */
  showParticipantCodes?: boolean
}

export interface CreateSessionDto {
  name?: string // max 255 characters, optional
  planId?: string // max 255 characters, optional
}

export interface QuerySessionsDto {
  status?: SessionStatus
  search?: string
  skip?: number // default: 0
  take?: number // default: 20, max: 100
}

export interface CreateTokenDto {
  identity: string // max 255 characters
  name?: string // max 255 characters, optional
}

export interface CreateAgentDto {
  name: string // max 255 characters, required
  icon?: string // max 10 characters (emoji), optional
  agentType?: string // agent type id (e.g., 'stella-agent', 'echo-agent')
  config?: Record<string, unknown> // agent-specific config (e.g., { plan: {...} })
  // Stored pipeline configuration to apply. When set, the backend loads it by ID,
  // verifies it matches this agent's type and is not outdated, and uses its
  // (defaults-merged) overrides as pipeline_config — ignoring any client pipeline_config.
  agentConfigurationId?: string
  // Persona (agent identity) to deploy with. Resolved server-side and snapshotted
  // into config.persona, so a later edit reaches the next deployment rather than
  // this one. Omitted = the system default persona.
  personaId?: string
  // 'companion' = free-flow conversation the user can start activities from.
  // Omitted / 'plan' = today's behaviour: one plan, loaded up front.
  mode?: 'plan' | 'companion'
  // Plans a companion may offer. Resolved and snapshotted server-side, so the
  // activity set is fixed for the deployment.
  availablePlanIds?: string[]
  envVarTemplateId?: string // environment variable template to use
  envVars?: Record<string, string> // additional env vars to merge with template (overrides template values)
  // The user's connectors offered to this deployment: one per declared slot the
  // agent needs (slot set), or extras the agent did not declare (slot omitted).
  connectorBindings?: { connectorId: string; slot?: string }[]
}

/**
 * What an agent needs to deploy, resolved on the server from its agent.yaml
 * (GET /agent-types). The wizard reads this, never the manifest itself.
 */
export interface DeployRequirements {
  persona: boolean
  plans: { required: boolean; modes: ('plan' | 'companion')[] } | null
  configurator: { required: boolean } | null
  env: DeclaredEnv
  connectors: ConnectorSlot[]
  /** Describes the agent's own defaultConfig; never set by a deployment. */
  configSchema: Record<string, unknown> | null
  defaultConfig: Record<string, unknown>
  sdkMinVersion: string | null
}

export interface AgentType {
  id: string
  slug: string
  name: string
  description: string
  icon: string | null
  version: string
  isBuiltIn: boolean
  /** Superseded but still deployable — existing deployments keep working. */
  deprecated?: boolean
  /** What to use instead. Shown next to the badge. */
  deprecationNote?: string | null
  capabilities: string[]
  defaultConfig: Record<string, unknown>  // Default config for this agent type
  /** Resolved from agent.yaml by the server. Absent from older servers. */
  requirements?: DeployRequirements
  validationStatus?: AgentValidationStatus
  configSchema?: Record<string, unknown>  // JSON Schema for config options
  pipelineSchema?: PipelineSchema | null  // Pipeline topology + configurable slots
  runtimeVariables?: RuntimeVariable[] | null  // Manifest-declared {{placeholder}} palette
  expertDefaults?: ExpertDefault[] | null  // Agent-declared default experts (config/experts/*.json)
  compilerVersion?: string | null  // SDK prompt-compiler version this agent uses
  resourceGpu?: boolean
  authorName?: string | null
  authorEmail?: string | null
  tags?: string[]
  createdAt?: string
  /** Who uploaded it. Null for a built-in. */
  ownerName?: string | null
  /** Another user's upload, shared with a project you are in: deploy only. */
  sharedWithYou?: boolean
  /** For a shared upload: your projects it is shared with, the only places you can deploy it. */
  sharedInProjects?: { id: string; name: string }[]
}

/** A {{placeholder}} the agent's prompt compiler can resolve (manifest-declared). */
export interface RuntimeVariable {
  name: string            // token base; {{name}} or, when parametric, {{name_N}}
  label?: string          // display label (e.g. "history_N")
  description?: string
  preview?: string        // example value shown in the editor
  parametric?: boolean    // true for {{name_N}}-style tokens
}

// Extended AgentType with build info (for my-agents endpoint)
export interface CustomAgentType extends AgentType {
  /** What the reviewing admin wrote: approval notes or the rejection reason. */
  validationNotes?: string | null
  validatedAt?: string | null
  /** A build succeeded and its image is stored. */
  built: boolean
  /** The SDK the last build installed (null: not built, or built before STELLA recorded it). */
  sdkVersion: string | null
  /** Why the last build cannot deploy on this STELLA ("Needs SDK update"), or null. */
  sdkProblem: string | null
  lastBuild: {
    status: string
    startedAt: string
    completedAt: string | null
  } | null
  /** The projects whose members may deploy it. */
  sharedProjectIds?: string[]
}

// Agent package upload response
export interface AgentUploadResponse {
  id: string
  slug: string
  name: string
  version: string
  validationStatus: AgentValidationStatus
  /** Set when this upload replaced the user's own older version of the agent. */
  replacedVersion: string | null
  warnings: string[]
}

// Agent build status
export interface AgentBuildStatus {
  id: string
  status: 'pending' | 'building' | 'success' | 'failed'
  imageName?: string
  errorMessage?: string
  startedAt: string
  completedAt?: string
  // The stored output of this build (#961), so a window reopened after the
  // build finished still has something to show. Never present in a list.
  buildOutput?: string
}

// Agent build trigger response
export interface AgentBuildResponse {
  buildLogId: string
  message: string
}

// Package validation result (for showing errors before upload)
export interface PackageValidationResult {
  valid: boolean
  errors: string[]
  warnings: string[]
}

export interface SessionEvent {
  type:
    | 'agent.starting' | 'agent.ready' | 'agent.failed' | 'agent.stopped'
    | 'participant.joined' | 'participant.left'
    // Join progress types for public project flow
    | 'join.session_created' | 'join.agent_deploying' | 'join.agent_starting'
    | 'join.agent_ready' | 'join.invitation_created' | 'join.complete' | 'join.failed'
    // Project-level session lifecycle events
    | 'session.created' | 'session.closed' | 'session.deleted'
  sessionId: string
  projectId?: string      // For project-level event filtering
  sessionName?: string    // For display in notifications
  agentId?: string
  agentName?: string
  agentType?: string
  participantId?: string
  participantIdentity?: string
  participantName?: string
  isOnline?: boolean
  error?: string
  timestamp: string
  // Join progress fields
  step?: number
  totalSteps?: number
  invitationToken?: string
}

// Project-level session events (for SessionsDashboard real-time updates)
export type ProjectSessionEventType =
  | 'session.created'
  | 'session.closed'
  | 'session.deleted'
  | 'session.kept_open'

export interface ProjectSessionEvent {
  type: ProjectSessionEventType
  sessionId: string
  projectId: string
  sessionName?: string
  timestamp: string
}

// ============================================================================
// Project Metrics Types (for ProjectOverviewBanner)
// ============================================================================

export interface ProjectMetrics {
  projectId: string
  timestamp: string
  sessions: {
    total: number
    active: number
    closed: number
  }
  agents: {
    total: number
    running: number
    starting: number
    failed: number
    stopped: number
  }
  participants: {
    total: number
    online: number
  }
  messages: {
    total: number
    todayCount: number
  }
  project: {
    name: string
    agentType: string | null
    agentTypeName: string | null
    planTemplateName: string | null
    isPublic: boolean
    createdAt: string
  }
}

// ============================================================================
// Invitation Types
// ============================================================================

export enum InvitationStatus {
  PENDING = 'PENDING',
  ACCEPTED = 'ACCEPTED',
  EXPIRED = 'EXPIRED',
  REVOKED = 'REVOKED'
}

export interface Invitation {
  id: string
  sessionId: string
  token: string
  participantName?: string
  customMessage?: string | null
  visualizerType?: string | null
  visualizerLocked: boolean
  status: InvitationStatus
  createdAt: string
  expiresAt?: string | null
  acceptedAt?: string | null
  participantId?: string | null
  participant?: {
    id: string
    name: string
    identity: string
    joinedAt: string
    leftAt?: string | null
    lastSeenAt?: string | null
  } | null
}

export interface CreateInvitationDto {
  participantName?: string
  customMessage?: string
  visualizerType?: string
  visualizerLocked?: boolean
  expiresInHours?: number
  // Max session duration in seconds (measured from first agent message).
  // null/undefined = no limit (default). Max 7200 (2h).
  maxSessionDurationSeconds?: number | null
  /** A survey template around the session (#1185); the invitation gets its own copy. */
  surveyTemplateId?: string
}

export interface CreateInvitationResponse {
  invitation: Invitation
  joinUrl: string
}

export interface InvitationDetails {
  participantName: string
  customMessage?: string | null
  // True for a public-link participant, whose name is generated (#213).
  fromPublicLink?: boolean
  visualizerType?: string | null
  visualizerLocked: boolean
  maxSessionDurationSeconds?: number | null
  sessionName?: string | null
  status: InvitationStatus
  /** A survey around the session (#1185). */
  hasSurvey?: boolean
  /** The participant's survey run, null until the survey is first opened. */
  surveyRunToken?: string | null
  /** Where the run is; the conversation can be joined only while IN_SESSION. */
  surveyStep?: SurveyRunStatus | null
  // Participant info for rejoin scenarios
  participant?: {
    id: string
    isActive: boolean
  } | null
}

export interface AcceptInvitationResponse {
  participantId: string
  participantName: string
  identity: string
  sessionId: string
  token: string
  connectionInfo: {
    token: string
    serverUrl: string
    roomName: string
  }
  visualizerType?: string | null
  visualizerLocked: boolean
  maxSessionDurationSeconds?: number | null
  /** Who speaks first: the deployment's STELLA_CONVERSATION_STARTS (#277). */
  conversationStarts?: 'agent' | 'participant'
  showParticipantCodes?: boolean
}

// ============================================================================
// Response Types
// ============================================================================

export interface PaginatedResponse<T> {
  data: T[]
  total: number
  skip: number
  take: number
}

export type SessionsResponse = PaginatedResponse<SessionListItem>

export interface JoinTokenResponse {
  token: string
  serverUrl: string
  roomName: string
}

export interface ParticipantConnectionInfo {
  token: string
  serverUrl: string
  roomName: string
  livekitUrl: string
}

export interface RegisterParticipantResponse {
  id: string
  name: string
  identity: string
  token: string // JWT token for participant authentication
  connectionInfo: ParticipantConnectionInfo
}

export interface ParticipantConnectionInfoResponse {
  participantId: string // Participant ID (returned for mobile client)
  participantName: string
  identity: string
  sessionId: string
  token?: string // JWT token (only included for dashboard requests)
  connectionInfo: ParticipantConnectionInfo
}

export interface DeleteResponse {
  message: string
}

export interface ListenerStatus {
  sessionId: string
  sessionStatus: SessionStatus
  listener: {
    isMonitoring: boolean
    isConnected: boolean
    roomState: string
    participantIdentity: string
    reconnectAttempts: number
    remoteParticipants?: number
  }
}

export interface LogEntry {
  timestamp: string
  level: 'log' | 'debug' | 'warn' | 'error'
  message: string
  sessionId?: string
  data?: any
}

export interface MonitoringLogsResponse {
  logs: LogEntry[]
  total: number
  sessionId: string | null
}

export interface NetworkInfoResponse {
  serverUrl: string
  livekitUrl: string
  frontendUrl: string
  hostname: string
  platform: string
  source: string
  environment: string
  detectedIp: string
}

export interface ApiError {
  statusCode: number
  timestamp: string
  path: string
  message: string | string[]
}

// ============================================================================
// Constants
// ============================================================================

export const DEFAULT_PAGINATION = {
  skip: 0,
  take: 20,
} as const

export const MAX_PAGINATION = {
  take: 100,
} as const

export const POLL_INTERVALS = {
  SESSIONS: 5000, // 5 seconds
  AGENTS: 2000, // 2 seconds
  TIMELINE: 3000, // 3 seconds
} as const

// ============================================================================
// Validation Helpers
// ============================================================================

export const validators = {
  projectName: (name: string): boolean => {
    return name.length >= 1 && name.length <= 255
  },

  identity: (identity: string): boolean => {
    return identity.length >= 1 && identity.length <= 255
  },

  pagination: (skip: number, take: number): boolean => {
    return skip >= 0 && take >= 1 && take <= 100
  },
}

// ============================================================================
// Type Guards
// ============================================================================

export function isApiError(error: any): error is ApiError {
  return (
    error &&
    typeof error.statusCode === 'number' &&
    typeof error.timestamp === 'string' &&
    typeof error.path === 'string' &&
    (typeof error.message === 'string' || Array.isArray(error.message))
  )
}

export function isSessionActive(session: Session): boolean {
  return session.status === SessionStatus.ACTIVE
}

export function isAgentRunning(agent: AgentInstance): boolean {
  return agent.status === AgentStatus.RUNNING
}

// ============================================================================
// Plan Template Types (for Plan Builder)
// Canonical format matching stella-ai-agent-sdk/plan
// ============================================================================

/**
 * State execution mode (matches SDK StateType enum)
 * - sequential: Sequential task processing - one task at a time
 * - NOTE: Renamed from "strict" to "sequential" in UI/types (legacy "strict" still normalized at runtime)
 * - NOTE: Renamed from "loose" to "flexible" in UI/types (legacy "loose" still normalized at runtime)
 * - flexible: Flexible/parallel task processing - any order
 * - goal: Goal-oriented natural conversation - agent sees information gaps, not tasks
 */
export type StateType = 'sequential' | 'flexible' | 'goal'

/**
 * @deprecated Use StateType instead. Kept for backward compatibility.
 */
export type ExecutionMode = 'sequential' | 'flexible'

export type DeliverableType = 'string' | 'number' | 'boolean' | 'enum'

/**
 * A single deliverable within a task.
 * Represents a piece of information to collect from the user.
 */
export interface PlanDeliverable {
  key: string                      // Unique identifier (was: id)
  type: DeliverableType
  description: string              // What to collect (was: label)
  required: boolean
  acceptance_criteria?: string     // What constitutes a valid answer, with examples
  enum_values?: string[]           // For enum type (was: enumValues)
}

/**
 * A task within a state, containing deliverables.
 */
export interface PlanTask {
  id: string
  description: string              // Task title/name (was: label)
  instruction?: string             // Instructions for agent (was: description)
  required: boolean
  deliverables: PlanDeliverable[]
}

// Keep this union aligned with backend StateTransition.condition_type in state-machine.service.ts.
/**
 * Supported transition condition types for state routing.
 *
 * Condition config reference:
 * - all_tasks_complete: no config required
 * - turn_count_exceeded: { turns: number, scope: "without_progress" | "total" }
 * - deliverable_value: { key: string, value: string | number | boolean }
 * - deliverable_value_in: { key: string, values: Array<string | number | boolean> }
 * - deliverable_value_numeric:
 *   - { key: string, operator: "gt"|"gte"|"lt"|"lte"|"eq"|"neq", value: number }
 *   - { key: string, operator: "between", min: number, max: number, inclusive?: boolean }
 * - deliverable_exists: { key: string }
 * - all_of: { conditions: Array<{ condition_type, condition_config }> }
 * - any_of: { conditions: Array<{ condition_type, condition_config }> }
 * - compound: { operator: "and" | "or", conditions: Array<{ condition_type, condition_config }> }
 */
export type StateTransitionConditionType =
  | 'all_tasks_complete'
  | 'goal_achieved'
  | 'turn_count_exceeded'
  | 'deliverable_value'
  | 'deliverable_value_in'
  | 'deliverable_value_numeric'
  | 'compound'
  | 'all_of'
  | 'any_of'
  | 'deliverable_exists'

/**
 * One outgoing transition from a source state to a target state.
 *
 * Evaluation behavior:
 * - Transitions are checked by ascending `priority` (lower number first).
 * - First matched condition wins.
 * - `priority` defaults to backend behavior when omitted.
 */
export interface StateTransition {
  target_state_id: string          // Destination state ID
  condition_type: StateTransitionConditionType
  priority?: number                // Lower value = higher precedence
  condition_config?: Record<string, unknown> // Shape depends on condition_type
}

/**
 * Goal-mode context for natural, goal-oriented conversation states.
 */
export interface StateGoal {
  objective: string
  context?: string
  depth_guidance?: string
  boundaries?: string
  success_description?: string
  deliverables?: PlanDeliverable[]
}

/**
 * A state in the plan, containing tasks.
 */
export interface PlanState {
  id: string
  title: string                    // Display name (was: label)
  type: StateType                  // Processing mode (was: execution_mode)
  description?: string
  tasks: PlanTask[]
  transitions?: StateTransition[]
  goal?: StateGoal                 // Only used when type === 'goal'
}

/**
 * One pre-session input field shown before the conversation starts.
 *
 * Notes:
 * - `options` applies only when `type === "select"`.
 * - `default_value` uses snake_case for SDK compatibility.
 */
export interface SessionContextField {
  id: string
  label: string
  type: 'string' | 'number' | 'boolean' | 'select'
  required: boolean
  description?: string
  options?: string[]  // For select type
  default_value?: string | number | boolean  // snake_case for SDK consistency
}

export interface SessionContext {
  fields: SessionContextField[]
}

/**
 * Absolute node position in the Plan Builder canvas.
 */
export interface PlanCanvasPosition {
  x: number
  y: number
}

/**
 * Configuration for the End node, stored in PlanCanvasMetadata.
 * Consumed by the backend when the state machine transitions to the end state.
 */
export interface EndNodeConfig {
  farewell_message?: string            // Final message the agent sends before the session closes
  summary_behavior?: 'none' | 'brief' | 'full'  // Whether to summarize the conversation on exit
}

/**
 * Visual metadata persisted by the Plan Builder canvas.
 *
 * Stored at: `metadata.plan_builder.canvas`
 *
 * Notes:
 * - `end_node_position` is UI layout only.
 * - `end_state_ids` marks states connected to the visual End node.
 * - `end_node_config` configures end-state runtime behavior (farewell, summary).
 */
export interface PlanCanvasMetadata {
  show_end_node?: boolean                               // Whether End node is visible
  end_node_position?: PlanCanvasPosition                // End node canvas coordinates
  end_state_ids?: string[]                              // State IDs connected to End node in UI
  end_node_config?: EndNodeConfig                       // End-state runtime behavior
}

/**
 * Determines when the agent is started for a session.
 * - immediate: start at session creation/start
 * - on_demand: start when interaction begins
 */
export type AgentSpawnMode = 'immediate' | 'on_demand'

/**
 * Start-node metadata persisted by the Plan Builder.
 *
 * Stored at: `metadata.plan_builder.start`
 */
export interface PlanStartMetadata {
  agent_spawn_mode?: AgentSpawnMode
  on_participant_join?: ParticipantEventMessageConfig
  on_participant_left?: ParticipantEventMessageConfig
}

export interface ParticipantEventMessageConfig {
  enabled?: boolean
  message_template?: string
}

/**
 * Optional plan metadata container.
 *
 * Known Plan Builder keys:
 * - `plan_builder.canvas`: visual node/edge layout metadata
 * - `plan_builder.start`: start-node behavior metadata
 */
export interface PlanMetadata {
  nodePositions?: Record<string, PlanCanvasPosition>
  plan_builder?: {
    canvas?: PlanCanvasMetadata
    start?: PlanStartMetadata
    [key: string]: unknown
  }
  [key: string]: unknown
}

/**
 * Complete plan content structure.
 *
 * Note: id, title, description, initial_state_id are optional here because
 * they may come from the parent PlanTemplate when stored in the database.
 * When passed to the agent, these should be populated from PlanTemplate fields.
 *
 * Execution-focused fields:
 * - `states`, `initial_state_id`, `session_context`
 *
 * Builder metadata:
 * - `metadata.plan_builder.start` for start-node behavior
 * - `metadata.plan_builder.canvas` for visual canvas state
 */
export interface PlanContent {
  id?: string                      // Plan identifier (optional, from template)
  title?: string                   // Plan display name (optional, from template)
  description?: string             // Plan description (optional, from template)
  initial_state_id?: string        // Starting state ID
  states: PlanState[]
  metadata?: PlanMetadata
  // Initial prompt configuration
  // system_prompt removed in #467 — identity lives on a Persona, not a plan.
  session_context?: SessionContext
  /**
   * ISO 639-1 code the conversation is conducted in (e.g. "de"). Absent or
   * "auto" = detect per utterance.
   *
   * This is a declaration, not a hint: it pins Whisper's transcription for the
   * whole session. Worth setting whenever you know — auto-detect runs on a very
   * short window and, guessing wrong, TRANSLATES rather than mis-hears. A German
   * plan opening with "Hi Grace, kannst du mich hören" was transcribed as "Hi
   * Grace, can you hear me?" and never recovered.
   */
  language?: string
}

export interface PlanTemplate {
  id: string
  userId: string
  name: string
  description?: string
  content: PlanContent
  createdAt: string
  updatedAt: string
}

export interface CreatePlanTemplateDto {
  name: string
  description?: string
  content: PlanContent
}

export interface UpdatePlanTemplateDto {
  name?: string
  description?: string
  content?: PlanContent
}

// ============================================================================
// Survey Template Types (#1184)
// ============================================================================

/** The caller's access to a template: owner, can edit, or can use (read-only). */
export type SurveyTemplateRole = 'owner' | 'edit' | 'use'
export type SurveyShareRole = 'EDIT' | 'USE'

export interface SurveyUserRef {
  id: string
  name: string | null
  email: string
}

export interface SurveyTemplateShare {
  id: string
  templateId: string
  userId: string
  role: SurveyShareRole
  createdAt: string
  user: SurveyUserRef
}

export interface SurveyTemplate {
  id: string
  ownerId: string
  owner: SurveyUserRef
  name: string
  description: string | null
  content: SurveyContent
  /** Bumped on every save; a save names the version it was based on. */
  version: number
  updatedById: string | null
  createdAt: string
  updatedAt: string
  myRole: SurveyTemplateRole
  /** Only filled for the owner. */
  shares: SurveyTemplateShare[]
}

export interface CreateSurveyTemplateDto {
  name: string
  description?: string
  /** Omit for an empty survey with neutral defaults. */
  content?: SurveyContent
}

export interface UpdateSurveyTemplateDto {
  baseVersion: number
  name?: string
  description?: string
  content?: SurveyContent
}

/** A save refused because someone saved a newer version (HTTP 409). */
export interface SurveySaveConflict {
  statusCode: 409
  message: string
  currentVersion?: number
  updatedById?: string | null
}

export function isSurveySaveConflict(error: unknown): error is SurveySaveConflict {
  return !!error && typeof error === 'object' && (error as { statusCode?: unknown }).statusCode === 409
}

/** A change a project's copy made to its template version. */
export interface SurveyCopyChange {
  kind: 'page' | 'component' | 'settings'
  id: string
  change: 'added' | 'removed' | 'changed'
}

/** A project's own copy of a survey template. */
export interface ProjectSurvey {
  id: string
  projectId: string
  templateId: string | null
  templateVersion: number | null
  /** The template content the copy started from (or was last updated to). */
  baseContent: SurveyContent | null
  content: SurveyContent
  version: number
  createdAt?: string
  updatedAt?: string
  template: { id: string; name: string; version: number } | null
  changes: SurveyCopyChange[]
  templateHasNewerVersion: boolean
}

/** A project change that could not be kept when pulling a newer template version. */
export interface SurveyNotCarriedOver {
  kind: 'page' | 'component'
  id: string
  reason: string
}

export interface PulledProjectSurvey extends ProjectSurvey {
  notCarriedOver: SurveyNotCarriedOver[]
}

// ============================================================================
// Survey runs: the participant side (#1185)
// ============================================================================

export type SurveyRunStatus = 'IN_PROGRESS' | 'IN_SESSION' | 'FINISHED'

/** How a STELLA session ended, as reported by the participant's browser. */
export type SurveySessionEnding = 'completed' | 'time_limit' | 'connection_lost' | 'agent_error' | 'left'

/** One answer as sent: option id(s), point index, text, number, consent, or '__no_answer__'. */
export type SurveyAnswerValue = string | number | boolean | string[]
export type SurveyAnswers = Record<string, SurveyAnswerValue>

export interface SurveyRunTexts {
  reminder: string
  required: string
  noAnswer: string
  continue: string
  back: string
}

/** Where the participant is in their survey (GET /s/:token). */
export type SurveyRunView =
  | {
      step: 'page'
      token: string
      page: SurveyPage
      answers: SurveyAnswers
      canGoBack: boolean
      texts: SurveyRunTexts
      showNoAnswer: boolean
      /** Earlier answers that a same-page condition also checks. */
      conditionAnswers?: SurveyAnswers
      progress: null
    }
  | {
      step: 'session'
      token: string
      /** The session page's title. */
      title?: string
      /** Markdown shown before the conversation; may be empty. */
      intro?: string
      sessionId: string | null
      /** The conversation was started: the participant is coming back to it. */
      started?: boolean
      /** Whether they may go back into it, or move on as connection lost. */
      allowResume?: boolean
      /** '/join/<invitationToken>': the invited participant's link, or a public one's once started. */
      joinPath: string | null
      /** Set for a public-link participant. */
      publicToken: string | null
    }
  | {
      step: 'finished'
      token: string
      outcome: 'completed' | 'declined_consent' | string | null
      /** Where the survey sends this outcome, e.g. back to Prolific (#1187). */
      redirectUrl?: string | null
      /** Shown when the survey shows participant codes. */
      participantCode?: string | null
    }

export type SurveyAnswerProblem = 'required' | 'invalid'

export type SurveySubmitResult =
  | { ok: false; errors: Record<string, SurveyAnswerProblem>; reminders: string[] }
  | { ok: true; view: SurveyRunView }

export interface SurveyImageUpload {
  id: string
  mimeType: string
  sizeBytes: number
  /** Relative to the API base URL. */
  path: string
}

// ============================================================================
// Persona Types (agent identity — see docs/rfcs/2026-08-29_persona-separation.md)
// ============================================================================

/**
 * Who the agent IS, separate from what it does (PlanTemplate) and how it runs
 * (AgentConfiguration).
 *
 * Unlike an AgentConfiguration, a persona is NOT bound to an agent type and
 * carries no version pinning — its prompt is injected verbatim by the agent
 * rather than rendered through a per-agent-type variable palette, so it can
 * never be invalidated by an agent version bump.
 */
export interface Persona {
  id: string
  /** Null for the system-owned default persona. */
  userId?: string | null
  name: string
  description?: string
  icon?: string
  /** Injected verbatim — any {{placeholder}} here is passed through, not resolved. */
  systemPrompt: string
  /** TTS voice identity (a voice id, not a language). Empty = provider default. */
  voice?: string
  /** Fallback language for plan-less deployments. A plan's declared language wins. */
  language?: string
  /**
   * Author-defined values, referenced from plans and agent configurations as
   * {{persona.<key>}} so a fact about the agent is written down once.
   * Keys must match /^[A-Za-z_][A-Za-z0-9_]*$/ to be addressable in a prompt.
   */
  variables?: Record<string, string>
  /** The built-in fallback. Readable and duplicable by anyone; editable by nobody. */
  isSystemDefault: boolean
  createdAt: string
  updatedAt: string
}

export interface CreatePersonaDto {
  name: string
  description?: string
  icon?: string
  systemPrompt: string
  voice?: string
  language?: string
  variables?: Record<string, string>
}

export interface UpdatePersonaDto {
  name?: string
  description?: string
  icon?: string
  systemPrompt?: string
  voice?: string
  language?: string
  variables?: Record<string, string>
}

// ============================================================================
// Plan Generator Types (AI-powered plan generation)
// ============================================================================

export interface GeneratePlanTemplateDto {
  prompt: string
  context?: string
}

export interface GeneratePlanTemplateResponse {
  content: PlanContent
  suggestedName: string
  suggestedDescription: string
}

// ============================================================================
// Environment Variable Template Types
// ============================================================================

export interface EnvVarTemplate {
  id: string
  userId: string
  name: string
  description?: string
  variableKeys: string[]  // Only keys, not values (for security)
  agentTypeId: string  // Required: every template is scoped to exactly one agent type
  /** Values of the agent type's declared non-secret settings (#585). */
  settings: Record<string, string>
  /** Declared settings whose stored value does not fit, with the reason. */
  invalid: Record<string, string>
  /** Not saved since settings became typed: shown as "check". */
  needsCheck: boolean
  createdAt: string
  updatedAt: string
}

export interface CreateEnvVarTemplateDto {
  name: string
  description?: string
  variables: Record<string, string>
  agentTypeId: string  // Required
}

export interface UpdateEnvVarTemplateDto {
  name?: string
  description?: string
  // Keys to add or overwrite (merged on top of existing values; untouched keys
  // keep their stored value, so unchanged secrets never need re-entry).
  variables?: Record<string, string>
  // Keys to delete from the template (lets you remove a var without re-typing the
  // secrets you keep).
  removeKeys?: string[]
  // agentTypeId is immutable post-create; duplicate the template to rebind.
}

// ============================================================================
// Public Project Types
// ============================================================================

/**
 * Agent configuration for public projects
 */
export interface PublicAgentConfig {
  name: string
  icon?: string
  plan?: Record<string, unknown>
  config?: Record<string, unknown>
  pipelineConfig?: Record<string, unknown>
  // Preferred: the saved configuration's ID. At spawn the backend resolves it by
  // ID (type/version-checked, defaults-merged). pipelineConfig is kept only as a
  // backward-compatible snapshot for public projects saved before this field.
  agentConfigurationId?: string
  /** Persona (agent identity), resolved by ID at spawn. Absent = system default. */
  personaId?: string
  envVarTemplateId?: string
  envVars?: Record<string, string>
  /** Connectors every public session's agent may call; the owner's own. */
  connectorBindings?: { connectorId: string; slot?: string }[]
  /** Absent = follow `plan`. 'companion' offers `availablePlanIds` as activities (#207). */
  mode?: 'plan' | 'companion'
  availablePlanIds?: string[]
}

/**
 * DTO for updating public project configuration
 */
export interface UpdatePublicConfigDto {
  isPublic: boolean
  agentTypeId?: string
  agentConfig?: PublicAgentConfig
  visualizerType?: string
  visualizerLocked?: boolean
  expiresAt?: string
  enabled?: boolean
  // Max session duration in seconds. null = no limit (default). Max 7200 (2h).
  maxSessionDurationSeconds?: number | null
  // Shown on screen to every participant before their session. null clears it.
  welcomeMessage?: string | null
}

/**
 * Public project info returned from GET /p/:publicToken
 */
export interface PublicProjectInfo {
  projectName: string
  agentName: string
  agentIcon?: string
  visualizerType?: string
  visualizerLocked: boolean
  maxSessionDurationSeconds?: number | null
  isExpired: boolean
  isEnabled: boolean
  /** The link starts with a survey (#1185): POST /p/:publicToken/survey, then /s/:token. */
  hasSurvey?: boolean
}

/**
 * Response from POST /p/:publicToken/join (blocking/deprecated)
 */
export interface JoinPublicProjectResponse {
  invitationToken: string
  sessionId: string
  agentId: string
}

/**
 * Response from POST /p/:publicToken/start-join (non-blocking)
 * Returns immediately, frontend polls for progress updates
 */
export interface StartJoinPublicProjectResponse {
  sessionId: string
}

/**
 * Response from GET /p/:publicToken/join/:sessionId/status (polling endpoint)
 */
export interface JoinProgressResponse {
  step: number
  totalSteps: number
  status: 'in_progress' | 'complete' | 'failed'
  message: string
  agentId?: string
  invitationToken?: string
  error?: string
}

/**
 * Response from GET /projects/:projectId/public-link
 */
export interface PublicLinkResponse {
  publicLink: string | null
  isEnabled?: boolean
}

/**
 * Extended Project type with public project fields
 */
export interface ProjectWithPublicConfig extends Project {
  isPublic: boolean
  publicToken?: string
  publicAgentTypeId?: string
  publicAgentType?: {
    id: string
    name: string
    slug: string
    icon?: string
  }
  publicAgentConfig?: PublicAgentConfig
  publicVisualizerType?: string
  publicVisualizerLocked: boolean
  publicMaxSessionDurationSeconds?: number | null
  publicWelcomeMessage?: string | null
  publicExpiresAt?: string
  publicEnabled: boolean
}

// ============================================================================
// User Messaging System Types
// ============================================================================

export enum UserMessageType {
  PROJECT_INVITATION = 'PROJECT_INVITATION',
  AGENT_BUILD_FAILED = 'AGENT_BUILD_FAILED',
  SECRETS_SET = 'SECRETS_SET',
}

export enum ProjectInvitationStatus {
  PENDING = 'PENDING',
  ACCEPTED = 'ACCEPTED',
  DECLINED = 'DECLINED',
}

export interface UserMessageMetadata {
  projectId?: string
  projectName?: string
  inviterName?: string
  inviterEmail?: string
  invitationId?: string
}

export interface UserMessage {
  id: string
  type: UserMessageType
  title: string
  body: string | null
  read: boolean
  createdAt: string
  relatedEntityId: string | null
  relatedEntityType: string | null
  metadata?: UserMessageMetadata
}

export interface UnreadCountResponse {
  count: number
}

export interface PaginatedMessagesResponse {
  messages: UserMessage[]
  total: number
  page: number
  limit: number
  totalPages: number
}

// ============================================================================
// Project Collaboration Types
// ============================================================================

export interface Collaborator {
  userId: string
  email: string
  name: string | null
  role: 'OWNER' | 'COLLABORATOR'
  joinedAt: string
}

export interface PendingProjectInvitation {
  invitationId: string
  email: string
  name: string | null
  status: 'PENDING'
  invitedAt: string
}

export interface ProjectCollaboratorsResponse {
  collaborators: Collaborator[]
  pendingInvitations: PendingProjectInvitation[]
}

export interface ProjectInvitationResponse {
  id: string
  projectId: string
  projectName: string
  inviterId: string
  inviterName: string | null
  inviterEmail: string
  inviteeId: string
  inviteeName: string | null
  inviteeEmail: string
  status: string
  createdAt: string
  respondedAt: string | null
}

export interface InviteCollaboratorDto {
  email: string
}

// ============================================================================
// User Notification Event Types (for SSE)
// ============================================================================

export interface UserNotificationEvent {
  type: 'message.created' | 'message.deleted' | 'unread_count.changed'
  userId: string
  message?: UserMessage
  unreadCount?: number
  timestamp: string
}

// ============================================================================
// Transcript Export Types
// ============================================================================

export interface TranscriptExportMeta {
  sessionId: string
  sessionName: string | null
  projectId: string
  projectName: string
  exportedAt: string
  status: 'ACTIVE' | 'CLOSED'
  createdAt: string
  closedAt: string | null
  messageCount: number
  participantCount: number
  deliverableCount?: number
}

export interface TranscriptExportParticipant {
  id: string
  name: string
  identity: string
  joinedAt: string
  leftAt: string | null
}

export interface TranscriptExportAgent {
  id: string
  name: string
  agentType: string | null
  status: string
}

export interface TranscriptExportMessageDeliverable {
  key: string
  value: string
  confidence?: number
  reasoning?: string
}

export interface TranscriptExportMessage {
  id: string
  timestamp: string
  role: string
  messageType: string
  content: string
  speakerName: string | null
  speakerId: string | null
  collectedDeliverables?: TranscriptExportMessageDeliverable[]
}

export interface TranscriptExportDeliverable {
  value: string
  reasoning?: string
  collectedAt?: string
  description?: string
  required?: boolean
}

export interface TranscriptExport {
  meta: TranscriptExportMeta
  participants: TranscriptExportParticipant[]
  agents: TranscriptExportAgent[]
  deliverables?: Record<string, TranscriptExportDeliverable>
  messages: TranscriptExportMessage[]
}

// ============================================================================
// Agent Analytics Types
// ============================================================================

export interface StageLatency {
  stage: string
  count: number
  mean_ms: number
  p5_ms: number
  p25_ms: number
  p50_ms: number
  p75_ms: number
  p95_ms: number
  min_ms: number
  max_ms: number
  stddev_ms: number
}

export interface OutlierStage {
  stage: string
  sessionMean_ms: number
  globalP50_ms: number
}

export interface OutlierSession {
  sessionId: string
  sessionName: string
  createdAt: string
  outlierStages: OutlierStage[]
}

export interface MetricsSummary {
  planCompletion: { totalSessions: number; completedPlans: number; avgCompletionRate: number } | null
  safetyRouting: { totalTurns: number; safeTurns: number; unsafeTurns: number; interceptionRate: number } | null
  stateTransitions: { totalTransitions: number; expectedTransitions: number; accuracy: number } | null
  bridgeGeneration: { totalBridges: number; avgBridgeDuration_ms: number } | null
  bridgeDuration: { count: number; avg_ms: number } | null
  ttfr: { count: number; avg_ms: number } | null
  /** STT decode diagnostics; null unless STT_DECODE_DIAGNOSTICS is enabled. */
  sttDecode: {
    totalTurns: number
    avgSilenceFraction: number | null
    avgNoSpeechWorst: number | null
    avgLogprobWorst: number | null
    shadowTurns: number
    shadowAgreementRate: number | null
    avgShadowEarlier_ms: number | null
    partialTurns: number
    partialAgreementRate: number | null
  } | null
  /** End-of-speech gap and endpointing signals (#92); null when no turn reported them. */
  endpointing: {
    totalTurns: number
    gapTurns: number
    avgTrailingSilence_ms: number | null
    avgDecode_ms: number | null
    avgEndOfSpeechGap_ms: number | null
    pausesRescued: number
    turnsWithRescuedPause: number
    avgRescuedPause_ms: number | null
    avgRescuedIntoWindow_ms: number | null
    resumedAfterFinal: number
    resumedWhileAgentSpeaking: number
    avgResumedSinceFinal_ms: number | null
  } | null
}

export interface AgentMetricsResponse {
  agentSlug: string
  projectId: string
  dateRange: { from: string; to: string }
  totalSessions: number
  totalTurns: number
  stages: StageLatency[]
  outlierSessions: OutlierSession[]
  summary: MetricsSummary
}

export interface StageDataPoint {
  sessionId: string
  sessionName: string
  avg_timing_ms: number
  count: number
  timestamp: string
}

export interface StageDataPointsResponse {
  points: StageDataPoint[]
}

export interface SessionStagePoint {
  stage: string
  timing_ms: number
  timestamp: string
}

export interface SessionAnalyticsResponse {
  sessionId: string
  totalTurns: number
  stages: StageLatency[]
  summary: MetricsSummary
  rawPoints: SessionStagePoint[]
}

export interface PlanCompletionSession {
  sessionId: string
  sessionName: string
  completionRate: number
  reachedEnd: boolean
  timestamp: string
}

export interface PlanCompletionSessionsResponse {
  sessions: PlanCompletionSession[]
}

export interface MetricsTimelinePoint {
  timestamp: string
  timing_ms: number
  sessionId: string
}

export interface MetricsTimelineResponse {
  points: MetricsTimelinePoint[]
}

// ============================================================================
// Admin Dashboard Types
// ============================================================================

/** One row of the load test's per-level results (scripts/load-test). */
export interface CapacityLevel {
  sessions: number
  stt_final_p95_ms: number | null
  tts_ttfa_p95_ms: number | null
  tts_starved_pct: number | null
  gpu_util_max_pct: number | null
  errors: number
}

/** How many simultaneous sessions a server's GPU carried, and where it was measured. */
export interface CapacityMeasurement {
  id: string
  measuredAt: string
  gpuName: string
  gpuMemoryMb: number | null
  environment: string
  sttProvider: string | null
  ttsProvider: string | null
  gitRevision: string | null
  maxSessions: number
  limitedBy: string[]
  /** True when the highest level tried still passed: the real limit is higher. */
  reachedTopLevel: boolean
  durationSeconds: number
  /** The limits the run was judged by (preroll_ms, max_tts_starved_pct, latency slacks). */
  criteria: Record<string, number>
  levels: CapacityLevel[]
}

export interface AdminDashboardMetrics {
  timestamp: string
  activeParticipants: number
  totalParticipants: number
  activeSessions: number
  totalSessions: number
  runningAgents: number
  startingAgents: number
  failedAgents: number
  pausedAgents: number  // Agents paused due to inactivity
  stoppedAgents: number // Agents that are stopped (not paused)
  totalAgents: number
  totalMessages: number
  messagesToday: number
  // Auto-stop feature metrics
  sessionsWithTimeout: number  // Sessions with inactivity timeout configured
}

export interface SessionActivityDay {
  date: string // YYYY-MM-DD
  activeCount: number
  closedCount: number
  errorCount: number
}

export interface HistoricalUsageData {
  date: string
  sessionsCreated: number
  peakParticipants: number
}

export interface GpuDeviceMetrics {
  index: number
  name: string
  usage: number // Percentage 0-100
  memoryUsed: string // BigInt as string
  memoryTotal: string // BigInt as string
  temperature: number | null // Celsius
}

export interface ServerMetrics {
  timestamp: string
  cpuUsage: number
  cpuCores: number
  memoryTotal: string // BigInt as string
  memoryUsed: string
  memoryFree: string
  gpuUsage: number | null
  gpuMemoryUsed: string | null
  gpuMemoryTotal: string | null
  gpuAvailable: boolean
  gpus: GpuDeviceMetrics[] // Per-GPU metrics for all detected GPUs
  k8sNodeCount: number | null
  k8sPodCount: number | null
  k8sCpuRequests: number | null
  k8sMemoryUsed: string | null
}

export interface AdminUserListItem {
  id: string
  email: string
  name: string | null
  verified: boolean
  isSystemAdmin: boolean
  createdAt: string
  projectCount: number
}

export interface AdminUsersResponse {
  users: AdminUserListItem[]
  total: number
  page: number
  totalPages: number
}

export interface SessionResourceUsage {
  cpuMillicores: number
  memoryBytes: number
  cpuPercent: number
  memoryPercent: number
}

export interface SessionAgentError {
  agentName: string
  status: string
  lastError: string | null
  healthState: string | null
}

export interface SessionStatusItem {
  id: string
  status: string // 'ACTIVE', 'CLOSED'
  hasError: boolean
  isIdle: boolean
  resourceUsage: SessionResourceUsage | null
  hasResourceWarning: boolean
  errors: SessionAgentError[]
  projectId: string
  createdAt: string
}

// ============================================================================
// Agent Configurator Types
// ============================================================================

/** Deterministic action an expert verdict applies to the final response.
 *  Mirrors stella-v2 VerdictDirective.action. */
export type VerdictAction = 'inform' | 'prepend' | 'override' | 'short_circuit'

/** Per-verdict deterministic response directive (a literature-informed template
 *  and the action it takes on the generated response). */
export interface VerdictDirective {
  action: VerdictAction
  template: string
  /** Plain-language explanation of the verdict, handed to the classifying LLM. */
  description?: string
  /** Per-language overrides of `template`, keyed by language code (e.g. `de`). */
  template_i18n?: Record<string, string>
  // Verdict rules (#221). The Configurator offers only those the agent declares.
  /** Whether this verdict counts as a warning. */
  flag?: boolean
  /** The tone the reply takes. */
  tone?: string
  /** What the reply must not do. */
  must_avoid?: string[]
  /** What follows the verdict (one of the reactions the agent carries out). */
  reaction?: string
  /** The field a reaction reads from the expert's output. */
  reaction_field?: string
  /** How sure the agent must be of this verdict. */
  min_confidence?: number
  /** The verdict it becomes when the agent is not sure enough. */
  below?: string
  /** The experts whose advice this verdict overrides. */
  overrides?: string[]
}

/** An agent-declared default expert, as published from config/experts/*.json
 *  (raw snake_case shape mirroring the runtime ExpertConfig). */
export interface ExpertDefault {
  name: string
  description?: string
  priority?: number
  enabled?: boolean
  model?: string
  temperature?: number
  max_tokens?: number
  can_call_functions?: boolean
  system_prompt?: string
  output_format?: string
  output_schema?: Record<string, unknown>
  trigger_criteria?: string
  always_triggered?: boolean
  min_confidence?: number
  /** On by default only for configurations authored against this prompt compiler or later. */
  enabled_from_compiler?: string
  /** A safety expert (#221): only a confirmed safety_off record switches it off. */
  safety?: boolean
  verdict_directives?: Record<
    string,
    { action?: string; template?: string; description?: string; template_i18n?: Record<string, string> }
  >
}

export interface ConfigurableSlot {
  id: string
  label: string
  type: 'text' | 'number' | 'select' | 'string_list' | 'key_value' | 'expert_list' | 'verdict_directives' | 'gate_list'
  description?: string
  default?: unknown
  options?: string[]  // for select type
  min?: number        // for number type
  max?: number        // for number type
  step?: number       // for number type
  maxLength?: number  // for text type
  isCustom?: boolean  // for expert_list type (custom experts)
}

export interface PipelineNode {
  id: string
  label: string
  description?: string
  icon?: string
  position: { row: number; col: number }
  slots: ConfigurableSlot[]
  /** The verdict rules this step acts on (#221): reactions it carries out, rule fields it reads. */
  verdict_rules?: { reactions?: string[]; fields?: string[] }
  /** How a step off the turn's chain is drawn (#224): its own row (`side`) or alongside the turn (`parallel`). */
  path?: { kind: 'side' | 'parallel'; input: string; output: string }
}

export interface PipelineEdge {
  source: string
  target: string
  label?: string
  style?: 'solid' | 'dashed'
}

export interface PipelineThreshold {
  id: string
  label: string
  description?: string
  type: 'number'
  min?: number
  max?: number
  step?: number
  default?: number
}

/**
 * A setting a configuration may change (#996), keyed `<stage>.<name>`: declared
 * in agent.yaml (`settings:` or a pipeline slot). The value lives at
 * `nodes.<stage>.<name>`; the backend refuses any other key, and values that
 * do not fit the declaration.
 */
export interface ConfigSetting {
  key: string
  type: 'string' | 'text' | 'boolean' | 'integer' | 'number' | 'enum' | 'string_list' | 'key_value' | 'expert_list' | 'verdict_directives' | 'gate_list'
  label?: string
  description?: string
  default?: unknown
  group?: string
  advanced?: boolean
  min?: number
  max?: number
  step?: number
  unit?: string
  options?: { value: string; label?: string }[]
  format?: string
  maxLength?: number
  isCustom?: boolean
}

export interface PipelineSchema {
  nodes: PipelineNode[]
  edges: PipelineEdge[]
  thresholds: PipelineThreshold[]
  /** Every setting the agent declares; the backend always sends it. */
  settings?: ConfigSetting[]
}

export interface AgentConfigurationPayload {
  nodes?: Record<string, Record<string, unknown>>
  thresholds?: Record<string, unknown>
}

export interface AgentConfiguration {
  id: string
  userId: string
  name: string
  description: string | null
  agentTypeId: string
  agentType?: {
    id: string
    slug: string
    name: string
    icon: string | null
    pipelineSchema?: PipelineSchema | null
  }
  configuration: AgentConfigurationPayload
  agentVersion: string | null
  // Minimum SDK prompt-compiler version this config's prompts require.
  minCompilerVersion: string | null
  // Compatibility of this config with its agent type's current pipeline schema,
  // recomputed by the backend reconciliation pass when the agent type changes.
  compatibility: ConfigCompatibility
  compatibilityNote: string | null
  lastReconciledAt: string | null
  createdAt: string
  updatedAt: string
}

export type ConfigCompatibility = 'CURRENT' | 'COMPATIBLE' | 'OUTDATED'

export interface CreateAgentConfigurationDto {
  name: string
  description?: string
  agentTypeId: string
  configuration: AgentConfigurationPayload
  agentVersion?: string
  // Optional; the backend defaults it to the agent type's current compilerVersion.
  minCompilerVersion?: string
}

export interface UpdateAgentConfigurationDto {
  name?: string
  description?: string
  configuration?: AgentConfigurationPayload
  agentVersion?: string
}

export type PublicHealthComponentStatus = 'operational' | 'degraded' | 'down'

export type PublicHealthComponentId = 'api' | 'database' | 'realtime' | 'stt' | 'tts'

export interface PublicHealthComponent {
  id: PublicHealthComponentId
  status: PublicHealthComponentStatus
  lastCheckedAt: string
}

export interface PublicHealthResponse {
  status: PublicHealthComponentStatus
  components: PublicHealthComponent[]
  generatedAt: string
}

export interface MediaTestSession {
  roomName: string
  publisherToken: string
  listenerToken: string
  livekitUrl: string
  expiresAt: string
  ttlSeconds: number
}

// ============================================================================
// Platform defaults (Settings → Platform Defaults, system admins only)
// ============================================================================

export type TtsPlaybackMode = 'auto' | 'stream' | 'sentence'

export interface PinnedDeployment {
  name: string
  project: string
  mode: TtsPlaybackMode
}

export interface PlatformSettings {
  /** null = never set: the built-in default (auto) applies. */
  ttsPlayback: TtsPlaybackMode | null
  updatedAt: string | null
  updatedBy: string | null
  /** Deployments that set their own mode and so keep it. */
  pinnedDeployments: PinnedDeployment[]
  /** Whether AI clients may connect over MCP. Off unless an admin turns it on. */
  mcpEnabled: boolean
  /** Whether uploaded agents wait for an admin's approval before they can deploy. On by default. */
  agentReviewRequired: boolean
  /** How well the voice fits this server under concurrent load (#93); null when it could not be read. */
  hardwareFit: HardwareFit | null
}

/** How well the voice fits this server, at a given number of sessions at once (#93). */
export type FitColour = 'green' | 'yellow' | 'red'

export interface HardwareFitBucket {
  /** Sessions in conversation at once when these sentences were spoken. */
  sessions: number
  sentences: number
  /** Synthesis time / audio length, 90th percentile. Below 1 is faster than real time. */
  rtfP90: number | null
  /** Share of sessions in this group that switched from streaming to sentence by sentence. */
  switchedShare: number | null
  /** null: too little data for a colour. */
  colour: FitColour | null
  /** 'live' from sessions, or 'load test' where the last capacity measurement fills in. */
  source: 'live' | 'load test'
}

export interface HardwareFit {
  /** The reading at the usual load; null when there is too little data. */
  colour: FitColour | null
  usualSessions: number | null
  /** From the last load test; null when none was recorded. */
  ttsModel: string | null
  gpu: string | null
  windowDays: number
  /** Highest session count each colour holds for; null = never reached. */
  greenUpTo: number | null
  yellowUpTo: number | null
  /** Lowest session count read as red; null = none seen or estimated. */
  redFrom: number | null
  buckets: HardwareFitBucket[]
  sentencesSeen: number
  sentencesNeeded: number
}

// ============================================================================
// Platform features (any signed-in user)
// ============================================================================

export interface PlatformFeatures {
  mcpEnabled: boolean
  /** Uploaded agents wait for an admin's approval before they can deploy. */
  agentReviewRequired: boolean
}

// ============================================================================
// MCP access tokens (Settings → MCP Access)
// ============================================================================

export type AccessTokenScope = 'mcp:read' | 'mcp:write' | 'mcp:delete'
export type AccessTokenAccess = 'read' | 'read_write' | 'read_write_delete'
export type AccessTokenExpiryDays = 7 | 30 | 90 | 365

// ============================================================================
// Connectors: outside MCP servers the user's agents may call (STELLA as client)
// ============================================================================

export type ConnectorAuthType = 'bearer' | 'none'
export type ConnectorStatus = 'untested' | 'ok' | 'error'

export interface ConnectorTool {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
}

/** A connector as the API returns it. The credential is never included. */
export interface Connector {
  id: string
  name: string
  /** An emoji for the card; null shows the default. */
  icon: string | null
  /** What it is for, in the owner's words. */
  description: string | null
  handle: string
  kind: 'mcp'
  url: string
  authType: ConnectorAuthType
  hasCredential: boolean
  status: ConnectorStatus
  lastError: string | null
  lastCheckedAt: string | null
  tools: ConnectorTool[] | null
  serverInfo: { name?: string; version?: string; protocolVersion?: string } | null
  /** Projects whose members may bind this connector when they deploy there. */
  sharedWith: { projectId: string; projectName: string }[]
  createdAt: string
  updatedAt: string
}

/** A connector the user may bind in one project: their own, or shared with it. */
export interface AvailableConnector {
  id: string
  name: string
  icon: string | null
  description: string | null
  handle: string
  kind: 'mcp'
  url: string
  status: ConnectorStatus
  tools: ConnectorTool[] | null
  owned: boolean
  ownerName: string | null
}

/** A connector slot an agent declares in agent.yaml (`connectors`). */
export interface ConnectorSlot {
  slot: string
  kind: 'mcp'
  required: boolean
  label: string
  description?: string
  requiredTools: string[]
}

export interface CreateConnectorRequest {
  name: string
  /** An empty string clears it on update. */
  icon?: string
  /** An empty string clears it on update. */
  description?: string
  handle: string
  url: string
  authType?: ConnectorAuthType
  token?: string
}

export type UpdateConnectorRequest = Partial<CreateConnectorRequest>

/** The result of running one tool from the connector's detail page. */
export interface ConnectorToolCallResult {
  ok: boolean
  /** The server ran the tool but reported an error in its result. */
  isError: boolean
  content: unknown[]
  structuredContent?: unknown
  errorCode?: string
  error?: string
  durationMs: number
}

/** One outbound call to a connector, from its audit log. */
export interface ConnectorCallLogEntry {
  id: string
  operation: 'initialize' | 'tools/list' | 'tools/call' | string
  tool: string | null
  success: boolean
  errorCode: string | null
  durationMs: number
  createdAt: string
  /** The agent that made the call; null for a test from Settings. */
  agentName: string | null
}

export interface ConnectorTestResult {
  ok: boolean
  errorCode?: string
  error?: string
  connector: Connector
}

export interface AccessToken {
  id: string
  name: string
  /** The first characters of the secret, to tell tokens apart. */
  displayPrefix: string
  scopes: AccessTokenScope[]
  expiresAt: string | null
  lastUsedAt: string | null
  revokedAt: string | null
  createdAt: string
}

export interface CreateAccessTokenRequest {
  name: string
  expiresInDays?: AccessTokenExpiryDays
  access?: AccessTokenAccess
}

/** A pending MCP sign-in, as the consent page shows it. */
export interface OAuthAuthorizationRequestView {
  id: string
  clientName: string
  clientUri: string | null
  logoUri: string | null
  /** Where the browser goes after Allow / Deny. */
  redirectHost: string
  /** registration: the name is self-chosen. metadata_document: it comes from a document on clientIdHost. */
  verifiedBy: 'registration' | 'metadata_document'
  clientIdHost: string | null
  requestedScopes: AccessTokenScope[]
  expiresAt: string
}

export interface OAuthRedirect {
  redirectUrl: string
}

/** An app connected to the account through MCP sign-in. */
export interface ConnectedApp {
  id: string
  clientName: string
  clientUri: string | null
  scopes: AccessTokenScope[]
  connectedAt: string
  lastUsedAt: string | null
}

export interface CreateAccessTokenResponse {
  /** The secret. Shown once; the server keeps only its hash. */
  token: string
  accessToken: AccessToken
}

/** A custom agent's project shares, and the projects its owner could share it with. */
export interface AgentShares {
  projectIds: string[]
  projects: { id: string; name: string }[]
}

/** The page behind a secret request link (#1078). Never holds a value. */
export interface SecretRequestPage {
  kind: 'template' | 'connector' | 'deploy'
  targetName: string
  keys: Array<{ name: string; label?: string; description?: string; required: boolean; isSet: boolean }>
  state: 'pending' | 'filled' | 'used' | 'expired' | 'cancelled'
  expiresAt: string
}

/** What a fill or preview of a secret request link sets. Key names only. */
export interface SecretRequestFillReport {
  keysSet: string[]
  ignored: string[]
  /** Keys a template link saves that it did not ask for: they become custom variables. */
  extra: string[]
  missing: string[]
  problems: string[]
}

export interface SecretRequestFill {
  values?: Record<string, string>
  envFile?: string
  /** For a connector link: which key of the file is the token. */
  key?: string
}

/** What importing a LimeSurvey file did not carry over (#1192). */
export interface LssImportReport {
  imported: number
  skipped: { code: string; type: string; reason: string }[]
  notes: { code: string; note: string }[]
}

export interface LssImportResult {
  template: SurveyTemplate
  report: LssImportReport
}

// ─── Survey results (#1188) ────────────────────────────────────────────────

export interface SurveyResultsSurvey {
  id: string
  scope: 'PROJECT' | 'INVITATION'
  label: string
  runs: number
}

export interface SurveyStats {
  mean: number
  sd: number | null
  median: number
  min: number
  max: number
}

interface SurveyQuestionSummaryBase {
  componentId: string
  pageId: string
  pageTitle: string
  question: string
  n: number
  noAnswer: number
  conditional: boolean
}

export type SurveyQuestionSummary =
  | (SurveyQuestionSummaryBase & {
      type: 'single_choice' | 'multiple_choice'
      options: { id: string; label: string; count: number }[]
    })
  | (SurveyQuestionSummaryBase & {
      type: 'matrix'
      points: number
      pointLabels: string[]
      rows: { id: string; label: string; n: number; counts: number[]; mean: number | null }[]
    })
  | (SurveyQuestionSummaryBase & {
      type: 'number' | 'slider'
      stats: SurveyStats | null
      bins: { from: number; to: number; count: number }[]
      min: number | null
      max: number | null
    })
  | (SurveyQuestionSummaryBase & { type: 'free_text'; texts: string[] })

export type SurveyEndingKey = 'completed' | 'time_limit' | 'connection_lost' | 'agent_error' | 'left'

export interface SurveyParticipantRow {
  id: string
  label: string
  /** A finished run's outcome, or in_session / in_progress. */
  outcome: string
  sessionEnding: string | null
  sessionSeconds: number | null
  stopReason: string | null
  lastStep: string | null
  /** The funnel step where they first fell short. */
  stoppedAt: string
  startedAt: string
  sessionId: string | null
  invitedAs: string | null
  /** URL parameters kept from the link, e.g. PROLIFIC_PID (#1187). */
  params: Record<string, string>
  participantCode: string | null
}

export interface SurveyResults {
  surveyId: string
  surveyVersion: number
  overview: {
    opened: number
    finished: number
    sessionsStarted: number
    sessionsCompleted: number
    medianSessionSeconds: number | null
  }
  funnel: {
    rows: { key: string; label: string; count: number }[]
    finishedAfterEarlyEnd: number
    screenedOut: number
    declinedConsent: number
    leftBeforeSession: number
  }
  sessionEndings: { started: number; counts: Record<SurveyEndingKey | 'running', number> }
  stopReasons: { endedEarly: number; answered: number; question: SurveyQuestionSummary | null }
  questions: SurveyQuestionSummary[]
  /** The kept URL parameters' names: one column each. */
  paramNames: string[]
  participants: SurveyParticipantRow[]
}

export interface SurveyJourneyStep {
  kind: 'opened' | 'consented' | 'declined_consent' | 'page' | 'back' | 'session_started' | 'session_ended' | 'finished'
  label: string
  at: string
  seconds: number | null
  ending?: string
  detail?: string
}

export interface SurveyParticipantDetail {
  id: string
  label: string
  surveyId: string
  surveyVersion: number
  status: SurveyRunStatus
  outcome: string | null
  sessionEnding: string | null
  sessionSeconds: number | null
  stopReason: string | null
  startedAt: string
  finishedAt: string | null
  deviceType: string | null
  invitedAs: string | null
  params: Record<string, string>
  participantCode: string | null
  sessionId: string | null
  journey: SurveyJourneyStep[]
  answers: {
    pageId: string
    title: string
    items: { componentId: string; label: string; value: string }[]
    notShown: 'not_on_path' | 'not_reached' | null
  }[]
  session: {
    sessionId: string
    turns: number
    agentErrors: number
    transcript: { speaker: 'participant' | 'agent'; text: string; at: string }[]
  } | null
}

/** What deleting a survey participant removed (#1191). */
export interface SurveyParticipantDeleted {
  deleted: true
  /** Their session went too, with its transcript and invitation. */
  sessionDeleted: boolean
  /** Why the session was kept: other participants share it. */
  sessionKept?: string
}
