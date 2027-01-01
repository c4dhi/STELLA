// Centralized API client for Session Management Server
// Based on session-management-server/docs/FRONTEND_INTEGRATION.md

import type { AgentShares,
  Project,
  ProjectWithCounts,
  ProjectWithSessions,
  ProjectStats,
  ProjectMetrics,
  CreateProjectDto,
  SessionWithRoom,
  SessionDetail,
  SessionListItem,
  CreateSessionDto,
  QuerySessionsDto,
  PaginatedResponse,
  JoinTokenResponse,
  CreateTokenDto,
  Timeline,
  AgentInstance,
  AgentWithPodStatus,
  CreateAgentDto,
  AgentType,
  CustomAgentType,
  AgentUploadResponse,
  AgentBuildStatus,
  AgentBuildResponse,
  SessionEvent,
  ProjectSessionEvent,
  DeleteResponse,
  ApiError,
  Participant,
  RegisterParticipantResponse,
  ParticipantConnectionInfoResponse,
  MessagesResponse,
  LatestMessagesResponse,
  ListenerStatus,
  MonitoringLogsResponse,
  NetworkInfoResponse,
  Invitation,
  CreateInvitationDto,
  CreateInvitationResponse,
  InvitationDetails,
  AcceptInvitationResponse,
  PlanTemplate,
  SurveyTemplate,
  CreateSurveyTemplateDto,
  UpdateSurveyTemplateDto,
  SurveyShareRole,
  SurveyImageUpload,
  ProjectSurvey,
  PulledProjectSurvey,
  SurveyRunView,
  SurveySubmitResult,
  SurveySessionEnding,
  CreatePlanTemplateDto,
  UpdatePlanTemplateDto,
  Persona,
  CreatePersonaDto,
  UpdatePersonaDto,
  GeneratePlanTemplateDto,
  GeneratePlanTemplateResponse,
  EnvVarTemplate,
  CreateEnvVarTemplateDto,
  UpdateEnvVarTemplateDto,
  UpdatePublicConfigDto,
  PublicProjectInfo,
  JoinPublicProjectResponse,
  StartJoinPublicProjectResponse,
  JoinProgressResponse,
  PublicLinkResponse,
  ProjectWithPublicConfig,
  UserMessage,
  UnreadCountResponse,
  PaginatedMessagesResponse,
  ProjectCollaboratorsResponse,
  ProjectInvitationResponse,
  UserNotificationEvent,
  AdminDashboardMetrics,
  CapacityMeasurement,
  PlatformSettings,
  AgentReviewDetail,
  AgentReviewItem,
  AgentReviewState,
  PlatformFeatures,
  AccessToken,
  AvailableConnector,
  Connector,
  ConnectorCallLogEntry,
  ConnectorTestResult,
  ConnectorToolCallResult,
  CreateConnectorRequest,
  UpdateConnectorRequest,
  CreateAccessTokenRequest,
  AccessTokenAccess,
  CreateAccessTokenResponse,
  OAuthAuthorizationRequestView,
  SecretRequestPage,
  SecretRequestFillReport,
  SecretRequestFill,
  OAuthRedirect,
  ConnectedApp,
  TtsPlaybackMode,
  SessionActivityDay,
  HistoricalUsageData,
  ServerMetrics,
  AdminUsersResponse,
  AdminUserListItem,
  SessionStatusItem,
  AgentConfiguration,
  CreateAgentConfigurationDto,
  UpdateAgentConfigurationDto,
  PublicHealthResponse,
  MediaTestSession,
  TtsCapabilities,
} from '../lib/api-types'
import { getRuntimeConfig } from '../config/runtime'
import type { SurveyContent } from '../components/settings/SurveyBuilder/surveyContent'

/** Result of a full-system backup import (#378). Mirrors the backend report. */
export interface BackupImportReport {
  warnings: string[]
  tables: Array<{
    name: string
    expected: number
    actual: number
    match: boolean
  }>
  packages: {
    expected: number
    restored: number
    missingOnDisk: string[]
  }
  orphanPackagePaths: string[]
  keyStatus: 'match' | 'mismatch-overridden'
}

class SessionManagementClient {
  private pendingRequests: Map<string, Promise<any>> = new Map()

  constructor() {
    // No initialization needed - baseUrl is fetched lazily
  }

  // ============================================================================
  // HTTP Helper Methods
  // ============================================================================

  /**
   * Get base URL from runtime config (lazy evaluation)
   * This ensures we always use the correct URL even if config loads after construction
   */
  private getBaseUrl(): string {
    return getRuntimeConfig().apiUrl
  }

  private async request<T>(
    path: string,
    options: RequestInit = {}
  ): Promise<T> {
    const url = `${this.getBaseUrl()}${path}`

    // Get JWT token from localStorage (check new key first, then old for migration)
    const token = localStorage.getItem('stella_auth_token') || localStorage.getItem('grace_auth_token')

    // Build headers
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    }

    // Add Authorization header if token exists
    if (token) {
      headers['Authorization'] = `Bearer ${token}`
    }

    // Merge with any existing headers from options
    if (options.headers) {
      Object.assign(headers, options.headers)
    }

    const response = await fetch(url, {
      ...options,
      headers,
    })

    // Handle 401 Unauthorized - redirect to login
    if (response.status === 401) {
      // Clear stored auth data
      localStorage.removeItem('stella_auth_token')
      localStorage.removeItem('stella_user')
      localStorage.removeItem('grace_auth_token')
      localStorage.removeItem('grace_user')

      // Redirect to login page
      if (window.location.pathname !== '/login') {
        window.location.href = '/login'
      }

      const error: ApiError = {
        statusCode: 401,
        timestamp: new Date().toISOString(),
        path,
        message: 'Session expired. Please login again.',
      }
      throw error
    }

    if (!response.ok) {
      let errorData: ApiError
      try {
        errorData = await response.json()
      } catch {
        errorData = {
          statusCode: response.status,
          timestamp: new Date().toISOString(),
          path,
          message: response.statusText,
        }
      }
      throw errorData
    }

    // Handle empty responses (e.g., 204 No Content)
    if (response.status === 204) {
      return {} as T
    }

