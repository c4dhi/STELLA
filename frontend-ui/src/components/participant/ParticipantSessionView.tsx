import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { useNavigate } from 'react-router-dom'
import {
  Mic,
  MicOff,
  MessageSquare,
  X,
  LayoutGrid,
  Maximize2,
  Minimize2,
  Subtitles,
  Loader2,
  HelpCircle,
  Clock,
  PhoneOff,
} from 'lucide-react'
import { Room, RoomEvent, Track, RemoteTrack, RemoteTrackPublication, RemoteParticipant, LocalTrackPublication, DisconnectReason } from 'livekit-client'
import TranscriptOverlay from '../face/TranscriptOverlay'
import TeleprompterOverlay from '../face/TeleprompterOverlay'
import VisualizerGallery from '../face/VisualizerGallery'
import VisualizerRenderer from '../face/VisualizerRenderer'
import ListeningStatusCard from './ListeningStatusCard'
import { useSleepMicrophone } from '../face/hooks/useSleepMicrophone'
import { useSleepEvents } from '../face/hooks/useSleepEvents'
import { useStore } from '../../store'
import ParticipantChatPanel from './ParticipantChatPanel'
import SupportModal from './SupportModal'
import ConnectionErrorScreen from './ConnectionErrorScreen'
import SessionCompletedOverlay from './SessionCompletedOverlay'
import { COMPLETION_SCREEN_CAP_MS, completionReadingTimeMs } from '../../lib/completionScreen'
import SessionTimeoutOverlay from './SessionTimeoutOverlay'
import { createAgentReadyGate } from '../../lib/agentReadyGate'
import ConversationEndedOverlay from './ConversationEndedOverlay'
import { TEXT_FACE, VisualizerType, isTextFace } from '../face/types'
import PermissionsModal from './PermissionsModal'
import { checkMicrophonePermission } from '../../lib/mediaDevices'
import TextFace from './TextFace'
import { mergeHistory, liveIdOf, correlationIdOf } from '../../lib/chatHistory'
import { apiClient } from '../../services/ApiClient'
import { determineMessageRole, extractSpeakerInfo } from '../../lib/messageUtils'
import { useTeleprompter } from '../../hooks/useTeleprompter'
import { usePersistedState } from '../../hooks/usePersistedState'
import { applyAgentAudioSilencing } from '../../lib/agentAudio'
import { applyAgentReply } from './agentMessages'
import { announceInteractionMode, createClientChannel, setInteractionModeAttribute, type InteractionMode } from '../../lib/clientChannel'
import type { DeliveryStatus } from '../../lib/types'
import type { SurveySessionEnding } from '../../lib/api-types'

// Message type for participant chat - extends basic message with delivery tracking
export type ParticipantMessageType = 'message' | 'participant_event'

export interface ParticipantMessage {
  id: string
  role: 'user' | 'assistant' | 'system' | 'other_user'  // other_user = another human (organizer or other participant)
  text: string
  timestamp: Date
  messageType?: ParticipantMessageType
  eventType?: 'joined' | 'left'  // For participant_event messages
  participantName?: string  // For participant_event messages OR for displaying other_user's name
  speakerName?: string  // Display name of the speaker (for other_user messages)
  deliveryStatus?: DeliveryStatus
  correlationId?: string
  isStreaming?: boolean  // An agent reply still coming in
}

interface ConnectionInfo {
  token: string
  serverUrl: string
  roomName: string
}

interface SessionData {
  participantId: string
  participantName: string
  identity: string
  sessionId: string
  authToken: string  // Participant JWT for API calls
  connectionInfo: ConnectionInfo
  visualizerType: string | null
  visualizerLocked: boolean
  maxSessionDurationSeconds: number | null  // null = no timeout
  conversationStarts?: 'agent' | 'participant'  // who speaks first: the deployment's STELLA_CONVERSATION_STARTS (#277)
  showParticipantCodes?: boolean  // project setting: codes to copy into a survey
}

interface ParticipantSessionViewProps {
  sessionData: SessionData
  /**
   * The survey run around this conversation (#1185). When set, the end of
   * the conversation reports how it ended and moves the participant on in
   * the survey instead of showing the end screens.
   */
  surveyRunToken?: string
}

/** A single switch row inside the transcript-settings menu (#343). */
function TranscriptToggleRow({
  label,
  checked,
  onChange,
}: {
  label: string
  checked: boolean
  onChange: () => void
}) {
  return (
    <button
      role="menuitemcheckbox"
      aria-checked={checked}
      onClick={onChange}
      className="w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-sm text-white hover:bg-white/10 transition-colors"
    >
      <span>{label}</span>
      <span
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
          checked ? 'bg-emerald-500/80' : 'bg-white/15'
        }`}
      >
        <span
          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-4' : 'translate-x-0.5'
          }`}
        />
      </span>
    </button>
  )
}

// Warn the participant this many seconds before the session auto-ends (issue #198).
const SESSION_TIMEOUT_WARNING_SECONDS = 30

// Client-side backstop (issue #198): the terminal overlay normally shows on the
// agent's `session_ended` signal, or on room disconnect when the backend force-closes
// (~45s after the cap). If BOTH fail — agent crashes right after the cap AND the room
// is never torn down — this fallback still surfaces the overlay so the participant is
// never stranded on "Time is up" forever. Comfortably beyond the 45s backstop.
const SESSION_TIMEUP_OVERLAY_FALLBACK_MS = 90_000