    return response.json()
  }

  private async get<T>(path: string): Promise<T> {
    return this.request<T>(path, { method: 'GET' })
  }

  private async post<T>(path: string, data?: any): Promise<T> {
    return this.request<T>(path, {
      method: 'POST',
      body: data ? JSON.stringify(data) : undefined,
    })
  }

  private async delete<T>(path: string): Promise<T> {
    return this.request<T>(path, { method: 'DELETE' })
  }

  // ============================================================================
  // Projects API
  // ============================================================================

  async createProject(data: CreateProjectDto): Promise<Project> {
    return this.post<Project>('/projects', data)
  }

  async listProjects(): Promise<ProjectWithCounts[]> {
    return this.get<ProjectWithCounts[]>('/projects')
  }

  async getProject(projectId: string): Promise<ProjectWithSessions> {
    return this.get<ProjectWithSessions>(`/projects/${projectId}`)
  }

  async getProjectStats(projectId: string): Promise<ProjectStats> {
    return this.get<ProjectStats>(`/projects/${projectId}/stats`)
  }

  async updateProject(projectId: string, data: { name?: string; agentInactivityTimeoutMinutes?: number | null; closeSessionWhenEmpty?: boolean; showParticipantCodes?: boolean }): Promise<Project> {
    return this.request<Project>(`/projects/${projectId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    })
  }

  async deleteProject(projectId: string): Promise<DeleteResponse> {
    return this.delete<DeleteResponse>(`/projects/${projectId}`)
  }

  /**
   * Update public project configuration
   */
  async updateProjectPublicConfig(
    projectId: string,
    data: UpdatePublicConfigDto
  ): Promise<ProjectWithPublicConfig> {
    return this.request<ProjectWithPublicConfig>(
      `/projects/${projectId}/public-config`,
      {
        method: 'PATCH',
        body: JSON.stringify(data),
      }
    )
  }

  /**
   * Get public link for a project
   */
  async getProjectPublicLink(projectId: string): Promise<PublicLinkResponse> {
    return this.get<PublicLinkResponse>(`/projects/${projectId}/public-link`)
  }

  // ============================================================================
  // Public Project API (No auth required)
  // ============================================================================

  /**
   * Get public project info by token (no auth required)
   * Used for the waiting screen before joining
   */
  async getPublicProject(publicToken: string): Promise<PublicProjectInfo> {
    const url = `${this.getBaseUrl()}/p/${publicToken}`
    const response = await fetch(url)

    if (!response.ok) {
      let errorData: ApiError
      try {
        errorData = await response.json()
      } catch {
        errorData = {
          statusCode: response.status,
          timestamp: new Date().toISOString(),
          path: `/p/${publicToken}`,
          message: response.statusText,
        }
      }
      throw errorData
    }

    return response.json()
  }

  /**
   * Join a public project (no auth required) - BLOCKING/DEPRECATED
   * Creates session, deploys agent, waits for ready, creates invitation
   * Returns invitation token for redirect to /join/:invitationToken
   * @deprecated Use startJoinPublicProject with subscribeToJoinProgress instead
   */
  async joinPublicProject(publicToken: string): Promise<JoinPublicProjectResponse> {
    const url = `${this.getBaseUrl()}/p/${publicToken}/join`
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
    })

    if (!response.ok) {
      let errorData: ApiError
      try {
        errorData = await response.json()
      } catch {
        errorData = {
          statusCode: response.status,
          timestamp: new Date().toISOString(),
          path: `/p/${publicToken}/join`,
          message: response.statusText,
        }
      }
      throw errorData
    }

    return response.json()
  }

  /**
   * Start joining a public project (no auth required) - NON-BLOCKING
   * Creates session and deploys agent, returns immediately with sessionId
   * Poll getJoinProgress for status updates
   */
  async startJoinPublicProject(publicToken: string): Promise<StartJoinPublicProjectResponse> {
    const url = `${this.getBaseUrl()}/p/${publicToken}/start-join`
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
    })

    if (!response.ok) {
      let errorData: ApiError
      try {
        errorData = await response.json()
      } catch {
        errorData = {
          statusCode: response.status,
          timestamp: new Date().toISOString(),
          path: `/p/${publicToken}/start-join`,
          message: response.statusText,
        }
      }
      throw errorData
    }

    return response.json()
  }

  /**
   * Get join progress status (no auth required) - POLLING
   * Returns current step, status, and invitationToken when complete
   */
  async getJoinProgress(publicToken: string, sessionId: string): Promise<JoinProgressResponse> {
    const url = `${this.getBaseUrl()}/p/${publicToken}/join/${sessionId}/status`
    const response = await fetch(url)

    if (!response.ok) {
      let errorData: ApiError
      try {
        errorData = await response.json()
      } catch {
        errorData = {
          statusCode: response.status,
          timestamp: new Date().toISOString(),
          path: `/p/${publicToken}/join/${sessionId}/status`,
          message: response.statusText,
        }
      }
      throw errorData
    }

    return response.json()
  }

  /**
   * Subscribe to join progress events via SSE (no auth required)
   * Events: join.session_created, join.agent_deploying, join.agent_starting,
   *         join.agent_ready, join.invitation_created, join.complete, join.failed
   * Returns cleanup function to close the EventSource connection.
   * @deprecated Use getJoinProgress polling instead for more reliable updates
   */
  subscribeToJoinProgress(
    publicToken: string,
    sessionId: string,
    onEvent: (event: SessionEvent) => void,
    onError?: (error: Event) => void
  ): () => void {
    const url = `${this.getBaseUrl()}/p/${publicToken}/join/${sessionId}/events`

    // No auth needed for public endpoints
    const eventSource = new EventSource(url)

    eventSource.onmessage = (e) => {
      try {
        const event: SessionEvent = JSON.parse(e.data)
        onEvent(event)
      } catch (err) {
        console.error('[ApiClient] Failed to parse join progress event:', err)
      }
    }

    eventSource.onerror = (e) => {
      console.error('[ApiClient] Join progress SSE connection error:', e)
      if (onError) {
        onError(e)
      }
    }

    // Return cleanup function
    return () => {
      eventSource.close()
    }
  }

  // ============================================================================
  // Sessions API
  // ============================================================================

  async createSession(
    projectId: string,
    data: CreateSessionDto = {}
  ): Promise<SessionWithRoom> {
    return this.post<SessionWithRoom>(`/projects/${projectId}/sessions`, data)
  }

  async listSessions(
    projectId: string,
    query: QuerySessionsDto = {}
  ): Promise<PaginatedResponse<SessionListItem>> {
    const params = new URLSearchParams()

    if (query.status) params.append('status', query.status)
    if (query.search) params.append('search', query.search)
    if (query.skip !== undefined) params.append('skip', query.skip.toString())
    if (query.take !== undefined) params.append('take', query.take.toString())

    const queryString = params.toString()
    const path = `/projects/${projectId}/sessions${queryString ? `?${queryString}` : ''}`

    return this.get<PaginatedResponse<SessionListItem>>(path)
  }

  async getSession(sessionId: string): Promise<SessionDetail> {
    return this.get<SessionDetail>(`/sessions/${sessionId}`)
  }

  async createJoinToken(
    sessionId: string,
    data: CreateTokenDto
  ): Promise<JoinTokenResponse> {
    return this.post<JoinTokenResponse>(
      `/sessions/${sessionId}/joinToken`,
      data
    )
  }

  async getTimeline(
    sessionId: string,
    skip?: number,
    take?: number
  ): Promise<Timeline> {
    const params = new URLSearchParams()
    if (skip !== undefined) params.append('skip', skip.toString())
    if (take !== undefined) params.append('take', take.toString())

    const queryString = params.toString()
    const path = `/sessions/${sessionId}/timeline${queryString ? `?${queryString}` : ''}`

    return this.get<Timeline>(path)
  }

  async updateSession(sessionId: string, data: { name?: string; closeWhenEmpty?: boolean | null }): Promise<SessionDetail> {
    return this.request<SessionDetail>(`/sessions/${sessionId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    })
  }

  async closeSession(sessionId: string): Promise<DeleteResponse> {
    return this.request<DeleteResponse>(`/sessions/${sessionId}/close`, {
      method: 'PATCH',
    })
  }

  async deleteSession(sessionId: string): Promise<DeleteResponse> {
    return this.delete<DeleteResponse>(`/sessions/${sessionId}`)
  }

  // ============================================================================
  // Agents API
  // ============================================================================

  /**
   * The agents you can deploy: built-ins, your uploads, and uploads shared
   * with a project you are in (only with `projectId`, when given).
   */
  async getAgentTypes(projectId?: string): Promise<AgentType[]> {
    return this.get<AgentType[]>(projectId ? `/agent-types?projectId=${encodeURIComponent(projectId)}` : '/agent-types')
  }

  async getAgentShares(agentTypeId: string): Promise<AgentShares> {
    return this.get<AgentShares>(`/agent-types/${agentTypeId}/shares`)
  }

  async updateAgentShares(agentTypeId: string, projectIds: string[]): Promise<{ projectIds: string[] }> {
    return this.request<{ projectIds: string[] }>(`/agent-types/${agentTypeId}/shares`, {
      method: 'PUT',
      body: JSON.stringify({ projectIds }),
    })
  }

  /** Voices and languages the active TTS provider can synthesize. */
  async getTtsCapabilities(): Promise<TtsCapabilities> {
    return this.get<TtsCapabilities>('/tts/capabilities')
  }

  async createAgent(
    sessionId: string,
    data: CreateAgentDto
  ): Promise<AgentInstance> {
    return this.post<AgentInstance>(`/sessions/${sessionId}/agents`, data)
  }

  async getAgent(agentId: string): Promise<AgentWithPodStatus> {
    return this.get<AgentWithPodStatus>(`/agents/${agentId}`)
  }

  async getAgentLogs(agentId: string): Promise<string> {
    // Get JWT token from localStorage
    const token = localStorage.getItem('grace_auth_token')

    // Build headers with Authorization
    const headers: Record<string, string> = {}
    if (token) {
      headers['Authorization'] = `Bearer ${token}`
    }

    const response = await fetch(`${this.getBaseUrl()}/agents/${agentId}/logs`, {
      headers,
    })

    // Handle 401 Unauthorized - redirect to login
    if (response.status === 401) {
      localStorage.removeItem('grace_auth_token')
      localStorage.removeItem('grace_user')
      if (window.location.pathname !== '/login') {
        window.location.href = '/login'
      }
      throw new Error('Session expired. Please login again.')
    }

    if (!response.ok) {
      throw new Error(`Failed to fetch agent logs: ${response.statusText}`)
    }

    return response.text()
  }

  async stopAgent(agentId: string): Promise<DeleteResponse> {
    return this.delete<DeleteResponse>(`/agents/${agentId}`)
  }

  async deleteAgent(agentId: string): Promise<DeleteResponse> {
    return this.delete<DeleteResponse>(`/agents/${agentId}/permanent`)
  }

  async restartAgent(agentId: string): Promise<AgentInstance> {
    return this.post<AgentInstance>(`/agents/${agentId}/restart`)
  }

  // ============================================================================
  // Participant Management
  // ============================================================================

  async registerParticipant(sessionId: string, name: string): Promise<RegisterParticipantResponse> {
    return this.post<RegisterParticipantResponse>(`/sessions/${sessionId}/participants`, { name })
  }

  async listParticipants(sessionId: string): Promise<Participant[]> {
    return this.get<Participant[]>(`/sessions/${sessionId}/participants`)
  }

  async getParticipantConnectionInfo(participantId: string): Promise<ParticipantConnectionInfoResponse> {
    return this.get<ParticipantConnectionInfoResponse>(`/participants/${participantId}/connection-info`)
  }

  async removeParticipant(participantId: string): Promise<DeleteResponse> {
    return this.delete<DeleteResponse>(`/participants/${participantId}`)
  }

  /**
   * Send heartbeat to update participant presence.
   * Uses a custom auth token (participant JWT) instead of the organizer token.
   */
  async participantHeartbeat(authToken: string): Promise<{ success: boolean; lastSeenAt: string }> {
    const response = await fetch(`${this.getBaseUrl()}/participants/heartbeat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${authToken}`,
      },
    })

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Heartbeat failed' }))
      throw error
    }

    return response.json()
  }

  /**
   * Fetch message history for a participant.
   * Uses a custom auth token (participant JWT) instead of the organizer token.
   *
   * By default, excludes debug/processing messages for a cleaner chat experience.
   * Set includeDebug: true to include debug messages.
   */
  async getParticipantMessages(
    sessionId: string,
    authToken: string,
    options: {
      limit?: number
      cursor?: string
      before?: string  // ISO timestamp - load messages before this time (for pagination)
      includeDebug?: boolean  // Include debug/processing messages (default: false)
    } = {}
  ): Promise<MessagesResponse> {
    const params = new URLSearchParams()
    if (options.limit) params.append('limit', options.limit.toString())
    if (options.cursor) params.append('cursor', options.cursor)
    if (options.before) params.append('before', options.before)
    // By default, exclude debug messages for cleaner chat experience
    params.append('include_debug', options.includeDebug ? 'true' : 'false')

    const queryString = params.toString()
    const path = `/sessions/${sessionId}/messages${queryString ? `?${queryString}` : ''}`

    const response = await fetch(`${this.getBaseUrl()}${path}`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${authToken}`,
      },
    })

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Failed to fetch messages' }))
      throw error
    }

    return response.json()
  }

  // ============================================================================
  // Invitations API
  // ============================================================================

  async createInvitation(
    sessionId: string,
    data: CreateInvitationDto
  ): Promise<CreateInvitationResponse> {
    return this.post<CreateInvitationResponse>(
      `/sessions/${sessionId}/invitations`,
      data
    )
  }

  async listInvitations(sessionId: string): Promise<Invitation[]> {
    return this.get<Invitation[]>(`/sessions/${sessionId}/invitations`)
  }

  async getInvitation(invitationId: string): Promise<Invitation> {
    return this.get<Invitation>(`/invitations/${invitationId}`)
  }

  async revokeInvitation(invitationId: string): Promise<DeleteResponse> {
    return this.delete<DeleteResponse>(`/invitations/${invitationId}/revoke`)
  }

  async deleteInvitation(invitationId: string): Promise<DeleteResponse> {
    return this.delete<DeleteResponse>(`/invitations/${invitationId}`)
  }

  // ============================================================================
  // Public Invitation API (No auth required)
  // ============================================================================

  /**
   * Get public invitation details by token (no auth required)
   */
  async getPublicInvitation(token: string): Promise<InvitationDetails> {
    const url = `${this.getBaseUrl()}/join/${token}`
    const response = await fetch(url)

    if (!response.ok) {
      let errorData: ApiError
      try {
        errorData = await response.json()
      } catch {
        errorData = {
          statusCode: response.status,
          timestamp: new Date().toISOString(),
          path: `/join/${token}`,
          message: response.statusText,
        }
      }
      throw errorData
    }

    return response.json()
  }

  /**
   * Accept invitation and join session (no auth required)
   */
  async acceptInvitation(token: string): Promise<AcceptInvitationResponse> {
    const url = `${this.getBaseUrl()}/join/${token}/accept`
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
    })

    if (!response.ok) {
      let errorData: ApiError
      try {
        errorData = await response.json()
      } catch {
        errorData = {
          statusCode: response.status,
          timestamp: new Date().toISOString(),
          path: `/join/${token}/accept`,
          message: response.statusText,
        }
      }
      throw errorData
    }

    return response.json()
  }

  /**
   * Rejoin an already accepted invitation (no auth required)
   */
  async rejoinInvitation(token: string): Promise<AcceptInvitationResponse> {
    const url = `${this.getBaseUrl()}/join/${token}/rejoin`
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
    })

    if (!response.ok) {
      let errorData: ApiError
      try {
        errorData = await response.json()
      } catch {
        errorData = {
          statusCode: response.status,
          timestamp: new Date().toISOString(),
          path: `/join/${token}/rejoin`,
          message: response.statusText,
        }
      }
      throw errorData
    }

    return response.json()
  }

  // ============================================================================
  // Messages API
  // ============================================================================

  async getSessionMessages(
    sessionId: string,
    options: {
      cursor?: string
      limit?: number
      before?: string
      includeDebug?: boolean
    } = {}
  ): Promise<MessagesResponse> {
    // Create unique key for request deduplication
    const requestKey = `messages-${sessionId}-${options.cursor || 'initial'}-${options.limit || 50}-${options.includeDebug ? 'debug' : 'nodebug'}`

    // Return existing pending request if one exists
    if (this.pendingRequests.has(requestKey)) {
      console.debug('[ApiClient] Returning cached request for', requestKey)
      return this.pendingRequests.get(requestKey)!
    }

    const params = new URLSearchParams()

    if (options.cursor) params.append('cursor', options.cursor)
    if (options.limit) params.append('limit', options.limit.toString())
    if (options.before) params.append('before', options.before)
    if (options.includeDebug) params.append('include_debug', 'true')

    const queryString = params.toString()
    const path = `/sessions/${sessionId}/messages${queryString ? `?${queryString}` : ''}`

    const promise = this.get<MessagesResponse>(path)
      .finally(() => {
        // Clean up after request completes (success or failure)
        this.pendingRequests.delete(requestKey)
        console.debug('[ApiClient] Cleaned up request cache for', requestKey)
      })

    this.pendingRequests.set(requestKey, promise)
    return promise
  }

  async getLatestMessages(
    sessionId: string,
    since: string
  ): Promise<LatestMessagesResponse> {
    return this.get<LatestMessagesResponse>(
      `/sessions/${sessionId}/messages/latest?since=${encodeURIComponent(since)}`
    )
  }

  /**
   * Download transcript for a session as a JSON file.
   * Triggers a browser download of the complete conversation transcript.
   */
  /**
   * Get the distinct messageType values present in a session, with counts.
   * Used by the transcript download picker.
   */
  async getTranscriptMessageTypes(
    sessionId: string,
  ): Promise<{ sessionId: string; types: Array<{ messageType: string; count: number }> }> {
    return this.request(`/sessions/${sessionId}/transcript/types`)
  }

  async downloadTranscript(
    sessionId: string,
    options?: {
      includeDebug?: boolean
      includeMetadata?: boolean
      includeDeliverables?: boolean
      mode?: 'transcript' | 'verdicts' | 'full' | 'custom'
      types?: string[]
    }
  ): Promise<void> {
    const params = new URLSearchParams()
    if (options?.includeDebug) params.append('includeDebug', 'true')
    if (options?.includeMetadata) params.append('includeMetadata', 'true')
    if (options?.includeDeliverables === false) params.append('includeDeliverables', 'false')
    if (options?.mode) params.append('mode', options.mode)
    if (options?.types && options.types.length > 0) params.append('types', options.types.join(','))

    const queryString = params.toString()
    const path = `/sessions/${sessionId}/transcript${queryString ? `?${queryString}` : ''}`

    // Get JWT token from localStorage
    const token = localStorage.getItem('stella_auth_token') || localStorage.getItem('grace_auth_token')

    const headers: Record<string, string> = {}
    if (token) {
      headers['Authorization'] = `Bearer ${token}`
    }

    const response = await fetch(`${this.getBaseUrl()}${path}`, {
      method: 'GET',
      headers,
    })

    if (!response.ok) {
      let errorData: any
      try {
        errorData = await response.json()
      } catch {
        errorData = {
          statusCode: response.status,
          message: response.statusText,
        }
      }
      throw errorData
    }

    // Get filename from Content-Disposition header or generate a default
    const contentDisposition = response.headers.get('Content-Disposition')
    let filename = `transcript-${sessionId}.json`
    if (contentDisposition) {
      const match = contentDisposition.match(/filename="(.+)"/)
      if (match) {
        filename = match[1]
      }
    }

    // Trigger browser download
    const blob = await response.blob()
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  /**
   * Download the project's survey export (#292): one CSV row per participant,
   * across every survey version. Same auth-header + blob-download approach as
   * downloadTranscript, since the browser can't send an Authorization header
   * for a plain link click.
   */
  async downloadSurveyExport(projectId: string): Promise<void> {
    const token = localStorage.getItem('stella_auth_token') || localStorage.getItem('grace_auth_token')
    const headers: Record<string, string> = {}
    if (token) {
      headers['Authorization'] = `Bearer ${token}`
    }

    const response = await fetch(`${this.getBaseUrl()}/projects/${projectId}/survey/export`, {
      method: 'GET',
      headers,
    })

    if (!response.ok) {
      let errorData: any
      try {
        errorData = await response.json()
      } catch {
        errorData = {
          statusCode: response.status,
          message: response.statusText,
        }
      }
      throw errorData
    }

    const contentDisposition = response.headers.get('Content-Disposition')
    let filename = `survey-export-${projectId}.csv`
    if (contentDisposition) {
      const match = contentDisposition.match(/filename="(.+)"/)
      if (match) {
        filename = match[1]
      }
    }

    const blob = await response.blob()
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  /**
   * Restore a full-system backup bundle (#378), OVERWRITING all existing data.
   *
   * SystemAdmin-only. `confirmOverwrite` is always sent true — the caller must
   * gate this behind an explicit user confirmation before invoking. Uploads via
   * multipart FormData (the browser sets the multipart boundary, so no manual
   * Content-Type); the JWT rides in the Authorization header, and the optional
   * decrypt passphrase in a header (never the URL).
   */
  async importBackup(
    file: File,
    options?: { allowKeyMismatch?: boolean; passphrase?: string },
  ): Promise<BackupImportReport> {
    const params = new URLSearchParams({ confirmOverwrite: 'true' })
    if (options?.allowKeyMismatch) params.append('allowKeyMismatch', 'true')

    const token =
      localStorage.getItem('stella_auth_token') ||
      localStorage.getItem('grace_auth_token')

    const headers: Record<string, string> = {}
    if (token) {
      headers['Authorization'] = `Bearer ${token}`
    }
    if (options?.passphrase) {
      headers['X-Backup-Passphrase'] = options.passphrase
    }

    const form = new FormData()
    form.append('file', file)

    const response = await fetch(
      `${this.getBaseUrl()}/admin/backup/import?${params.toString()}`,
      { method: 'POST', headers, body: form },
    )

    if (!response.ok) {
      let errorData: any
      try {
        errorData = await response.json()
      } catch {
        errorData = {
          statusCode: response.status,
          message: response.statusText,
        }
      }
      throw errorData
    }

    return response.json()
  }

  // ============================================================================
  // Listener Monitoring API
  // ============================================================================

  async getListenerStatus(sessionId: string): Promise<ListenerStatus> {
    return this.get<ListenerStatus>(`/sessions/${sessionId}/listener-status`)
  }

  /**
   * Get listener status for multiple sessions in a single request.
   * Reduces N requests to 1, dramatically improving performance with many active sessions.
   * Includes request deduplication to prevent pileup when responses are slow.
   */
  async getBatchListenerStatus(sessionIds: string[]): Promise<ListenerStatus[]> {
    if (sessionIds.length === 0) return []

    // Create unique key for request deduplication based on sorted session IDs
    const requestKey = `batch-listener-${sessionIds.sort().join(',')}`

    // Return existing pending request if one exists (prevents pileup)
    if (this.pendingRequests.has(requestKey)) {
      console.debug('[ApiClient] Returning cached batch listener request')
      return this.pendingRequests.get(requestKey)!
    }

    const promise = this.post<ListenerStatus[]>(
      '/sessions/listener-status/batch',
      { sessionIds }
    ).finally(() => {
      this.pendingRequests.delete(requestKey)
    })

    this.pendingRequests.set(requestKey, promise)
    return promise
  }

  async getMonitoringLogs(sessionId?: string): Promise<MonitoringLogsResponse> {
    const params = sessionId ? `?sessionId=${sessionId}` : ''
    return this.get<MonitoringLogsResponse>(`/monitoring/logs${params}`)
  }

  // ============================================================================
  // Network Info API
  // ============================================================================

  async getNetworkInfo(): Promise<NetworkInfoResponse> {
    return this.get<NetworkInfoResponse>('/network-info')
  }

  // ============================================================================
  // SSE Session Events API
  // ============================================================================

  /**
   * Subscribe to real-time session events (agent ready, failed, etc.)
   * Returns cleanup function to close the EventSource connection.
   */
  subscribeToSessionEvents(
    sessionId: string,
    onEvent: (event: SessionEvent) => void,
    onError?: (error: Event) => void
  ): () => void {
    const url = `${this.getBaseUrl()}/sessions/${sessionId}/events`

    // Get auth token
    const token = localStorage.getItem('stella_auth_token') || localStorage.getItem('grace_auth_token')

    // For SSE, we need to pass auth token via query param since EventSource doesn't support headers
    const urlWithAuth = token ? `${url}?token=${encodeURIComponent(token)}` : url

    const eventSource = new EventSource(urlWithAuth)

    eventSource.onmessage = (e) => {
      try {
        const event: SessionEvent = JSON.parse(e.data)
        onEvent(event)
      } catch (err) {
        console.error('[ApiClient] Failed to parse SSE event:', err)
      }
    }

    eventSource.onerror = (e) => {
      console.error('[ApiClient] SSE connection error:', e)
      if (onError) {
        onError(e)
      }
    }

    // Return cleanup function
    return () => {
      eventSource.close()
    }
  }

  /**
   * Subscribe to real-time project events (session created, closed, deleted).
   * Used by SessionsDashboard for real-time updates when new participants join.
   * Returns cleanup function to close the EventSource connection.
   */
  subscribeToProjectEvents(
    projectId: string,
    onEvent: (event: ProjectSessionEvent) => void,
    onError?: (error: Event) => void,
    onOpen?: () => void
  ): () => void {
    const url = `${this.getBaseUrl()}/projects/${projectId}/sessions/events`

    // Get auth token
    const token = localStorage.getItem('stella_auth_token') || localStorage.getItem('grace_auth_token')

    // For SSE, we need to pass auth token via query param since EventSource doesn't support headers
    const urlWithAuth = token ? `${url}?token=${encodeURIComponent(token)}` : url

    const eventSource = new EventSource(urlWithAuth)

    eventSource.onopen = () => {
      console.log(`[ApiClient] SSE connection opened for project ${projectId}`)
      onOpen?.()
    }

    eventSource.onmessage = (e) => {
      try {
        const event: ProjectSessionEvent = JSON.parse(e.data)
        onEvent(event)
      } catch (err) {
        console.error('[ApiClient] Failed to parse project SSE event:', err)
      }
    }

    eventSource.onerror = (e) => {
      console.error('[ApiClient] Project SSE connection error:', e)
      onError?.(e)
    }

    // Return cleanup function
    return () => {
      console.log(`[ApiClient] Closing SSE connection for project ${projectId}`)
      eventSource.close()
    }
  }

  // ============================================================================
  // Project Metrics API
  // ============================================================================

  /**
   * Get current metrics snapshot for a project.
   * Includes session counts, agent status, participant counts, and message stats.
   */
  async getProjectMetrics(projectId: string): Promise<ProjectMetrics> {
    return this.request<ProjectMetrics>(`/metrics/projects/${projectId}`)
  }

  /**
   * Subscribe to real-time project metrics via SSE.
   * Receives updates every 5 seconds or immediately when data changes.
   * Returns cleanup function to close the EventSource connection.
   */
  subscribeToProjectMetrics(
    projectId: string,
    onData: (metrics: ProjectMetrics) => void,
    onError?: (error: Event) => void,
    onOpen?: () => void
  ): () => void {
    const url = `${this.getBaseUrl()}/metrics/projects/${projectId}/stream`

    // Get auth token
    const token = localStorage.getItem('stella_auth_token') || localStorage.getItem('grace_auth_token')

    // For SSE, we need to pass auth token via query param since EventSource doesn't support headers
    const urlWithAuth = token ? `${url}?token=${encodeURIComponent(token)}` : url

    const eventSource = new EventSource(urlWithAuth)

    eventSource.onopen = () => {
      console.log(`[ApiClient] Metrics SSE connection opened for project ${projectId}`)
      onOpen?.()
    }

    eventSource.onmessage = (e) => {
      try {
        const metrics: ProjectMetrics = JSON.parse(e.data)
        onData(metrics)
      } catch (err) {
        console.error('[ApiClient] Failed to parse metrics SSE event:', err)
      }
    }

    eventSource.onerror = (e) => {
      console.error('[ApiClient] Metrics SSE connection error:', e)
      onError?.(e)
    }

    // Return cleanup function
    return () => {
      console.log(`[ApiClient] Closing metrics SSE connection for project ${projectId}`)
      eventSource.close()
    }
  }

  // ============================================================================
  // Custom Agent Upload API
  // ============================================================================

  /**
   * Upload a custom agent package (zip file).
   */
  async uploadAgentPackage(file: File): Promise<AgentUploadResponse> {
    const formData = new FormData()
    formData.append('file', file)

    const token = localStorage.getItem('stella_auth_token') || localStorage.getItem('grace_auth_token')

    const headers: Record<string, string> = {}
    if (token) {
      headers['Authorization'] = `Bearer ${token}`
    }

    const response = await fetch(`${this.getBaseUrl()}/agent-types/upload`, {
      method: 'POST',
      headers,
      body: formData,
    })

    if (!response.ok) {
      const error = await response.json()
      throw error
    }

    return response.json()
  }

  /**
   * Get the current user's custom agents.
   */
  async getMyAgents(): Promise<CustomAgentType[]> {
    return this.get<CustomAgentType[]>('/agent-types/my-agents')
  }

  /**
   * Trigger a build for a custom agent.
   */
  async triggerAgentBuild(agentTypeId: string): Promise<AgentBuildResponse> {
    return this.post<AgentBuildResponse>(`/agent-types/${agentTypeId}/build`)
  }

  /**
   * Get build status for an agent.
   */
  async getAgentBuildStatus(agentTypeId: string): Promise<AgentBuildStatus | null> {
    return this.get<AgentBuildStatus | null>(`/agent-types/${agentTypeId}/build-status`)
  }

  /**
   * Get build history for an agent.
   */
  async getAgentBuildHistory(agentTypeId: string): Promise<AgentBuildStatus[]> {
    return this.get<AgentBuildStatus[]>(`/agent-types/${agentTypeId}/build-history`)
  }

  /**
   * Delete a custom agent.
   */
  async deleteCustomAgent(agentTypeId: string): Promise<{ success: boolean; stoppedAgents: number }> {
    return this.post<{ success: boolean; stoppedAgents: number }>(`/agent-types/${agentTypeId}/delete`)
  }

  /**
   * Subscribe to build logs via SSE.
   * Returns cleanup function to close the EventSource connection.
   */
  subscribeToBuildLogs(
    agentTypeId: string,
    onLog: (data: { status: string; output?: string; errorMessage?: string }) => void,
    onError?: (error: Event) => void
  ): () => void {
    const url = `${this.getBaseUrl()}/agent-types/${agentTypeId}/build-logs`
    const token = localStorage.getItem('stella_auth_token') || localStorage.getItem('grace_auth_token')
    const urlWithAuth = token ? `${url}?token=${encodeURIComponent(token)}` : url

    const eventSource = new EventSource(urlWithAuth)

    // The backend sends each MessageEvent's `type` as a named SSE `event:`
    // line ("status" for the initial connected/no_build ping, "build" for
    // real polls). A named event never reaches `onmessage` - only an
    // unnamed/default one does - so this has to listen on "build" directly,
    // not just onmessage, or every real update is silently dropped.
    const handleBuildEvent = (e: MessageEvent) => {
      try {
        if (e.data && e.data !== 'connected' && e.data !== 'no_build') {
          const data = JSON.parse(e.data)
          onLog(data)
        }
      } catch (err) {
        console.error('[ApiClient] Failed to parse build log event:', err)
      }
    }
    eventSource.addEventListener('build', handleBuildEvent)
    eventSource.onmessage = handleBuildEvent

    eventSource.onerror = (e) => {
      console.error('[ApiClient] Build log SSE connection error:', e)
      if (onError) {
        onError(e)
      }
    }

    return () => {
      eventSource.close()
    }
  }

  // ============================================================================
  // Survey Templates API (#1184)
  // ============================================================================

  /** Templates I own and templates shared with me, newest first. */
  async listSurveyTemplates(): Promise<SurveyTemplate[]> {
    return this.get<SurveyTemplate[]>('/survey-templates')
  }

  async getSurveyTemplate(id: string): Promise<SurveyTemplate> {
    return this.get<SurveyTemplate>(`/survey-templates/${id}`)
  }

  async createSurveyTemplate(data: CreateSurveyTemplateDto): Promise<SurveyTemplate> {
    return this.post<SurveyTemplate>('/survey-templates', data)
  }

  /**
   * Saves an edit based on `baseVersion`. If someone saved since, the server
   * answers 409 with the current version; that is rethrown as a
   * SurveySaveConflict (statusCode 409) so the editor can offer to reload.
   */
  async updateSurveyTemplate(id: string, data: UpdateSurveyTemplateDto): Promise<SurveyTemplate> {
    return this.withConflict(() =>
      this.request<SurveyTemplate>(`/survey-templates/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    )
  }

  async deleteSurveyTemplate(id: string): Promise<DeleteResponse> {
    return this.delete<DeleteResponse>(`/survey-templates/${id}`)
  }

  async duplicateSurveyTemplate(id: string): Promise<SurveyTemplate> {
    return this.post<SurveyTemplate>(`/survey-templates/${id}/duplicate`)
  }

  /** Shares with a registered user by email; sharing again changes the role. */
  async shareSurveyTemplate(id: string, email: string, role: SurveyShareRole): Promise<SurveyTemplate> {
    return this.post<SurveyTemplate>(`/survey-templates/${id}/shares`, { email, role })
  }

  async updateSurveyTemplateShare(id: string, userId: string, role: SurveyShareRole): Promise<SurveyTemplate> {
    return this.request<SurveyTemplate>(`/survey-templates/${id}/shares/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    })
  }

  async unshareSurveyTemplate(id: string, userId: string): Promise<{ message: string }> {
    return this.delete<{ message: string }>(`/survey-templates/${id}/shares/${userId}`)
  }

  // ─── A project's own copy (#1184) ─────────────────────────────────────

  /** The project's survey copy, or null when it has none. */
  async getProjectSurvey(projectId: string): Promise<ProjectSurvey | null> {
    try {
      const s = await this.get<ProjectSurvey | null | Record<string, never>>(`/projects/${projectId}/survey`)
      return s && 'id' in s ? (s as ProjectSurvey) : null
    } catch (err) {
      // Nest answers `null` with an empty body, which isn't valid JSON.
      if (err instanceof SyntaxError) return null
      throw err
    }
  }

  /** Gives the project a copy of a template (replaces any copy it had). */
  async useSurveyTemplateInProject(projectId: string, templateId: string): Promise<ProjectSurvey> {
    return this.post<ProjectSurvey>(`/projects/${projectId}/survey`, { templateId })
  }

  /** Saves the copy. A stale baseVersion is rethrown as a SurveySaveConflict (statusCode 409). */
  async updateProjectSurvey(projectId: string, baseVersion: number, content: SurveyContent): Promise<ProjectSurvey> {
    return this.withConflict(() =>
      this.request<ProjectSurvey>(`/projects/${projectId}/survey`, {
        method: 'PATCH',
        body: JSON.stringify({ baseVersion, content }),
      }),
    )
  }

  /** Moves the copy onto the template's newest version, keeping the project's own changes. */
  async pullProjectSurveyTemplate(projectId: string, baseVersion: number): Promise<PulledProjectSurvey> {
    return this.withConflict(() =>
      this.post<PulledProjectSurvey>(`/projects/${projectId}/survey/pull-template`, { baseVersion }),
    )
  }

  async saveProjectSurveyAsTemplate(projectId: string, name: string): Promise<SurveyTemplate> {
    return this.post<SurveyTemplate>(`/projects/${projectId}/survey/save-as-template`, { name })
  }

  async removeProjectSurvey(projectId: string): Promise<{ message: string }> {
    return this.delete<{ message: string }>(`/projects/${projectId}/survey`)
  }

  // ─── Survey results (#1188) ──────────────────────────────────────────────

  async listSurveyResultsSurveys(projectId: string): Promise<import('../lib/api-types').SurveyResultsSurvey[]> {
    return this.get(`/projects/${projectId}/survey-results/surveys`)
  }

  async getSurveyResults(
    projectId: string,
    filter: { surveyId?: string; from?: string; to?: string } = {},
  ): Promise<import('../lib/api-types').SurveyResults> {
    const params = new URLSearchParams()
    if (filter.surveyId) params.append('surveyId', filter.surveyId)
    if (filter.from) params.append('from', filter.from)
    if (filter.to) params.append('to', filter.to)
    const qs = params.toString()
    return this.get(`/projects/${projectId}/survey-results${qs ? `?${qs}` : ''}`)
  }

  async getSurveyParticipant(projectId: string, runId: string): Promise<import('../lib/api-types').SurveyParticipantDetail> {
    return this.get(`/projects/${projectId}/survey-results/participants/${runId}`)
  }

  async deleteSurveyParticipant(projectId: string, runId: string): Promise<import('../lib/api-types').SurveyParticipantDeleted> {
    return this.delete(`/projects/${projectId}/survey-results/participants/${runId}`)
  }

  private async withConflict<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      const e = err as { statusCode?: number; currentVersion?: number } | null
      if (e && typeof e === 'object' && (e.statusCode === 409 || typeof e.currentVersion === 'number')) {
        throw { ...e, statusCode: 409 }
      }
      throw err
    }
  }

  /** Uploads an image for a survey page (multipart field `file`). */
  async uploadSurveyImage(file: File): Promise<SurveyImageUpload> {
    return this.uploadFile('/survey-images', file)
  }

  /** A new template from a LimeSurvey .lss file, with what did not carry over (#1192). */
  async importLimeSurvey(file: File): Promise<import('../lib/api-types').LssImportResult> {
    return this.uploadFile('/survey-templates/import-lss', file)
  }

  private async uploadFile<T>(path: string, file: File): Promise<T> {
    const token = localStorage.getItem('stella_auth_token') || localStorage.getItem('grace_auth_token')
    const headers: Record<string, string> = {}
    if (token) headers['Authorization'] = `Bearer ${token}`
    const form = new FormData()
    form.append('file', file)
    const response = await fetch(`${this.getBaseUrl()}${path}`, { method: 'POST', headers, body: form })
    if (!response.ok) {
      let errorData: unknown
      try {
        errorData = await response.json()
      } catch {
        errorData = { statusCode: response.status, message: response.statusText }
      }
      throw errorData
    }
    return response.json()
  }

  // ============================================================================
  // Survey runs: the participant side (#1185). No login; the run token in the
  // link is the participant's credential. No organizer token is sent and a
  // 401 never redirects to the login page.
  // ============================================================================

  private async participantRequest<T>(path: string, method: 'GET' | 'POST' = 'GET', body?: unknown): Promise<T> {
    const response = await fetch(`${this.getBaseUrl()}${path}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    if (!response.ok) {
      let errorData: unknown
      try {
        errorData = await response.json()
      } catch {
        errorData = { statusCode: response.status, message: response.statusText }
      }
      throw errorData
    }
    return response.json()
  }

  /** Starts a new survey run for a public link whose project has a survey. */
  async startPublicSurveyRun(publicToken: string, query: Record<string, string> = {}): Promise<{ token: string }> {
    return this.participantRequest(`/p/${encodeURIComponent(publicToken)}/survey`, 'POST', { query })
  }

  /** The invited participant's survey run; the same run every time. */
  async surveyRunForInvitation(invitationToken: string, query: Record<string, string> = {}): Promise<{ token: string }> {
    return this.participantRequest(`/join/${encodeURIComponent(invitationToken)}/survey`, 'POST', { query })
  }

  async getSurveyRun(token: string): Promise<SurveyRunView> {
    return this.participantRequest(`/s/${encodeURIComponent(token)}`)
  }

  async submitSurveyPage(
    token: string,
    pageId: string,
    answers: Record<string, unknown>,
    acknowledged?: boolean,
  ): Promise<SurveySubmitResult> {
    const body: { answers: Record<string, unknown>; acknowledged?: boolean } = { answers }
    if (acknowledged) body.acknowledged = true
    return this.participantRequest(`/s/${encodeURIComponent(token)}/pages/${encodeURIComponent(pageId)}`, 'POST', body)
  }

  async surveyRunBack(token: string): Promise<SurveyRunView> {
    return this.participantRequest(`/s/${encodeURIComponent(token)}/back`, 'POST', {})
  }

  async startSurveySession(token: string): Promise<SurveyRunView> {
    return this.participantRequest(`/s/${encodeURIComponent(token)}/session/start`, 'POST', {})
  }

  async endSurveySession(token: string, ending: SurveySessionEnding): Promise<SurveyRunView> {
    return this.participantRequest(`/s/${encodeURIComponent(token)}/session/end`, 'POST', { ending })
  }

  /** The public URL of a survey image. */
  surveyImageUrl(imageId: string): string {
    return `${this.getBaseUrl()}/survey-images/${encodeURIComponent(imageId)}`
  }

  // ============================================================================
  // Plan Templates API
  // ============================================================================

  /**
   * List all plan templates for the current user.
   */
  async listPlanTemplates(): Promise<PlanTemplate[]> {
    return this.get<PlanTemplate[]>('/plan-templates')
  }

  /**
   * Get a single plan template by ID.
   */
  async getPlanTemplate(id: string): Promise<PlanTemplate> {
    return this.get<PlanTemplate>(`/plan-templates/${id}`)
  }

  /**
   * Create a new plan template.
   */
  async createPlanTemplate(data: CreatePlanTemplateDto): Promise<PlanTemplate> {
    return this.post<PlanTemplate>('/plan-templates', data)
  }

  /**
   * Update an existing plan template.
   */
  async updatePlanTemplate(id: string, data: UpdatePlanTemplateDto): Promise<PlanTemplate> {
    return this.request<PlanTemplate>(`/plan-templates/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    })
  }

  /**
   * Delete a plan template.
   */
  async deletePlanTemplate(id: string): Promise<DeleteResponse> {
    return this.delete<DeleteResponse>(`/plan-templates/${id}`)
  }

  /**
   * Duplicate a plan template.
   */
  async duplicatePlanTemplate(id: string): Promise<PlanTemplate> {
    return this.post<PlanTemplate>(`/plan-templates/${id}/duplicate`)
  }

  /**
   * Generate a plan template using AI.
   */
  async generatePlanTemplate(data: GeneratePlanTemplateDto): Promise<GeneratePlanTemplateResponse> {
    return this.post<GeneratePlanTemplateResponse>('/plan-templates/generate', data)
  }

  // ============================================================================
  // Personas API (agent identity)
  // ============================================================================

  /**
   * List the current user's personas plus the system default, which is returned
   * last so a picker shows authored identities first and the fallback as a floor.
   */
  async listPersonas(): Promise<Persona[]> {
    return this.get<Persona[]>('/personas')
  }

  async getPersona(id: string): Promise<Persona> {
    return this.get<Persona>(`/personas/${id}`)
  }

  async createPersona(data: CreatePersonaDto): Promise<Persona> {
    return this.post<Persona>('/personas', data)
  }

  /** Rejected with 400 for the system default persona; duplicate it instead. */
  async updatePersona(id: string, data: UpdatePersonaDto): Promise<Persona> {
    return this.request<Persona>(`/personas/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    })
  }

  /** Rejected with 400 for the system default persona. */
  async deletePersona(id: string): Promise<DeleteResponse> {
    return this.delete<DeleteResponse>(`/personas/${id}`)
  }

  async duplicatePersona(id: string): Promise<Persona> {
    return this.post<Persona>(`/personas/${id}/duplicate`)
  }

  // ============================================================================
  // Environment Variable Templates API
  // ============================================================================

  /**
   * List environment variable templates for the current user.
   *
   * IMPORTANT: type-scoped flows (deploy / project / configurator) MUST pass
   * `agentTypeId` — the backend returns ONLY templates for that type (no generic
   * fallthrough). Calling without `agentTypeId` returns every template across
   * types and is intended for the settings management page only.
   */
  async listEnvVarTemplates(agentTypeId?: string): Promise<EnvVarTemplate[]> {
    const query = agentTypeId ? `?agentTypeId=${encodeURIComponent(agentTypeId)}` : ''
    return this.get<EnvVarTemplate[]>(`/env-var-templates${query}`)
  }

  /**
   * Get a single environment variable template by ID.
   */
  async getEnvVarTemplate(id: string): Promise<EnvVarTemplate> {
    return this.get<EnvVarTemplate>(`/env-var-templates/${id}`)
  }

  /**
   * Create a new environment variable template.
   */
  async createEnvVarTemplate(data: CreateEnvVarTemplateDto): Promise<EnvVarTemplate> {
    return this.post<EnvVarTemplate>('/env-var-templates', data)
  }

  /**
   * Update an existing environment variable template.
   */
  async updateEnvVarTemplate(id: string, data: UpdateEnvVarTemplateDto): Promise<EnvVarTemplate> {
    return this.request<EnvVarTemplate>(`/env-var-templates/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    })
  }

  /**
   * Delete an environment variable template.
   */
  async deleteEnvVarTemplate(id: string): Promise<DeleteResponse> {
    return this.delete<DeleteResponse>(`/env-var-templates/${id}`)
  }

  /**
   * Duplicate an environment variable template.
   */
  async duplicateEnvVarTemplate(id: string): Promise<EnvVarTemplate> {
    return this.post<EnvVarTemplate>(`/env-var-templates/${id}/duplicate`)
  }

  // ============================================================================
  // Agent Configurations API
  // ============================================================================

  async listAgentConfigurations(agentTypeId?: string): Promise<AgentConfiguration[]> {
    const query = agentTypeId ? `?agentTypeId=${encodeURIComponent(agentTypeId)}` : ''
    return this.get<AgentConfiguration[]>(`/agent-configurations${query}`)
  }

  async getAgentConfiguration(id: string): Promise<AgentConfiguration> {
    return this.get<AgentConfiguration>(`/agent-configurations/${id}`)
  }

  async createAgentConfiguration(data: CreateAgentConfigurationDto): Promise<AgentConfiguration> {
    return this.post<AgentConfiguration>('/agent-configurations', data)
  }

  async updateAgentConfiguration(id: string, data: UpdateAgentConfigurationDto): Promise<AgentConfiguration> {
    return this.request<AgentConfiguration>(`/agent-configurations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    })
  }

  async deleteAgentConfiguration(id: string): Promise<{ message: string }> {
    return this.delete<{ message: string }>(`/agent-configurations/${id}`)
  }

  async duplicateAgentConfiguration(id: string): Promise<AgentConfiguration> {
    return this.post<AgentConfiguration>(`/agent-configurations/${id}/duplicate`)
  }

  // ============================================================================
  // User Messages API (Inbox)
  // ============================================================================

  /**
   * Get paginated messages for the current user.
   */
  async getMessages(params?: { page?: number; limit?: number }): Promise<PaginatedMessagesResponse> {
    const queryParams = new URLSearchParams()
    if (params?.page) queryParams.append('page', params.page.toString())
    if (params?.limit) queryParams.append('limit', params.limit.toString())
    const query = queryParams.toString()
    return this.get<PaginatedMessagesResponse>(`/user/messages${query ? `?${query}` : ''}`)
  }

  /**
   * Get unread message count for the current user.
   */
  async getUnreadMessageCount(): Promise<UnreadCountResponse> {
    return this.get<UnreadCountResponse>('/user/messages/unread-count')
  }

  /**
   * Mark a message as read.
   */
  async markMessageAsRead(messageId: string): Promise<UserMessage> {
    return this.request<UserMessage>(`/user/messages/${messageId}/read`, {
      method: 'PATCH',
    })
  }

  /**
   * Delete a message.
   */
  async deleteMessage(messageId: string): Promise<void> {
    await this.delete<void>(`/user/messages/${messageId}`)
  }

  /**
   * Subscribe to real-time user notification events via SSE.
   * Events: message.created, message.deleted, unread_count.changed
   * Returns cleanup function to close the EventSource connection.
   */
  subscribeToUserNotifications(
    onEvent: (event: UserNotificationEvent) => void,
    onError?: (error: Event) => void,
    onOpen?: () => void
  ): () => void {
    const url = `${this.getBaseUrl()}/user/messages/events`

    // Get auth token
    const token = localStorage.getItem('stella_auth_token') || localStorage.getItem('grace_auth_token')

    // For SSE, pass auth token via query param since EventSource doesn't support headers
    const urlWithAuth = token ? `${url}?token=${encodeURIComponent(token)}` : url

    const eventSource = new EventSource(urlWithAuth)

    eventSource.onopen = () => {
      console.log('[ApiClient] User notifications SSE connection opened')
      onOpen?.()
    }

    eventSource.onmessage = (e) => {
      try {
        const event: UserNotificationEvent = JSON.parse(e.data)
        onEvent(event)
      } catch (err) {
        console.error('[ApiClient] Failed to parse user notification event:', err)
      }
    }

    eventSource.onerror = (e) => {
      console.error('[ApiClient] User notifications SSE connection error:', e)
      onError?.(e)
    }

    // Return cleanup function
    return () => {
      console.log('[ApiClient] Closing user notifications SSE connection')
      eventSource.close()
    }
  }

  // ============================================================================
  // Project Collaborators API
  // ============================================================================

  /**
   * Get all collaborators and pending invitations for a project.
   */
  async getProjectCollaborators(projectId: string): Promise<ProjectCollaboratorsResponse> {
    return this.get<ProjectCollaboratorsResponse>(`/projects/${projectId}/collaborators`)
  }

  /**
   * Invite a user to collaborate on a project.
   */
  async inviteCollaborator(projectId: string, email: string): Promise<ProjectInvitationResponse> {
    return this.post<ProjectInvitationResponse>(
      `/projects/${projectId}/collaborators/invite`,
      { email }
    )
  }

  /**
   * Remove a collaborator from a project.
   */
  async removeCollaborator(projectId: string, userId: string): Promise<void> {
    await this.delete<void>(`/projects/${projectId}/collaborators/${userId}`)
  }

  /**
   * Cancel a pending invitation.
   */
  async cancelProjectInvitation(invitationId: string): Promise<void> {
    await this.delete<void>(`/project-invitations/${invitationId}`)
  }

  /**
   * Accept a project invitation.
   */
  async acceptProjectInvitation(invitationId: string): Promise<ProjectInvitationResponse> {
    return this.post<ProjectInvitationResponse>(`/project-invitations/${invitationId}/accept`)
  }

  /**
   * Decline a project invitation.
   */
  async declineProjectInvitation(invitationId: string): Promise<void> {
    await this.post<void>(`/project-invitations/${invitationId}/decline`)
  }

  // ============================================================================
  // Admin Dashboard API (System Admin only)
  // ============================================================================

  /**
   * Get current dashboard metrics snapshot.
   * Requires system admin privileges.
   */
  async getAdminDashboardMetrics(): Promise<AdminDashboardMetrics> {
    return this.get<AdminDashboardMetrics>('/admin/dashboard')
  }

  /**
   * Subscribe to real-time admin dashboard metrics via SSE.
   * Updates every 3 seconds.
   * Returns cleanup function to close the EventSource connection.
   */
  subscribeToAdminDashboard(
    onData: (metrics: AdminDashboardMetrics) => void,
    onError?: (error: Event) => void,
    onOpen?: () => void
  ): () => void {
    const url = `${this.getBaseUrl()}/admin/dashboard/stream`
    const token = localStorage.getItem('stella_auth_token') || localStorage.getItem('grace_auth_token')
    const urlWithAuth = token ? `${url}?token=${encodeURIComponent(token)}` : url

    const eventSource = new EventSource(urlWithAuth)

    eventSource.onopen = () => {
      console.log('[ApiClient] Admin dashboard SSE connection opened')
      onOpen?.()
    }

    eventSource.onmessage = (e) => {
      try {
        const metrics: AdminDashboardMetrics = JSON.parse(e.data)
        onData(metrics)
      } catch (err) {
        console.error('[ApiClient] Failed to parse admin dashboard event:', err)
      }
    }

    eventSource.onerror = (e) => {
      console.error('[ApiClient] Admin dashboard SSE connection error:', e)
      onError?.(e)
    }

    return () => {
      console.log('[ApiClient] Closing admin dashboard SSE connection')
      eventSource.close()
    }
  }

  /**
   * Get session activity data for the last 90 days.
   * Used for the GitHub-style activity grid.
   */
  async getSessionActivity(): Promise<SessionActivityDay[]> {
    return this.get<SessionActivityDay[]>('/admin/sessions/activity')
  }

  /**
   * Get all sessions with their current status.
   * Used for the sessions grid visualization.
   */
  async getAllSessions(): Promise<SessionStatusItem[]> {
    return this.get<SessionStatusItem[]>('/admin/sessions')
  }

  /**
   * Measured voice capacity: the newest load-test result per environment and GPU.
   */
  async getCapacityMeasurements(): Promise<CapacityMeasurement[]> {
    return this.get<CapacityMeasurement[]>('/admin/capacity')
  }

  /**
   * Get current server performance metrics.
   */
  async getServerMetrics(): Promise<ServerMetrics> {
    return this.get<ServerMetrics>('/admin/server-metrics')
  }

  /**
   * Subscribe to real-time server metrics via SSE.
   * Updates every 2 seconds.
   * Returns cleanup function to close the EventSource connection.
   */
  subscribeToServerMetrics(
    onData: (metrics: ServerMetrics) => void,
    onError?: (error: Event) => void,
    onOpen?: () => void
  ): () => void {
    const url = `${this.getBaseUrl()}/admin/server-metrics/stream`
    const token = localStorage.getItem('stella_auth_token') || localStorage.getItem('grace_auth_token')
    const urlWithAuth = token ? `${url}?token=${encodeURIComponent(token)}` : url

    const eventSource = new EventSource(urlWithAuth)

    eventSource.onopen = () => {
      console.log('[ApiClient] Server metrics SSE connection opened')
      onOpen?.()
    }

    eventSource.onmessage = (e) => {
      try {
        const metrics: ServerMetrics = JSON.parse(e.data)
        onData(metrics)
      } catch (err) {
        console.error('[ApiClient] Failed to parse server metrics event:', err)
      }
    }

    eventSource.onerror = (e) => {
      console.error('[ApiClient] Server metrics SSE connection error:', e)
      onError?.(e)
    }

    return () => {
      console.log('[ApiClient] Closing server metrics SSE connection')
      eventSource.close()
    }
  }

  /**
   * Get historical usage data for charts.
   * @param days - Number of days to fetch (7, 30, or 90)
   */
  async getUsageHistory(days: number = 30): Promise<HistoricalUsageData[]> {
    return this.get<HistoricalUsageData[]>(`/admin/usage/history?days=${days}`)
  }

  /**
   * List all users with pagination.
   */
  async listAllUsers(page: number = 1, limit: number = 50): Promise<AdminUsersResponse> {
    return this.get<AdminUsersResponse>(`/admin/users?page=${page}&limit=${limit}`)
  }

  /**
   * Verify a user account.
   */
  async verifyUser(userId: string): Promise<AdminUserListItem> {
    return this.request<AdminUserListItem>(`/admin/users/${userId}/verify`, {
      method: 'PATCH',
    })
  }

  /**
   * Toggle system admin status for a user.
   */
  async toggleUserAdminStatus(userId: string, isAdmin: boolean): Promise<AdminUserListItem> {
    return this.request<AdminUserListItem>(`/admin/users/${userId}/admin`, {
      method: 'PATCH',
      body: JSON.stringify({ isAdmin }),
    })
  }

  /**
   * Platform defaults a system admin sets (today: the TTS playback mode).
   */
  async getPlatformSettings(): Promise<PlatformSettings> {
    return this.get<PlatformSettings>('/admin/platform-settings')
  }

  /**
   * Set the platform TTS playback default; null goes back to the built-in default.
   * Applies from the next session; running sessions keep their mode.
   */
  async updatePlatformSettings(ttsPlayback: TtsPlaybackMode | null): Promise<PlatformSettings> {
    return this.request<PlatformSettings>('/admin/platform-settings', {
      method: 'PUT',
      body: JSON.stringify({ ttsPlayback }),
    })
  }

  /**
   * Switch MCP access on or off for every user. Off keeps existing tokens but
   * makes them unusable.
   */
  async setMcpEnabled(mcpEnabled: boolean): Promise<PlatformSettings> {
    return this.request<PlatformSettings>('/admin/platform-settings', {
      method: 'PUT',
      body: JSON.stringify({ mcpEnabled }),
    })
  }

  /**
   * Whether uploaded agents need an admin's approval before they deploy. Off:
   * a user deploys their own upload as soon as it is built.
   */
  async setAgentReviewRequired(agentReviewRequired: boolean): Promise<PlatformSettings> {
    return this.request<PlatformSettings>('/admin/platform-settings', {
      method: 'PUT',
      body: JSON.stringify({ agentReviewRequired }),
    })
  }

  // ============================================================================
  // Agent review API (system admins): Settings → Agent Review
  // ============================================================================

  /** Uploaded agents in one review state; pending ones oldest first. */
  async getAgentReviews(state: AgentReviewState): Promise<AgentReviewItem[]> {
    return this.get<AgentReviewItem[]>(`/admin/agent-types/status/${state}`)
  }

  /** Everything a reviewer looks at for one upload, with its latest builds. */
  async getAgentReview(agentTypeId: string): Promise<AgentReviewDetail> {
    return this.get<AgentReviewDetail>(`/admin/agent-types/${encodeURIComponent(agentTypeId)}`)
  }

  /** Approve an upload so it can deploy. Notes are optional. */
  async approveAgentReview(agentTypeId: string, notes?: string): Promise<AgentReviewItem> {
    return this.request<AgentReviewItem>(`/admin/agent-types/${encodeURIComponent(agentTypeId)}/approve`, {
      method: 'POST',
      body: JSON.stringify({ notes }),
    })
  }

  /** Reject an upload, or withdraw its approval. The uploader sees the reason. */
  async rejectAgentReview(agentTypeId: string, reason: string): Promise<AgentReviewItem> {
    return this.request<AgentReviewItem>(`/admin/agent-types/${encodeURIComponent(agentTypeId)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    })
  }

  // ============================================================================
  // Platform features API
  // ============================================================================

  /** Which optional features are on, for any signed-in user. */
  async getPlatformFeatures(): Promise<PlatformFeatures> {
    return this.get<PlatformFeatures>('/platform/features')
  }

  // ============================================================================
  // MCP access tokens API
  // ============================================================================

  async listAccessTokens(): Promise<AccessToken[]> {
    return this.get<AccessToken[]>('/me/access-tokens')
  }

  /** The response carries the secret; it cannot be fetched again. */
  async createAccessToken(data: CreateAccessTokenRequest): Promise<CreateAccessTokenResponse> {
    return this.post<CreateAccessTokenResponse>('/me/access-tokens', data)
  }

  async revokeAccessToken(id: string): Promise<AccessToken> {
    return this.delete<AccessToken>(`/me/access-tokens/${id}`)
  }

  // ============================================================================
  // Connectors (outside MCP servers your agents may call; STELLA as client)
  // ============================================================================

  async listConnectors(): Promise<Connector[]> {
    return this.get<Connector[]>('/me/connectors')
  }

  async createConnector(data: CreateConnectorRequest): Promise<Connector> {
    return this.post<Connector>('/me/connectors', data)
  }

  async updateConnector(id: string, data: UpdateConnectorRequest): Promise<Connector> {
    return this.request<Connector>(`/me/connectors/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    })
  }

  async deleteConnector(id: string): Promise<{ deleted: true }> {
    return this.delete<{ deleted: true }>(`/me/connectors/${id}`)
  }

  /** Replace the projects a connector is shared with ([] unshares it everywhere). Owner only. */
  async setConnectorShares(id: string, projectIds: string[]): Promise<Connector> {
    return this.request<Connector>(`/me/connectors/${id}/shares`, {
      method: 'PUT',
      body: JSON.stringify({ projectIds }),
    })
  }

  /** Connectors the user may bind when deploying in this project: own + shared with it. */
  async listAvailableConnectors(projectId: string): Promise<AvailableConnector[]> {
    return this.get<AvailableConnector[]>(`/me/connectors/available?projectId=${encodeURIComponent(projectId)}`)
  }

  /** MCP initialize + tools/list against the server; stores the tool list. */
  async testConnector(id: string): Promise<ConnectorTestResult> {
    return this.post<ConnectorTestResult>(`/me/connectors/${id}/test`)
  }

  /** Run one tool as the owner ("Try it"). A failure comes back in the result, not as an error. */
  async callConnectorTool(id: string, tool: string, args: Record<string, unknown>): Promise<ConnectorToolCallResult> {
    return this.post<ConnectorToolCallResult>(
      `/me/connectors/${id}/tools/${encodeURIComponent(tool)}/call`,
      { arguments: args },
    )
  }

  /** The connector's latest calls, newest first. */
  async listConnectorCalls(id: string, limit = 20): Promise<ConnectorCallLogEntry[]> {
    return this.get<ConnectorCallLogEntry[]>(`/me/connectors/${id}/calls?limit=${limit}`)
  }

  // ============================================================================
  // MCP sign-in (consent page, connected apps)
  // ============================================================================

  async getOAuthRequest(id: string): Promise<OAuthAuthorizationRequestView> {
    return this.get<OAuthAuthorizationRequestView>(`/oauth/requests/${encodeURIComponent(id)}`)
  }

  /** Returns where to send the browser: back to the app, with a one-time code. */
  async approveOAuthRequest(id: string, access: AccessTokenAccess): Promise<OAuthRedirect> {
    return this.post<OAuthRedirect>(`/oauth/requests/${encodeURIComponent(id)}/approve`, { access })
  }

  async denyOAuthRequest(id: string): Promise<OAuthRedirect> {
    return this.post<OAuthRedirect>(`/oauth/requests/${encodeURIComponent(id)}/deny`)
  }

  // Secret request links (#1078): secrets entered here, never in an MCP chat.
  async getSecretRequest(token: string): Promise<SecretRequestPage> {
    return this.get<SecretRequestPage>(`/secret-requests/link/${encodeURIComponent(token)}`)
  }

  async previewSecretRequest(token: string, fill: SecretRequestFill): Promise<SecretRequestFillReport> {
    return this.post<SecretRequestFillReport>(`/secret-requests/link/${encodeURIComponent(token)}/preview`, fill)
  }

  async fillSecretRequest(token: string, fill: SecretRequestFill): Promise<SecretRequestFillReport> {
    return this.post<SecretRequestFillReport>(`/secret-requests/link/${encodeURIComponent(token)}/fill`, fill)
  }

  async listConnectedApps(): Promise<ConnectedApp[]> {
    return this.get<ConnectedApp[]>('/me/connected-apps')
  }

  async disconnectApp(id: string): Promise<void> {
    await this.request<void>(`/me/connected-apps/${encodeURIComponent(id)}`, { method: 'DELETE' })
  }

  /** Absolute URL of the MCP endpoint, for client setup instructions. */
  getMcpUrl(): string {
    return new URL(`${this.getBaseUrl().replace(/\/$/, '')}/mcp`, window.location.origin).toString()
  }

  // ============================================================================
  // Agent Analytics API
  // ============================================================================

  async getAgentMetrics(projectId: string, agentSlug: string, from: string, to: string): Promise<import('../lib/api-types').AgentMetricsResponse> {
    return this.get<import('../lib/api-types').AgentMetricsResponse>(
      `/projects/${projectId}/agents/${agentSlug}/metrics?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
    )
  }

  async getSessionAnalytics(projectId: string, sessionId: string): Promise<import('../lib/api-types').SessionAnalyticsResponse> {
    return this.get<import('../lib/api-types').SessionAnalyticsResponse>(`/projects/${projectId}/sessions/${sessionId}/analytics`)
  }

  async getStageDataPoints(projectId: string, agentSlug: string, stageName: string, from: string, to: string): Promise<import('../lib/api-types').StageDataPointsResponse> {
    return this.get<import('../lib/api-types').StageDataPointsResponse>(
      `/projects/${projectId}/agents/${agentSlug}/metrics/stages/${encodeURIComponent(stageName)}/points?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
    )
  }

  async getPlanCompletionSessions(projectId: string, agentSlug: string, from: string, to: string): Promise<import('../lib/api-types').PlanCompletionSessionsResponse> {
    return this.get<import('../lib/api-types').PlanCompletionSessionsResponse>(
      `/projects/${projectId}/agents/${agentSlug}/metrics/plan-completion/sessions?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
    )
  }

  async getMetricsTimeline(projectId: string, agentSlug: string, since: string, stage?: string): Promise<import('../lib/api-types').MetricsTimelineResponse> {
    const params = `since=${encodeURIComponent(since)}${stage ? `&stage=${encodeURIComponent(stage)}` : ''}`
    return this.get<import('../lib/api-types').MetricsTimelineResponse>(
      `/projects/${projectId}/agents/${agentSlug}/metrics/timeline?${params}`
    )
  }

  // ============================================================================
  // Public Status / Health (No auth required)
  // ============================================================================

  async getPublicHealth(): Promise<PublicHealthResponse> {
    const url = `${this.getBaseUrl()}/health/public`
    const response = await fetch(url)
    if (!response.ok) {
      throw {
        statusCode: response.status,
        timestamp: new Date().toISOString(),
        path: '/health/public',
        message: response.statusText,
      } as ApiError
    }
    return response.json()
  }

  async startMediaTest(): Promise<MediaTestSession> {
    const url = `${this.getBaseUrl()}/health/media-test/start`
    const response = await fetch(url, { method: 'POST' })
    if (!response.ok) {
      let message = response.statusText
      try {
        const data = await response.json()
        if (data?.message) message = data.message
      } catch {}
      throw {
        statusCode: response.status,
        timestamp: new Date().toISOString(),
        path: '/health/media-test/start',
        message,
      } as ApiError
    }
    return response.json()
  }
}

// Export singleton instance
export const apiClient = new SessionManagementClient()

// Export class for testing or custom instances
export { SessionManagementClient }