export default function ParticipantSessionView({ sessionData, surveyRunToken }: ParticipantSessionViewProps) {
  const navigate = useNavigate()
  // The codes are the participant's name, prefixed `t-` at the time limit, `c-`
  // on a connection error and `f-` for any other problem (Help & Support).
  const completionCode = sessionData.showParticipantCodes ? sessionData.participantName : undefined
  const timeLimitCode = sessionData.showParticipantCodes ? `t-${sessionData.participantName}` : undefined
  const connectionErrorCode = sessionData.showParticipantCodes ? `c-${sessionData.participantName}` : undefined
  const failureCode = sessionData.showParticipantCodes ? `f-${sessionData.participantName}` : undefined

  // Room connection state
  const [room, setRoom] = useState<Room | null>(null)
  const [isConnecting, setIsConnecting] = useState(true)
  const [connectionError, setConnectionError] = useState<string | null>(null)
  // Set when the conversation ended from the other side (project deleted,
  // session closed) rather than a real connection failure - its own screen,
  // not the generic "Connection Error" one (#1047).
  const [conversationEnded, setConversationEnded] = useState(false)
  // True when an established connection was lost (not a failure to connect at all).
  const connectionLostRef = useRef(false)

  // Audio state
  const [isMuted, setIsMuted] = useState(true)
  const [audioLevel, setAudioLevel] = useState(0)
  const [isRemoteSpeaking, setIsRemoteSpeaking] = useState(false)

  // UI state
  const [currentVisualizer, setCurrentVisualizer] = useState<VisualizerType>(
    (sessionData.visualizerType as VisualizerType) || 'face'
  )
  const [isGalleryOpen, setIsGalleryOpen] = useState(false)
  const [isChatOpen, setIsChatOpen] = useState(false)
  // The Text face is the text interface (nothing spoken, microphone off); every
  // other face is voice. The chat drawer on a voice face is only a fallback for
  // typing, the voice carries on. The agent is told on each switch.
  const textFace = isTextFace(currentVisualizer)
  const interactionMode: InteractionMode = textFace ? 'text' : 'voice'
  // Starts at the real initial mode (the face the invitation opens on), not a
  // hardcoded 'voice': an agent can equally start in text (#205), and this
  // ref is what tells a newly-seen agent which one is actually on.
  const interactionModeRef = useRef<InteractionMode>(interactionMode)

  // The client channel to the agent (events out, replies in).
  const roomRef = useRef<Room | null>(null)
  useEffect(() => { roomRef.current = room }, [room])
  const clientChannel = useMemo(() => createClientChannel((envelope) => {
    const r = roomRef.current
    if (!r || r.state !== 'connected') throw new Error('room not connected')
    r.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(envelope)), { reliable: true })
  }), [])
  useEffect(() => () => clientChannel.close(), [clientChannel])
  const [isFullscreen, setIsFullscreen] = useState(false)
  // Transcript overlays (#343): two independent, persisted preferences instead
  // of one shared subtitles flag. Both default ON — same as the old single
  // subtitles toggle — but can now be enabled/disabled independently.
  const [showUserTranscript, setShowUserTranscript] = usePersistedState(
    'stella.participant.showUserTranscript',
    true
  )
  const [showAgentTranscript, setShowAgentTranscript] = usePersistedState(
    'stella.participant.showAgentTranscript',
    true
  )
  const [isSubtitleMenuOpen, setIsSubtitleMenuOpen] = useState(false)
  const subtitleMenuRef = useRef<HTMLDivElement>(null)
  const [showControls, setShowControls] = useState(true)
  const [audioEnabled, setAudioEnabled] = useState(false)  // Tracks if user has enabled audio via interaction
  const [isSupportOpen, setIsSupportOpen] = useState(false)
  const [sessionCompleted, setSessionCompleted] = useState(false)
  const sessionCompletedRef = useRef(false)
  const [sessionTimedOut, setSessionTimedOut] = useState(false)
  const [showTimeoutWarning, setShowTimeoutWarning] = useState(false)
  // True once the cap is reached (#198): the countdown is over and the agent is
  // wrapping up. Flips the notification copy to "Time is up, please wrap up".
  const [sessionTimeUp, setSessionTimeUp] = useState(false)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const sessionTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const sessionTimerStartedRef = useRef(false)
  // True once the cap is reached (#198): the agent is now wrapping up. The terminal
  // overlay waits for the actual end (the agent's `session_ended` signal, or the room
  // disconnecting) — NOT this moment — so it never appears before the agent's goodbye.
  const sessionEndingRef = useRef(false)

  // Transcripts
  const [userTranscript, setUserTranscript] = useState('')
  // An agent with TTS off says so (`stella.speech`, #180): its cues then fire
  // at the end of each reply's text.
  const agentSpeaks = useStore(s => s.agentSpeaks)
  // Teleprompter (#241): the shared word-by-word highlight engine, identical to
  // the organizer chat (ChatView). We feed it agent_speech_progress + agent_text
  // events below; it returns the live cursor used to highlight the spoken bubble
  // and the dim backdrop for the overlay.
  const {
    spokenChar: teleprompterSpokenChar,
    spokenTranscriptId: teleprompterTranscriptId,
    frozenSpoken,
    spokenText: teleprompterText,
    applyProgress: applySpeechProgress,
    noteAgentText: noteTeleprompterText,
    noteEmotionCues,
    faceExpression,
    faceGesture,
    faceState,
    clearSpoken: clearTeleprompterText,
  } = useTeleprompter({ interactionMode, speaks: agentSpeaks })
  const [messages, setMessages] = useState<ParticipantMessage[]>([])

  // Emotion tags (#face-emotions): publish what the cursor resolves to the
  // store, which is where StellaFace reads it from — the same path the
  // organizer takes, so one face implementation serves both surfaces.
  const setFaceExpression = useStore(s => s.setFaceExpression)
  const triggerFaceGesture = useStore(s => s.triggerFaceGesture)
  const triggerFaceState = useStore(s => s.triggerFaceState)
  const clearFaceSleepPending = useStore(s => s.clearFaceSleepPending)
  const sttStatus = useStore(s => s.sttStatus)
  // What one session's agent told the face must not carry into the next one
  // opened in the same page load.
  useEffect(() => {
    useStore.getState().resetFaceForSession()
  }, [sessionData.sessionId])

  useEffect(() => {
    setFaceExpression(faceExpression)
  }, [faceExpression, setFaceExpression])
  useEffect(() => {
    if (faceGesture) triggerFaceGesture(faceGesture.tag)
  }, [faceGesture, triggerFaceGesture])
  useEffect(() => {
    if (faceState) triggerFaceState(faceState.tag)
  }, [faceState, triggerFaceState])

  // Close the transcript-settings menu (#343) on outside click or Escape.
  useEffect(() => {
    if (!isSubtitleMenuOpen) return
    const onPointerDown = (e: MouseEvent) => {
      if (subtitleMenuRef.current && !subtitleMenuRef.current.contains(e.target as Node)) {
        setIsSubtitleMenuOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsSubtitleMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [isSubtitleMenuOpen])

  // Client-side backstop (issue #198): once time is up, guarantee the terminal
  // overlay eventually shows even if neither `session_ended` nor a room disconnect
  // ever arrives (agent crash + room not torn down). Cleared if a real end wins first.
  useEffect(() => {
    if (!sessionTimeUp || sessionTimedOut || sessionCompleted) return
    const t = setTimeout(() => {
      if (!sessionCompletedRef.current) setSessionTimedOut(true)
    }, SESSION_TIMEUP_OVERLAY_FALLBACK_MS)
    return () => clearTimeout(t)
  }, [sessionTimeUp, sessionTimedOut, sessionCompleted])

  const [pendingCorrelationIds, setPendingCorrelationIds] = useState<Set<string>>(new Set())
  const [isLoadingHistory, setIsLoadingHistory] = useState(false)
  const [historyLoaded, setHistoryLoaded] = useState(false)
  const [hasMoreMessages, setHasMoreMessages] = useState(false)
  const [isLoadingMore, setIsLoadingMore] = useState(false)

  // Refs
  const containerRef = useRef<HTMLDivElement>(null)
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const localStreamRef = useRef<MediaStream | null>(null)
  const publishedAudioTrackRef = useRef<LocalTrackPublication | null>(null)
  // The microphone is first published once the agent can hear it.
  const agentGate = useMemo(() => createAgentReadyGate(), [])
  useEffect(() => () => agentGate.close(), [agentGate])
  const publishingMicRef = useRef(false)
  const audioContextRef = useRef<AudioContext | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const pendingAudioElementRef = useRef<HTMLAudioElement | null>(null)  // Audio element waiting for user interaction

  // Connect to LiveKit room
  useEffect(() => {
    const connectToRoom = async () => {
      try {
        setIsConnecting(true)
        setConnectionError(null)

        const newRoom = new Room({
          adaptiveStream: true,
          dynacast: true,
        })

        // Set up event listeners
        newRoom.on(RoomEvent.TrackSubscribed, handleTrackSubscribed)
        newRoom.on(RoomEvent.TrackUnsubscribed, handleTrackUnsubscribed)
        newRoom.on(RoomEvent.DataReceived, handleDataReceived)
        newRoom.on(RoomEvent.Disconnected, handleDisconnected)
        newRoom.on(RoomEvent.ParticipantConnected, handleParticipantConnected)
        newRoom.on(RoomEvent.ParticipantDisconnected, handleParticipantDisconnected)

        await newRoom.connect(
          sessionData.connectionInfo.serverUrl,
          sessionData.connectionInfo.token
        )

        // The mode as this participant's own attribute (#281): the join token
        // already carries the face it opens on; this covers an older token.
        void setInteractionModeAttribute(newRoom.localParticipant, interactionModeRef.current)

        // An agent deployed before this invitation was created (#205) can
        // already be in the room by the time we connect, so ParticipantConnected
        // never fires for it. Tell any agent already here the room's mode too.
        for (const participant of newRoom.remoteParticipants.values()) {
          if (participant.identity.startsWith('agent-')) {
            // Both join times are the server's, so the device's clock is not involved.
            const joinedAt = newRoom.localParticipant.joinedAt?.getTime() ?? 0
            agentGate.agentJoined(joinedAt - (participant.joinedAt?.getTime() ?? joinedAt))
            setTimeout(() => void announceInteractionMode(clientChannel, interactionModeRef.current), 1000)
          }
        }

        setRoom(newRoom)
        setIsConnecting(false)
      } catch (error: any) {
        console.error('Failed to connect to room:', error)
        setConnectionError(error.message || 'Failed to connect to session')
        setIsConnecting(false)
      }
    }

    connectToRoom()

    return () => {
      if (room) {
        room.disconnect()
      }
      cleanupAudio()
      // Clear session timer
      if (sessionTimerRef.current) {
        clearInterval(sessionTimerRef.current)
        sessionTimerRef.current = null
      }
    }
  }, [sessionData.connectionInfo])

  // Heartbeat to maintain presence status
  useEffect(() => {
    const HEARTBEAT_INTERVAL = 15000 // 15 seconds

    // Send initial heartbeat
    const sendHeartbeat = async () => {
      try {
        await apiClient.participantHeartbeat(sessionData.authToken)
      } catch (error: any) {
        console.error('Heartbeat failed:', error)
        if (error?.statusCode === 404 || error?.statusCode === 401) {
          // Session/participant is gone (e.g. project deleted mid-call: the
          // participant row is cascade-deleted, so the JWT guard itself
          // rejects the token with 401 "Participant not found" before this
          // request ever reaches a 404) - stop retrying. This is a deliberate
          // end, not a connection failure, so it gets the same screen as the
          // LiveKit ROOM_DELETED path below, not "Connection Error".
          setConversationEnded(true)
          clearInterval(intervalId)
        }
      }
    }

    // Send immediately on mount
    sendHeartbeat()

    // Set up interval
    const intervalId = setInterval(sendHeartbeat, HEARTBEAT_INTERVAL)

    return () => {
      clearInterval(intervalId)
    }
  }, [sessionData.authToken])

  // Load message history when chat is opened (or on rejoin)
  const loadMessageHistory = useCallback(async () => {
    if (historyLoaded || isLoadingHistory) return

    try {
      setIsLoadingHistory(true)
      const response = await apiClient.getParticipantMessages(
        sessionData.sessionId,
        sessionData.authToken,
        { limit: 50 }
      )

      // Convert API messages to ParticipantMessage format
      // Backend already filters out debug/processing messages when include_debug=false
      const historyMessages: ParticipantMessage[] = response.messages.map(msg => {
        // Handle participant join/leave events
        // Backend stores as 'participant_joined', 'participant_left', or 'participant_event'
        const msgType = msg.messageType as string  // Cast to string for flexible comparison
        const isParticipantEvent = msgType?.startsWith('participant_')
        if (isParticipantEvent) {
          const metadata = msg.metadata || {}
          // Check metadata.eventType first, then messageType suffix, then content
          const isJoined = metadata.eventType === 'joined' ||
                          msgType === 'participant_joined' ||
                          msg.content?.includes('joined')
          return {
            id: msg.id,
            role: 'system' as const,
            text: msg.content,
            timestamp: new Date(msg.createdAt),
            messageType: 'participant_event' as const,
            eventType: isJoined ? 'joined' as const : 'left' as const,
            participantName: metadata.participantName || msg.participant?.name,
          }
        }

        // Regular message (transcript)
        // Use shared utility for consistent role determination
        const metadata = msg.metadata || {}
        const { speakerId, speakerName: extractedSpeakerName } = extractSpeakerInfo(metadata)
        const speakerDisplayName = extractedSpeakerName || msg.participant?.name || speakerId

        // Determine role using shared utility
        const role = determineMessageRole(
          speakerId || msg.participant?.identity,
          metadata.envelope?.data?.source,
          msg.messageType,
          sessionData.identity,
          speakerDisplayName,
          sessionData.participantName
        )

        const agentName = metadata.envelope?.data?.agent_name
        return {
          // An agent reply keeps the id it had on screen while it streamed.
          id: (role === 'assistant' && liveIdOf(metadata)) || msg.id,
          role,
          text: msg.content,
          timestamp: new Date(msg.createdAt),
          messageType: 'message' as const,
          deliveryStatus: 'confirmed' as const, // History messages are always confirmed
          correlationId: correlationIdOf(metadata),
          speakerName: role === 'other_user'
            ? (speakerDisplayName || 'Organizer')
            : role === 'assistant' && typeof agentName === 'string' ? agentName : undefined,
        }
      })

      // Prepend history (oldest first) without repeating what is already shown
      setMessages(prev => mergeHistory(prev, historyMessages))

      // Track if there are more messages to load
      setHasMoreMessages(response.hasMore)
      setHistoryLoaded(true)
    } catch (error) {
      console.error('[Participant] Failed to load message history:', error)
    } finally {
      setIsLoadingHistory(false)
    }
  }, [sessionData.sessionId, sessionData.authToken, historyLoaded, isLoadingHistory])

  // Load more (older) messages
  const loadMoreMessages = useCallback(async () => {
    if (isLoadingMore || !hasMoreMessages || messages.length === 0) return

    try {
      setIsLoadingMore(true)

      // Get the oldest message's timestamp to use as cursor
      const oldestMessage = messages[0]
      const beforeTimestamp = oldestMessage.timestamp.toISOString()

      const response = await apiClient.getParticipantMessages(
        sessionData.sessionId,
        sessionData.authToken,
        { limit: 50, before: beforeTimestamp }
      )

      // Convert API messages to ParticipantMessage format (same logic as loadMessageHistory)
      const olderMessages: ParticipantMessage[] = response.messages.map(msg => {
        const msgType = msg.messageType as string
        const isParticipantEvent = msgType?.startsWith('participant_')
        if (isParticipantEvent) {
          const metadata = msg.metadata || {}
          const isJoined = metadata.eventType === 'joined' ||
                          msgType === 'participant_joined' ||
                          msg.content?.includes('joined')
          return {
            id: msg.id,
            role: 'system' as const,
            text: msg.content,
            timestamp: new Date(msg.createdAt),
            messageType: 'participant_event' as const,
            eventType: isJoined ? 'joined' as const : 'left' as const,
            participantName: metadata.participantName || msg.participant?.name,
          }
        }

        // Use shared utility for consistent role determination
        const metadata = msg.metadata || {}
        const { speakerId, speakerName: extractedSpeakerName } = extractSpeakerInfo(metadata)
        const speakerDisplayName = extractedSpeakerName || msg.participant?.name || speakerId

        const role = determineMessageRole(
          speakerId || msg.participant?.identity,
          metadata.envelope?.data?.source,
          msg.messageType,
          sessionData.identity,
          speakerDisplayName,
          sessionData.participantName
        )

        return {
          id: msg.id,
          role,
          text: msg.content,
          timestamp: new Date(msg.createdAt),
          messageType: 'message' as const,
          deliveryStatus: 'confirmed' as const,
          speakerName: role === 'other_user' ? (speakerDisplayName || 'Organizer') : undefined,
        }
      })

      // Prepend older messages to the beginning, avoiding duplicates
      setMessages(prev => {
        const existingIds = new Set(prev.map(m => m.id))
        const newMessages = olderMessages.filter(m => !existingIds.has(m.id))
        return [...newMessages, ...prev]
      })

      // Update hasMore based on response
      setHasMoreMessages(response.hasMore)
    } catch (error) {
      console.error('[Participant] Failed to load more messages:', error)
    } finally {
      setIsLoadingMore(false)
    }
  }, [sessionData.sessionId, sessionData.authToken, sessionData.identity, sessionData.participantName, isLoadingMore, hasMoreMessages, messages])

  // Load message history when a chat shows (the drawer or the Text face)
  useEffect(() => {
    if ((isChatOpen || textFace) && !historyLoaded) {
      loadMessageHistory()
    }
  }, [isChatOpen, textFace, historyLoaded, loadMessageHistory])

  // The drawer belongs to the voice faces.
  useEffect(() => {
    if (textFace) setIsChatOpen(false)
  }, [textFace])

  // Ref to store the remote audio track for analysis
  const remoteAudioTrackRef = useRef<RemoteTrack | null>(null)
  const audioAnalysisFrameRef = useRef<number | null>(null)

  // Handle track subscribed (for receiving agent audio)
  const handleTrackSubscribed = useCallback(
    (track: RemoteTrack, _publication: RemoteTrackPublication, _participant: RemoteParticipant) => {
      if (track.kind === Track.Kind.Audio) {
        const audioElement = track.attach()
        audioElement.volume = 1.0
        audioElement.muted = false

        // Add to DOM (required by some browsers)
        audioElement.style.display = 'none'
        document.body.appendChild(audioElement)

        // Store track reference for audio analysis
        remoteAudioTrackRef.current = track

        // Store the audio element - we'll try to play it, but if blocked we need user interaction
        pendingAudioElementRef.current = audioElement

        // Try to play immediately (will work if user has already interacted)
        audioElement.play().then(() => {
          setAudioEnabled(true)
          // Set up Web Audio API for accurate speech detection
          setupRemoteAudioAnalysis(track)
        }).catch(() => {
          // Audio blocked by browser autoplay policy - user needs to click to enable
        })
      }
    },
    []
  )

  // Handle track unsubscribed
  const handleTrackUnsubscribed = useCallback(
    (track: RemoteTrack) => {
      // Cancel audio analysis
      if (audioAnalysisFrameRef.current) {
        cancelAnimationFrame(audioAnalysisFrameRef.current)
        audioAnalysisFrameRef.current = null
      }

      // Remove attached audio element from DOM
      const elements = track.detach()
      elements.forEach(el => {
        if (el.parentNode) {
          el.parentNode.removeChild(el)
        }
      })

      // Clear track reference
      remoteAudioTrackRef.current = null

      setIsRemoteSpeaking(false)
      setAudioLevel(0)
    },
    []
  )

  // Handle data received (transcripts, agent_text, etc.)
  // Format matches PeerTransport handling for consistency
  const handleDataReceived = useCallback(
    (payload: Uint8Array, sender?: RemoteParticipant) => {
      if (sender?.identity.startsWith('agent-')) agentGate.agentSpokeUp()
      try {
        const decoder = new TextDecoder()
        const envelope = JSON.parse(decoder.decode(payload))

        // An agent's reply to an event this screen sent.
        if (clientChannel.handleEnvelope(envelope)) return

        // Terminal auto-end signal from the agent (#198): the agent has finished its
        // closing turn and is disconnecting. THIS is when the timeout overlay shows —
        // after the goodbye, not at the cap.
        if (envelope.type === 'session_ended') {
          console.log('[Participant] Session ended signal received (auto-end)')
          sessionEndingRef.current = true
          if (!sessionCompletedRef.current) {
            setShowTimeoutWarning(false)
            setSessionTimedOut(true)
          }
          if (sessionTimerRef.current) {
            clearInterval(sessionTimerRef.current)
            sessionTimerRef.current = null
          }
          return
        }

        // Handle session completed signal from agent
        if (envelope.type === 'session_completed') {
          console.log('[Participant] Session completed signal received')
          sessionCompletedRef.current = true
          setSessionCompleted(true)
          // Cancel session timer — completed normally
          if (sessionTimerRef.current) {
            clearInterval(sessionTimerRef.current)
            sessionTimerRef.current = null
          }
          return
        }

        // Barge-in (#15): silence the agent track the instant playback is
        // interrupted (and un-silence on resume) so the user does not keep
        // hearing buffered agent audio after interrupting. On its own signal,
        // independent of the teleprompter so it works when that is disabled.
        if (envelope.type === 'agent_playback') {
          applyAgentAudioSilencing((envelope.data || {}).state, pendingAudioElementRef.current)
          return
        }

        // Teleprompter (#241): word-by-word highlight progress for agent speech.
        if (envelope.type === 'agent_speech_progress') {
          applySpeechProgress(envelope.data || {})
          return
        }

        // Emotion tags (#face-emotions): face cues for the reply being spoken.
        if (envelope.type === 'agent_emotion_cues') {
          const data = envelope.data || {}
          noteEmotionCues(data.transcript_id || '', data.cues || [])
          return
        }

        // A command from the agent to this device (e.g. sleep).
        if (envelope.type === 'agent_command') {
          useStore.getState().applyAgentCommand(envelope.data || {})
          return
        }

        // Speech recognition still warming up, or failed to (#564).
        if (envelope.type === 'stt_status') {
          useStore.getState().applySttStatus(envelope.data || {})
          return
        }

        // Start session timer on first agent message (only if a max duration is configured)
        if (
          !sessionTimerStartedRef.current &&
          sessionData.maxSessionDurationSeconds != null &&
          (envelope.type === 'transcript' || envelope.type === 'agent_text')
        ) {
          const msgData = envelope.data
          const source = msgData?.source as string | undefined
          const speakerName = msgData?.speaker_name || ''
          // Anchor on the FIRST FINAL agent message so the participant countdown
          // matches the backend cap, which stamps firstAgentMessageAt only on a
          // recorded (final) agent transcript. Starting on a streamed partial
          // (is_final=false) would run the UI clock seconds ahead of the real cap,
          // flashing "Time is up" while the agent is still well within budget (#198).
          const isFinalAgentMessage =
            msgData?.is_final === true &&
            (envelope.type === 'agent_text' || source === 'agent' || speakerName.startsWith('agent'))
          if (isFinalAgentMessage) {
            const sessionTimeoutSeconds = sessionData.maxSessionDurationSeconds
            sessionTimerStartedRef.current = true
            sessionTimerRef.current = setInterval(() => {
              setElapsedSeconds(prev => {
                const next = prev + 1
                const remaining = sessionTimeoutSeconds - next
                // Heads-up SESSION_TIMEOUT_WARNING_SECONDS before the auto-end so the
                // participant can wrap up (#198).
                if (remaining > 0 && remaining <= SESSION_TIMEOUT_WARNING_SECONDS && !sessionCompletedRef.current) {
                  setShowTimeoutWarning(true)
                }
                // Cap reached: the agent is now wrapping up (it gets a grace window
                // to say goodbye). Stop the countdown and flip the notification to
                // "Time is up", but do NOT show the timeout overlay yet — that waits
                // for the actual end (the agent's `session_ended` signal or room
                // disconnect). Showing it here is exactly the "overlay appears before
                // the agent wrapped up" bug.
                if (next >= sessionTimeoutSeconds && !sessionCompletedRef.current) {
                  sessionEndingRef.current = true
                  setSessionTimeUp(true)
                  // The agent now terminally interrupts the user to say goodbye.
                  // Clear any lingering interim user transcript so the farewell's
                  // teleprompter overlay (hidden while the user's subtitle shows)
                  // takes over the screen — otherwise the goodbye isn't highlighted.
                  setUserTranscript('')
                  if (sessionTimerRef.current) {
                    clearInterval(sessionTimerRef.current)
                    sessionTimerRef.current = null
                  }
                }
                return next
              })
            }, 1000)
            console.log(`[Participant] Session timer started on first agent message (${sessionTimeoutSeconds}s limit)`)
          }
        }

        // Handle transcript, transcript_chunk, AND agent_text (like PeerTransport)
        if (envelope.type === 'transcript' || envelope.type === 'transcript_chunk' || envelope.type === 'agent_text') {
          const msgData = envelope.data  // Access nested data

          // Extract speaker identity from message data
          const speakerId = msgData.speaker_id || msgData.participant_id || envelope.participant_id
          const speakerName = msgData.speaker_name || speakerId
          const source = msgData.source as string | undefined

          // Use shared utility for consistent role determination
          const role = determineMessageRole(
            speakerId,
            source,
            envelope.type,
            sessionData.identity,
            speakerName,
            sessionData.participantName
          )

          const isFinal = msgData.is_final === true
          const correlationId = msgData.correlation_id
          const text = msgData.text

          if (role === 'user') {
            // Message from current participant (self)
            if (isFinal) {
              setUserTranscript('')
              // Teleprompter (#343): the user just finalized a turn and the
              // agent is expected to reply. Drop the agent's PREVIOUS spoken
              // text so it doesn't briefly re-appear once the user overlay
              // clears. A genuine barge-in the agent resumes is left intact by
              // the hook (frozen highlight) and restored on the next progress.
              clearTeleprompterText()

              // Check for optimistic message confirmation by correlation ID
              if (correlationId && pendingCorrelationIds.has(correlationId)) {
                // Confirm the optimistic message
                setMessages(prev => prev.map(msg =>
                  msg.correlationId === correlationId
                    ? { ...msg, deliveryStatus: 'confirmed' as const }
                    : msg
                ))
                setPendingCorrelationIds(prev => {
                  const next = new Set(prev)
                  next.delete(correlationId)
                  return next
                })
                return  // Don't duplicate
              }

              // Also confirm if we have an optimistic message with the same text (fallback)
              // This catches cases where correlation_id might not match exactly
              setMessages(prev => {
                const pendingIdx = prev.findIndex(
                  msg => msg.role === 'user' &&
                         msg.deliveryStatus === 'sending' &&
                         msg.text === text
                )
                if (pendingIdx >= 0) {
                  // Found a matching pending message - confirm it instead of adding duplicate
                  const updated = [...prev]
                  updated[pendingIdx] = { ...updated[pendingIdx], deliveryStatus: 'confirmed' as const }
                  // Also clean up the correlation ID if it exists
                  if (updated[pendingIdx].correlationId) {
                    setPendingCorrelationIds(ids => {
                      const next = new Set(ids)
                      next.delete(updated[pendingIdx].correlationId!)
                      return next
                    })
                  }
                  return updated
                }

                // Check if this exact message was already added recently (within 5 seconds)
                // This prevents duplicates from agent echoes that arrive after confirmation
                const recentDuplicate = prev.find(
                  msg => msg.role === 'user' &&
                         msg.text === text &&
                         Date.now() - msg.timestamp.getTime() < 5000
                )
                if (recentDuplicate) {
                  // Skip - this is a duplicate
                  return prev
                }

                // Regular speech transcript (no correlationId, no pending match) - add it
                return [
                  ...prev,
                  {
                    id: crypto.randomUUID(),
                    role: 'user',
                    text,
                    timestamp: new Date(),
                    deliveryStatus: 'confirmed',
                  },
                ]
              })
            } else {
              setUserTranscript(text)
            }
          } else if (role === 'other_user') {
            // Message from another human (organizer or other participant)
            if (isFinal) {
              // Check for recent duplicate (prevents double-display from echoes)
              setMessages(prev => {
                const recentDuplicate = prev.find(
                  msg => msg.role === 'other_user' &&
                         msg.text === text &&
                         Date.now() - msg.timestamp.getTime() < 5000
                )
                if (recentDuplicate) {
                  return prev
                }

                return [
                  ...prev,
                  {
                    id: crypto.randomUUID(),
                    role: 'other_user',
                    text,
                    timestamp: new Date(),
                    speakerName: speakerName || 'Organizer',
                  },
                ]
              })
            }
            // Don't show partial transcripts for other users in the subtitle overlay
          } else if (role === 'assistant') {
            // Agent response - streaming display (update existing or add new)
            const transcriptId = msgData.transcript_id || crypto.randomUUID()

            // Teleprompter (#241): record the latest agent_text so the shared
            // engine can bind/dim it ahead of the voice and recover the backdrop.
            if (typeof text === 'string') {
              noteTeleprompterText(transcriptId, text)
            }

            const agentName = typeof msgData.agent_name === 'string' ? msgData.agent_name : undefined
            setMessages(prev => applyAgentReply(prev, { transcriptId, text, isFinal, agentName }))
          }
        }
      } catch (error) {
        console.error('Error parsing data:', error)
      }
    },
    [pendingCorrelationIds, sessionData.identity, sessionData.participantName, sessionData.maxSessionDurationSeconds, applySpeechProgress, noteTeleprompterText, noteEmotionCues, clearTeleprompterText, clientChannel, agentGate]
  )

  // Handle room disconnection
  const handleDisconnected = useCallback((reason?: DisconnectReason) => {
    cleanupAudio()
    if (sessionCompletedRef.current || sessionTimedOut) {
      return
    }
    // Fallback for the auto-end path (#198): if we're past the cap (agent wrapping
    // up) and the room drops without an explicit `session_ended` — e.g. the agent
    // died or the backend force-closed — treat the disconnect as the timeout end
    // rather than surfacing a scary "Disconnected" error.
    if (sessionEndingRef.current) {
      setSessionTimedOut(true)
      return
    }
    // The organiser deleted the project mid-call (#214, #1047): LiveKit tears
    // down the room server-side, which disconnects us with ROOM_DELETED. That's
    // not a connection failure, so say what actually happened instead of the
    // generic error.
    if (reason === DisconnectReason.ROOM_DELETED) {
      setConversationEnded(true)
      return
    }
    // LiveKit has already tried to reconnect by the time it reports this.
    connectionLostRef.current = true
    setConnectionError('Disconnected from session')
  }, [sessionTimedOut])

  // Handle participant joined (for real-time notifications)
  const handleParticipantConnected = useCallback((participant: RemoteParticipant) => {
    // An agent that joins (or restarts) reads this participant's mode
    // attribute before it speaks (#281). Tell it over the channel too, once it
    // has had a moment to start listening, for an agent on an older SDK.
    if (participant.identity.startsWith('agent-')) {
      agentGate.agentJoined()
      setTimeout(() => void announceInteractionMode(clientChannel, interactionModeRef.current), 1000)
    }
    // Skip agents and the message recorder
    if (participant.identity.startsWith('agent-') || participant.identity === 'message-recorder') {
      return
    }
    // Add join notification to messages
    setMessages(prev => [...prev, {
      id: `join-${participant.identity}-${Date.now()}`,
      role: 'system',
      text: `${participant.name || participant.identity} joined the session`,
      timestamp: new Date(),
      messageType: 'participant_event',
      eventType: 'joined',
      participantName: participant.name || participant.identity,
    }])
  }, [clientChannel, agentGate])

  // Handle participant left (for real-time notifications)
  const handleParticipantDisconnected = useCallback((participant: RemoteParticipant) => {
    if (participant.identity.startsWith('agent-')) agentGate.agentLeft()
    // Skip agents and the message recorder
    if (participant.identity.startsWith('agent-') || participant.identity === 'message-recorder') {
      return
    }
    // Add leave notification to messages
    setMessages(prev => [...prev, {
      id: `leave-${participant.identity}-${Date.now()}`,
      role: 'system',
      text: `${participant.name || participant.identity} left the session`,
      timestamp: new Date(),
      messageType: 'participant_event',
      eventType: 'left',
      participantName: participant.name || participant.identity,
    }])
  }, [agentGate])

  // Calculate RMS (Root Mean Square) amplitude from audio samples
  const calculateRMS = (timeData: Uint8Array): number => {
    let sumSquares = 0
    for (let i = 0; i < timeData.length; i++) {
      // Normalize to -1 to 1 range (Uint8Array is 0-255, center at 128)
      const normalized = (timeData[i] - 128) / 128
      sumSquares += normalized * normalized
    }
    return Math.sqrt(sumSquares / timeData.length)
  }

  // Setup remote audio analysis for visualizer using Web Audio API
  const setupRemoteAudioAnalysis = async (track: RemoteTrack) => {
    try {
      // Create AudioContext if not exists
      if (!audioContextRef.current) {
        audioContextRef.current = new AudioContext()
      }

      // Resume AudioContext if suspended (browsers require user interaction)
      if (audioContextRef.current.state === 'suspended') {
        await audioContextRef.current.resume()
      }

      // Create source from remote track's MediaStreamTrack
      const mediaStream = new MediaStream([track.mediaStreamTrack])
      const source = audioContextRef.current.createMediaStreamSource(mediaStream)

      // Create analyser for audio content analysis
      const analyser = audioContextRef.current.createAnalyser()
      analyser.fftSize = 2048
      analyser.smoothingTimeConstant = 0.8

      // Connect source to analyser (don't connect to destination - audio already playing via attached element)
      source.connect(analyser)
      analyserRef.current = analyser

      // Start audio level monitoring at 60 FPS
      let lastSpeakingState = false

      const analyzeAudio = () => {
        if (!analyserRef.current || !remoteAudioTrackRef.current) return

        let audioLevelValue = 0
        let isSpeaking = false

        // Only analyze if AudioContext is running (resumed by user interaction via resumeAudioContext)
        if (analyserRef.current && audioContextRef.current?.state === 'running') {
          const bufferLength = analyserRef.current.frequencyBinCount
          const dataArray = new Uint8Array(bufferLength)

          // Get time-domain audio data (waveform) for RMS calculation
          analyserRef.current.getByteTimeDomainData(dataArray)

          // Calculate RMS amplitude (accurate loudness)
          const rms = calculateRMS(dataArray)

          // Normalize to 0.0-1.0 range and amplify for visible animation
          audioLevelValue = Math.min(1.0, rms * 8.0)

          // Speech detection: RMS threshold of 0.02 (empirically tuned)
          isSpeaking = rms > 0.02
        }

        // Update audio level for visualizer animation
        setAudioLevel(audioLevelValue)

        // Only update speaking state if it actually changed
        if (isSpeaking !== lastSpeakingState) {
          setIsRemoteSpeaking(isSpeaking)
          lastSpeakingState = isSpeaking
        }

        // Continue animation loop at 60 FPS
        audioAnalysisFrameRef.current = requestAnimationFrame(analyzeAudio)
      }

      // Start the analysis loop
      audioAnalysisFrameRef.current = requestAnimationFrame(analyzeAudio)
    } catch (error) {
      console.error('[Participant] Error setting up audio analysis:', error)
    }
  }

  // Resume AudioContext - call this after any user interaction to enable audio analysis
  const resumeAudioContext = useCallback(async () => {
    if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
      try {
        await audioContextRef.current.resume()
      } catch {
        // Could not resume AudioContext
      }
    }
  }, [])

  // Enable audio - called on first user interaction to start audio playback
  const enableAudio = useCallback(async () => {
    if (audioEnabled) return  // Already enabled

    // Resume AudioContext first
    await resumeAudioContext()

    // Play the pending audio element if we have one
    if (pendingAudioElementRef.current) {
      try {
        await pendingAudioElementRef.current.play()
        setAudioEnabled(true)

        // Now set up audio analysis since we have user interaction
        if (remoteAudioTrackRef.current) {
          setupRemoteAudioAnalysis(remoteAudioTrackRef.current)
        }
      } catch {
        // Audio play still blocked
      }
    } else {
      // No pending audio yet, but mark as enabled for when it arrives
      setAudioEnabled(true)
    }
  }, [audioEnabled, resumeAudioContext])

  // Tell the agent the participant muted or unmuted on purpose (same envelope as
  // PeerTransport.sendMuteSignal). The agent pads STT with silence on mute.
  const sendMuteSignal = useCallback((muted: boolean) => {
    if (!room || room.state !== 'connected') return
    const envelope = {
      type: muted ? 'audio_stream_mute' : 'audio_stream_unmute',
      data: { timestamp: Date.now(), reason: muted ? 'user_muted' : 'user_unmuted' },
    }
    try {
      room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(envelope)), { reliable: true })
    } catch (error) {
      console.error('[Participant] Error sending mute signal:', error)
    }
  }, [room])

  // Toggle microphone. The first unmute acquires and publishes the mic; after that
  // mute/unmute is soft: the track stays published and just goes silent, so the
  // agent's STT is not torn down and restarted on every mute (#362).
  const toggleMicrophone = useCallback(async () => {
    if (!room || room.state !== 'connected') {
      console.warn('[Participant] Cannot toggle microphone - room not connected')
      return
    }
    // A mute now would miss the track that is just being published.
    if (publishingMicRef.current) return

    // Enable audio on user interaction (browser requirement)
    await enableAudio()

    try {
      if (isMuted && publishedAudioTrackRef.current) {
        // Soft unmute of the still-published track
        sendMuteSignal(false)
        await publishedAudioTrackRef.current.unmute()
        setIsMuted(false)
      } else if (isMuted) {
        // Unmute: Get microphone and publish audio track
        console.log('[Participant] 🎤 Starting microphone...')

        // Clean up any existing stream first (like session screen does)
        if (localStreamRef.current) {
          localStreamRef.current.getTracks().forEach(track => track.stop())
          localStreamRef.current = null
        }

        // Get microphone stream with same settings as session screen (startMicWithVu)
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,           // Mono
            sampleRate: 48000,         // High quality input
            echoCancellation: true,    // Browser AEC required to cancel agent audio from mic
            noiseSuppression: true,    // Browser NS helps filter residual echo
            autoGainControl: true,     // Enable AGC to boost quiet audio
          }
        })
        localStreamRef.current = stream
        console.log('[Participant] ✓ Got microphone stream')

        // Get the audio track from the stream
        const audioTrack = stream.getAudioTracks()[0]
        if (!audioTrack) {
          console.error('[Participant] ✗ No audio track in stream')
          return
        }

        // Publish the audio track to LiveKit (same as PeerTransport.publishAudioTrack),
        // once the agent is ready: see lib/agentReadyGate.ts.
        setIsMuted(false)
        agentGate.whenReady(() => {
          console.log('[Participant] 📤 Publishing audio track...')
          publishingMicRef.current = true
          room.localParticipant.publishTrack(audioTrack).then((publication) => {
            publishedAudioTrackRef.current = publication
            console.log('[Participant] ✓ Audio track published:', publication.trackSid)
          }).catch((error) => {
            console.error('[Participant] ✗ Error publishing microphone:', error)
            audioTrack.stop()
            setIsMuted(true)
          }).finally(() => {
            publishingMicRef.current = false
          })
        })
      } else if (agentGate.cancelHeld()) {
        // Muted again before the agent was ready: nothing was published yet
        localStreamRef.current?.getTracks().forEach(track => track.stop())
        localStreamRef.current = null
        setIsMuted(true)
      } else {
        // Soft mute: keep the track published and the mic acquired, go silent
        console.log('[Participant] 🔇 Muting microphone...')
        await publishedAudioTrackRef.current?.mute()
        sendMuteSignal(true)

        setIsMuted(true)
      }
    } catch (error) {
      console.error('[Participant] ✗ Error toggling microphone:', error)
    }
  }, [room, isMuted, enableAudio, sendMuteSignal, agentGate])

  // Sleeping mutes the mic; waking gives it back if sleep is what took it.
  useSleepMicrophone({
    isMuted,
    toggleMute: toggleMicrophone,
    enabled: room?.state === 'connected'
  })

  // Tell the agent when the face falls asleep or wakes (same envelope as
  // PeerTransport.sendClientEvent).
  const sendClientEvent = useCallback((event: string) => {
    if (!room || room.state !== 'connected') return
    try {
      clientChannel.send(event)
    } catch (error) {
      console.error('[Participant] Error sending client event:', error)
    }
  }, [room, clientChannel])

  // A session that started on the Text face skipped the device check when the
  // participant joined. Switching to a voice face asks for the microphone then,
  // unless the browser already allows it; switching back closes the check.
  const [deviceCheckOpen, setDeviceCheckOpen] = useState(false)
  const deviceModeRef = useRef<InteractionMode>(interactionMode)
  useEffect(() => {
    const previous = deviceModeRef.current
    deviceModeRef.current = interactionMode
    if (interactionMode === 'text') {
      setDeviceCheckOpen(false)
      return
    }
    if (previous !== 'text') return
    let cancelled = false
    void checkMicrophonePermission().then((state) => {
      if (!cancelled && state !== 'granted') setDeviceCheckOpen(true)
    })
    return () => {
      cancelled = true
    }
  }, [interactionMode])

  // Voice or text interface: tell the agent on every switch, and take the
  // microphone away on the text side (give it back if that is what took it).
  const mutedForTextRef = useRef(false)
  useEffect(() => {
    if (!room || room.state !== 'connected') return
    if (interactionModeRef.current === interactionMode) return
    interactionModeRef.current = interactionMode
    void setInteractionModeAttribute(room.localParticipant, interactionMode)
    void announceInteractionMode(clientChannel, interactionMode)
    if (interactionMode === 'text' && !isMuted) {
      mutedForTextRef.current = true
      void toggleMicrophone()
    } else if (interactionMode === 'voice' && mutedForTextRef.current) {
      mutedForTextRef.current = false
      if (isMuted) void toggleMicrophone()
    }
    // Only a switch acts; mic changes alone must not re-run it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [interactionMode, room, clientChannel])
  useSleepEvents({ send: sendClientEvent, enabled: room?.state === 'connected' })
  // Captions go when she falls asleep: the last thing she said should not
  // stay on screen under a sleeping face.
  const isAsleep = useStore((s) => s.faceSleepPhase === 'asleep')

  // Cleanup audio resources
  const cleanupAudio = () => {
    agentGate.cancelHeld()
    // Cancel audio analysis animation frame
    if (audioAnalysisFrameRef.current) {
      cancelAnimationFrame(audioAnalysisFrameRef.current)
      audioAnalysisFrameRef.current = null
    }

    // Stop local microphone stream
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(track => track.stop())
      localStreamRef.current = null
    }

    // Clear published audio track reference
    publishedAudioTrackRef.current = null

    // Clean up analyser
    if (analyserRef.current) {
      analyserRef.current.disconnect()
      analyserRef.current = null
    }

    if (audioContextRef.current) {
      audioContextRef.current.close()
      audioContextRef.current = null
    }

    // Clear remote track reference
    remoteAudioTrackRef.current = null
  }

  // Mute microphone when session completes or times out
  useEffect(() => {
    if ((sessionCompleted || sessionTimedOut) && (!isMuted || publishedAudioTrackRef.current) && room) {
      agentGate.cancelHeld()
      // Unpublish audio track
      if (publishedAudioTrackRef.current?.track) {
        room.localParticipant.unpublishTrack(publishedAudioTrackRef.current.track)
        publishedAudioTrackRef.current = null
      }
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach(track => track.stop())
        localStreamRef.current = null
      }
      setIsMuted(true)
    }
  }, [sessionCompleted, sessionTimedOut, isMuted, room, agentGate])

  // The completion screen waits until the agent's last message has been heard
  // and read (lib/completionScreen.ts); the microphone above stops at once.
  const [showCompletedScreen, setShowCompletedScreen] = useState(false)
  const lastAgentMessage = useMemo(
    () => [...messages].reverse().find((m) => m.role === 'assistant'),
    [messages],
  )
  useEffect(() => {
    if (!sessionCompleted || showCompletedScreen) return
    const cap = setTimeout(() => setShowCompletedScreen(true), COMPLETION_SCREEN_CAP_MS)
    return () => clearTimeout(cap)
  }, [sessionCompleted, showCompletedScreen])
  useEffect(() => {
    if (!sessionCompleted || showCompletedScreen) return
    if (isRemoteSpeaking || lastAgentMessage?.isStreaming) return
    const read = setTimeout(() => setShowCompletedScreen(true), completionReadingTimeMs(lastAgentMessage?.text))
    return () => clearTimeout(read)
  }, [sessionCompleted, showCompletedScreen, isRemoteSpeaking, lastAgentMessage?.isStreaming, lastAgentMessage?.text])

  // Handle mouse movement to show/hide controls
  useEffect(() => {
    const handleMouseMove = () => {
      setShowControls(true)

      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current)
      }

      if (!isMuted && !isGalleryOpen && !isChatOpen) {
        hideTimerRef.current = setTimeout(() => {
          setShowControls(false)
        }, 3000)
      }
    }

    handleMouseMove()
    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mousedown', handleMouseMove)
    window.addEventListener('touchstart', handleMouseMove)

    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mousedown', handleMouseMove)
      window.removeEventListener('touchstart', handleMouseMove)

      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current)
      }
    }
  }, [isMuted, isGalleryOpen, isChatOpen])

  // Keep controls visible when panels are open
  useEffect(() => {
    if (isGalleryOpen || isChatOpen || isMuted) {
      setShowControls(true)

      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current)
        hideTimerRef.current = null
      }
    }
  }, [isGalleryOpen, isChatOpen, isMuted])

  // Toggle fullscreen (with Safari compatibility)
  const toggleFullscreen = useCallback(async () => {
    if (!containerRef.current) return

    const element = containerRef.current as HTMLDivElement & {
      webkitRequestFullscreen?: () => Promise<void>
    }
    const doc = document as Document & {
      webkitFullscreenElement?: Element
      webkitExitFullscreen?: () => Promise<void>
    }

    try {
      const isCurrentlyFullscreen = !!(document.fullscreenElement || doc.webkitFullscreenElement)

      if (!isCurrentlyFullscreen) {
        if (element.requestFullscreen) {
          await element.requestFullscreen()
        } else if (element.webkitRequestFullscreen) {
          await element.webkitRequestFullscreen()
        }
        setIsFullscreen(true)
      } else {
        if (document.exitFullscreen) {
          await document.exitFullscreen()
        } else if (doc.webkitExitFullscreen) {
          await doc.webkitExitFullscreen()
        }
        setIsFullscreen(false)
      }
    } catch (error) {
      console.error('Fullscreen error:', error)
    }
  }, [])

  // Listen for fullscreen changes (including Safari)
  useEffect(() => {
    const doc = document as Document & { webkitFullscreenElement?: Element }
    const handleFullscreenChange = () => {
      setIsFullscreen(!!(document.fullscreenElement || doc.webkitFullscreenElement))
    }

    document.addEventListener('fullscreenchange', handleFullscreenChange)
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange)
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange)
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange)
    }
  }, [])

  // Handle spacebar to toggle mute (and show controls)
  useEffect(() => {
    const handleSpacebar = (event: KeyboardEvent) => {
      if (event.key === ' ' || event.code === 'Space') {
        // While typing (drawer or Text face) space is just a space.
        if (isChatOpen || textFace) return

        event.preventDefault()

        // Show controls when spacebar is pressed
        setShowControls(true)
        if (hideTimerRef.current) {
          clearTimeout(hideTimerRef.current)
        }
        // Set timer to hide controls again (only if will be unmuted after toggle)
        if (isMuted) {
          // Will be unmuted - set timer to hide
          hideTimerRef.current = setTimeout(() => {
            setShowControls(false)
          }, 3000)
        }

        toggleMicrophone()
      }
    }

    document.addEventListener('keydown', handleSpacebar)
    return () => {
      document.removeEventListener('keydown', handleSpacebar)
    }
  }, [toggleMicrophone, isChatOpen, textFace, isMuted])

  // Loading state
  // A typed message shows straight away, as "sending" until the agent echoes it.
  const addOptimisticMessage = useCallback((message: ParticipantMessage) => {
    // Typing after the goodbye is the user carrying on, so it cancels a sleep
    // the face has not honoured yet (#149) — the same as speaking does.
    clearFaceSleepPending()
    setMessages(prev => [...prev, message])
    if (message.correlationId) {
      setPendingCorrelationIds(prev => {
        const next = new Set(prev)
        next.add(message.correlationId!)
        return next
      })
    }
  }, [clearFaceSleepPending])

  // With a survey, the participant can end the conversation themselves (#1185).
  const [endConfirmOpen, setEndConfirmOpen] = useState(false)
  const [leftByParticipant, setLeftByParticipant] = useState(false)

  // With a survey (#1185), how the conversation ended moves the participant
  // on. The same moments that show the end screens without a survey, so the
  // agent's last words keep their time: the completed screen waits for them.
  const surveyEnding: SurveySessionEnding | null = !surveyRunToken
    ? null
    : leftByParticipant
      ? 'left'
      : showCompletedScreen
      ? 'completed'
      : sessionTimedOut && !sessionCompleted
        ? 'time_limit'
        : conversationEnded
          ? 'completed'
          : connectionError && connectionLostRef.current
            ? 'connection_lost'
            : null
  const surveyEndSentRef = useRef(false)
  useEffect(() => {
    if (!surveyRunToken || !surveyEnding || surveyEndSentRef.current) return
    surveyEndSentRef.current = true
    sessionCompletedRef.current = true // no further end handling from the room
    room?.disconnect()
    const goOn = () => navigate(`/s/${surveyRunToken}`, { replace: true })
    // A lost connection isn't reported here: the survey page offers to go
    // back into the conversation when the survey allows it, and otherwise
    // reports it as connection_lost.
    if (surveyEnding === 'connection_lost') {
      goOn()
      return
    }
    apiClient.endSurveySession(surveyRunToken, surveyEnding).then(goOn, (err) => {
      // Go on anyway: the survey page shows wherever the run now is.
      console.error('[Participant] Could not report how the session ended:', err)
      goOn()
    })
  }, [surveyRunToken, surveyEnding, room, navigate])

  if (surveyRunToken && surveyEnding) {
    return (
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        className="fixed inset-0 flex items-center justify-center z-10"
        role="status"
      >
        <div className="text-center">
          <Loader2 className="w-8 h-8 animate-spin text-violet-400 mx-auto mb-4" />
          <p className="text-white/50 text-sm">One moment…</p>
        </div>
      </motion.div>
    )
  }

  if (isConnecting) {
    return (
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        className="fixed inset-0 flex items-center justify-center z-10"
      >
        <div className="text-center">
          <Loader2 className="w-8 h-8 animate-spin text-violet-400 mx-auto mb-4" />
          <p className="text-white/50 text-sm">Connecting to session...</p>
        </div>
      </motion.div>
    )
  }

  // The conversation ended from the other side - its own screen, readable on
  // every visualiser, not the generic connection-failure one below.
  if (conversationEnded) {
    return <ConversationEndedOverlay isVisible />
  }

  // Error state
  if (connectionError) {
    return <ConnectionErrorScreen message={connectionError} code={connectionErrorCode} />
  }

  // True when either transcript overlay is enabled — lights up the settings icon.
  const anyTranscriptOn = showUserTranscript || showAgentTranscript

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className="fixed inset-0 z-10"
    >
      {/* Fullscreen container wrapper */}
      <div
        ref={containerRef}
        className="absolute inset-0"
        style={{ backgroundColor: currentVisualizer === 'face' ? '#000000' : undefined }}
      >
      {/* Visualizer, dimmed while speech recognition is not ready (#564) */}
      <div className={`absolute inset-0 flex items-center justify-center transition-opacity duration-500 ${sttStatus ? 'opacity-60' : ''}`}>
        <VisualizerRenderer
          type={currentVisualizer}
          audioLevel={audioLevel}
          isRemoteSpeaking={isRemoteSpeaking}
          // NOT `!isMuted`: an open mic is not someone talking. Passing it meant
          // every unmuted participant read as permanently speaking, which pinned
          // the eye-widen on and — worse — reset the idle timer on every frame,
          // so this face could never idle at all. There is no local VAD on this
          // surface yet, so say nothing rather than say something false.
        />
      </div>

      {/* The Text face: the whole conversation in writing (#92) */}
      {textFace && (
        <TextFace
          onEnd={surveyRunToken ? () => setEndConfirmOpen(true) : undefined}
          messages={messages}
          room={room}
          participantName={sessionData.participantName}
          isLoadingHistory={isLoadingHistory}
          hasMoreMessages={hasMoreMessages}
          isLoadingMore={isLoadingMore}
          onLoadMore={loadMoreMessages}
          onSendOptimisticMessage={addOptimisticMessage}
          conversationStarts={sessionData.conversationStarts}
          onOpenGallery={sessionData.visualizerLocked ? undefined : () => setIsGalleryOpen(true)}
          onOpenSupport={() => setIsSupportOpen(true)}
          isFullscreen={isFullscreen}
          onToggleFullscreen={toggleFullscreen}
        />
      )}

      {/* Speech recognition warming up (#564); nothing is heard on the Text face */}
      {!textFace && <ListeningStatusCard />}

      {/* Audio Enable Overlay - shown until user clicks to enable audio
          (not on the Text face: nothing is played there) */}
      <AnimatePresence>
        {!audioEnabled && !textFace && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.3 }}
            className="absolute inset-0 flex items-center justify-center z-30 cursor-pointer bg-black/70"
            onClick={enableAudio}
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              transition={{ duration: 0.3 }}
              className="bg-black/80 backdrop-blur-md rounded-2xl p-8 text-center max-w-md mx-4 border border-white/10"
            >
              <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-violet-500/20 flex items-center justify-center">
                <svg className="w-8 h-8 text-violet-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
                </svg>
              </div>
              <h3 className="text-white text-lg font-medium mb-2">Tap to Enable Audio</h3>
              <p className="text-white/60 text-sm">
                Click anywhere to enable audio playback and visualizer animations
              </p>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Confirm ending the conversation (#1185) */}
      <AnimatePresence>
        {endConfirmOpen && (
          <motion.div
            className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm px-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="end-conversation-title"
              className="w-full max-w-sm rounded-2xl bg-neutral-900 border border-white/10 p-6 text-center"
            >
              <h2 id="end-conversation-title" className="text-white text-lg font-medium mb-2">
                End the conversation?
              </h2>
              <p className="text-white/60 text-sm mb-6">You can't come back to it afterwards.</p>
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => setEndConfirmOpen(false)}
                  className="flex-1 py-2.5 rounded-lg border border-white/20 text-white text-sm hover:bg-white/10"
                >
                  Keep talking
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEndConfirmOpen(false)
                    setLeftByParticipant(true)
                  }}
                  className="flex-1 py-2.5 rounded-lg bg-white text-neutral-900 text-sm font-medium hover:bg-neutral-100"
                >
                  End conversation
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Top-right control buttons */}
      <motion.div
        className={`absolute top-6 right-6 flex gap-3 z-50 transition-opacity duration-300 ${
          showControls && !isGalleryOpen && !isChatOpen && !textFace ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* Microphone Button */}
        <motion.button
          onClick={toggleMicrophone}
          className={`p-3 rounded-full backdrop-blur-sm border transition-all duration-300 hover:scale-110 ${
            isMuted
              ? 'bg-red-500/20 border-red-400/40 text-red-400'
              : 'bg-green-500/20 border-green-400/40 text-green-400'
          }`}
          title={isMuted ? 'Unmute microphone (Space)' : 'Mute microphone (Space)'}
          whileHover={{ scale: 1.1 }}
          whileTap={{ scale: 0.95 }}
        >
          {isMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
        </motion.button>

        {/* Chat Button */}
        <motion.button
          onClick={() => setIsChatOpen(true)}
          className="p-3 rounded-full bg-white/10 backdrop-blur-sm border border-white/20 text-white transition-all duration-300 hover:bg-white/20 hover:scale-110"
          title="Open chat"
          whileHover={{ scale: 1.1 }}
          whileTap={{ scale: 0.95 }}
        >
          <MessageSquare className="w-5 h-5" />
        </motion.button>

        {/* Transcript Settings (#343): independent, persisted toggles for the
            participant's own spoken transcript and the agent's teleprompter. */}
        <div ref={subtitleMenuRef} className="relative">
          <motion.button
            onClick={() => setIsSubtitleMenuOpen(open => !open)}
            className={`p-3 rounded-full backdrop-blur-sm border transition-all duration-300 hover:scale-110 ${
              anyTranscriptOn
                ? 'bg-white/20 border-white/30 text-white'
                : 'bg-white/10 border-white/20 text-white/40'
            }`}
            title="Transcript settings"
            aria-haspopup="menu"
            aria-expanded={isSubtitleMenuOpen}
            whileHover={{ scale: 1.1 }}
            whileTap={{ scale: 0.95 }}
          >
            <Subtitles className={`w-5 h-5 ${!anyTranscriptOn ? 'opacity-50' : ''}`} />
          </motion.button>

          <AnimatePresence>
            {isSubtitleMenuOpen && (
              <motion.div
                role="menu"
                className="absolute right-0 top-full mt-2 w-60 rounded-2xl bg-black/70 backdrop-blur-md border border-white/15 shadow-2xl p-2"
                initial={{ opacity: 0, y: -8, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -8, scale: 0.98 }}
                transition={{ duration: 0.18, ease: 'easeOut' }}
              >
                <p className="px-3 pt-1 pb-2 text-xs font-medium uppercase tracking-wide text-white/40">
                  Transcripts
                </p>
                <TranscriptToggleRow
                  label="My transcript"
                  checked={showUserTranscript}
                  onChange={() => setShowUserTranscript(v => !v)}
                />
                <TranscriptToggleRow
                  label="Agent transcript"
                  checked={showAgentTranscript}
                  onChange={() => setShowAgentTranscript(v => !v)}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Gallery Button (only if not locked) */}
        {!sessionData.visualizerLocked && (
          <motion.button
            onClick={() => setIsGalleryOpen(true)}
            className="p-3 rounded-full bg-white/10 backdrop-blur-sm border border-white/20 text-white transition-all duration-300 hover:bg-white/20 hover:scale-110"
            title="Visualizer gallery"
            whileHover={{ scale: 1.1 }}
            whileTap={{ scale: 0.95 }}
          >
            <LayoutGrid className="w-5 h-5" />
          </motion.button>
        )}

        {/* End the conversation: only inside a survey, which goes on after it (#1185) */}
        {surveyRunToken && (
          <motion.button
            onClick={() => setEndConfirmOpen(true)}
            className="p-3 rounded-full bg-red-500/20 backdrop-blur-sm border border-red-400/40 text-red-300 transition-all duration-300 hover:bg-red-500/30 hover:scale-110"
            title="End conversation"
            aria-label="End conversation"
            whileHover={{ scale: 1.1 }}
            whileTap={{ scale: 0.95 }}
          >
            <PhoneOff className="w-5 h-5" />
          </motion.button>
        )}

        {/* Support Button */}
        <motion.button
          onClick={() => setIsSupportOpen(true)}
          className="p-3 rounded-full bg-white/10 backdrop-blur-sm border border-white/20 text-white transition-all duration-300 hover:bg-white/20 hover:scale-110"
          title="Help & Support"
          whileHover={{ scale: 1.1 }}
          whileTap={{ scale: 0.95 }}
        >
          <HelpCircle className="w-5 h-5" />
        </motion.button>

        {/* Fullscreen Button */}
        <motion.button
          onClick={toggleFullscreen}
          className="p-3 rounded-full bg-white/10 backdrop-blur-sm border border-white/20 text-white transition-all duration-300 hover:bg-white/20 hover:scale-110"
          title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          whileHover={{ scale: 1.1 }}
          whileTap={{ scale: 0.95 }}
        >
          {isFullscreen ? (
            <Minimize2 className="w-5 h-5" />
          ) : (
            <Maximize2 className="w-5 h-5" />
          )}
        </motion.button>
      </motion.div>

      {/* Support Modal */}
      <SupportModal
        isOpen={isSupportOpen}
        onClose={() => setIsSupportOpen(false)}
        failureCode={failureCode}
      />

      {/* Visualizer Gallery */}
      {!sessionData.visualizerLocked && (
        <VisualizerGallery
          isOpen={isGalleryOpen}
          onClose={() => setIsGalleryOpen(false)}
          currentVisualizer={currentVisualizer}
          onSelect={setCurrentVisualizer}
        />
      )}

      {/* Chat Panel */}
      <ParticipantChatPanel
        isOpen={isChatOpen}
        onClose={() => setIsChatOpen(false)}
        messages={messages}
        room={room}
        participantName={sessionData.participantName}
        spokenTranscriptId={teleprompterTranscriptId}
        spokenChar={teleprompterSpokenChar}
        frozenSpoken={frozenSpoken}
        isLoadingHistory={isLoadingHistory}
        hasMoreMessages={hasMoreMessages}
        isLoadingMore={isLoadingMore}
        onLoadMore={loadMoreMessages}
        onSendOptimisticMessage={addOptimisticMessage}
        conversationStarts={sessionData.conversationStarts}
      />

      {/* Teleprompter Overlay (#241): agent speech, word-by-word highlight.
          Shown while the agent is speaking; the user's own transcript overlay
          below takes over when they speak. Once time is up (#198) the agent's
          farewell owns the screen unconditionally — even if the user was
          mid-sentence — so the goodbye is highlighted like any other answer. */}
      <TeleprompterOverlay
        text={teleprompterText}
        spokenChar={teleprompterSpokenChar}
        theme={currentVisualizer}
        isVisible={showAgentTranscript && !isChatOpen && !textFace && !isAsleep && (sessionTimeUp || !userTranscript.trim())}
      />

      {/* Transcript Overlay — hidden once time is up so it can't mask the farewell. */}
      <TranscriptOverlay
        transcript={userTranscript}
        theme={currentVisualizer}
        isVisible={showUserTranscript && !textFace && !sessionTimeUp && !isAsleep}
      />

      {/* Bottom hint */}
      <motion.div
        className={`absolute bottom-4 left-1/2 -translate-x-1/2 z-40 transition-opacity duration-300 ${
          showControls && !isGalleryOpen && !isChatOpen && !textFace ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div className="text-white/40 text-sm flex items-center gap-2">
          <span>Press</span>
          <kbd className="px-2 py-1 bg-white/10 rounded text-xs">Space</kbd>
          <span>to {isMuted ? 'unmute' : 'mute'}</span>
        </div>
      </motion.div>

      {/* Participant name badge with session timer */}
      <motion.div
        className={`absolute bottom-4 right-6 z-40 transition-opacity duration-300 ${
          showControls && !isGalleryOpen && !isChatOpen && !textFace ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div className="bg-white/10 backdrop-blur-sm border border-white/20 rounded-full px-4 py-2 text-white/70 text-sm flex items-center gap-2">
          <span>{sessionData.participantName}</span>
          {sessionTimerStartedRef.current && (
            <span className="text-white/40 font-mono text-xs">
              {String(Math.floor(elapsedSeconds / 60)).padStart(2, '0')}:{String(elapsedSeconds % 60).padStart(2, '0')}
            </span>
          )}
        </div>
      </motion.div>
      {/* Auto-end warning (#198): iOS-style notification, heads-up ~30s before close */}
      {(showTimeoutWarning || sessionTimeUp) && !sessionTimedOut && !sessionCompleted && sessionData.maxSessionDurationSeconds != null && (
        <motion.div
          initial={{ opacity: 0, y: -24, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -24, scale: 0.96 }}
          transition={{ type: 'spring', stiffness: 420, damping: 32 }}
          // Center with margins, not -translate-x-1/2: framer-motion writes the
          // transform inline (y/scale) and would override a Tailwind translate.
          className="fixed top-5 inset-x-0 mx-auto z-50 w-[min(92vw,22rem)]"
          role="status"
          aria-live="polite"
        >
          <div className="flex items-center gap-3 px-3.5 py-3 rounded-[1.6rem] bg-white/80 backdrop-blur-2xl shadow-2xl ring-1 ring-black/5">
            {/* App-icon tile, iOS-notification style — red once time is up */}
            <div className={`shrink-0 w-9 h-9 rounded-[0.7rem] flex items-center justify-center shadow-sm ${sessionTimeUp ? 'bg-red-500' : 'bg-amber-500'}`}>
              <Clock className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold leading-tight text-neutral-900">
                {sessionTimeUp ? 'Time is up' : 'Session ending soon'}
              </p>
              <p className="text-[12px] leading-tight text-neutral-500 tabular-nums">
                {sessionTimeUp
                  ? 'Please wrap up.'
                  : `Ending in ${Math.max(0, sessionData.maxSessionDurationSeconds - elapsedSeconds)}s`}
              </p>
            </div>
            <button
              onClick={() => { setShowTimeoutWarning(false); setSessionTimeUp(false) }}
              className="shrink-0 text-neutral-400 hover:text-neutral-600 transition-colors"
              aria-label="Dismiss"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </motion.div>
      )}

      {/* Device check on switching from the Text face to a voice face */}
      {deviceCheckOpen && (
        <div className="fixed inset-0 z-[60] overflow-y-auto">
          <PermissionsModal
            isOpen
            participantName={sessionData.participantName}
            subtitle="Voice needs your microphone. Check it before you continue."
            actionLabel="Continue with voice"
            cancelLabel="Stay in writing"
            onComplete={() => setDeviceCheckOpen(false)}
            onCancel={() => {
              setDeviceCheckOpen(false)
              setCurrentVisualizer(TEXT_FACE)
            }}
          />
        </div>
      )}

      {/* Session Completed Overlay */}
      <SessionCompletedOverlay isVisible={showCompletedScreen} code={completionCode} />

      {/* Session Timeout Overlay */}
      <SessionTimeoutOverlay isVisible={sessionTimedOut && !sessionCompleted} code={timeLimitCode} />

      </div>{/* End fullscreen container wrapper */}
    </motion.div>
  )
}
