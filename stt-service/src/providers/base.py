"""Abstract base class for STT providers."""

from abc import ABC, abstractmethod
from typing import List, Optional
import stt_pb2


class STTSession(ABC):
    """Abstract base for session state management.

    Each session handles audio streaming for a single participant.
    The session maintains state across audio chunks and emits
    TranscriptEvent messages (partial and final).
    """

    @abstractmethod
    def process_audio(self, audio_data: bytes, sample_rate: int = 16000) -> List[stt_pb2.TranscriptEvent]:
        """Process an audio chunk and return transcript events.

        Args:
            audio_data: Raw PCM audio (16-bit, mono)
            sample_rate: Sample rate of the input audio (default 16000).
                         Provider will resample to model's required rate if needed.

        Returns:
            List of TranscriptEvent (may be empty, partial, or final)
        """
        pass

    @abstractmethod
    def reset(self) -> None:
        """Reset session state for a new utterance."""
        pass

    def set_language_hint(self, language: Optional[str]) -> None:
        """Apply an optional language hint from the agent (no-op by default).

        Providers that support language steering (e.g. Whisper) override this.
        Others ignore the hint — language detection stays independent either way.
        """
        return None

    def finalize(self) -> List[stt_pb2.TranscriptEvent]:
        """Resolve the utterance in progress because the audio stream ended.

        Called once, after the request iterator completes and before
        :meth:`close`. The agent ends the iterator when its audio source stops
        (a hang-up, or the agent shutting down), so whatever the session still
        holds for an open utterance has to be emitted here or it is lost.

        Runs off the event loop, like :meth:`process_audio`. The default
        returns nothing: a session that keeps an utterance open across chunks
        overrides this.
        """
        return []

    def close(self) -> None:
        """Release resources held by the session (no-op by default).

        Called once, when the stream is over, whether it ended cleanly, failed
        or was cancelled. Sessions that hold a connection or a thread override
        this.
        """
        return None


class STTProvider(ABC):
    """Abstract base class for STT providers.

    All STT providers must implement this interface to ensure consistent
    behavior across different engines (Sherpa-ONNX, faster-whisper, etc.).
    """

    #: Whether the server keeps this provider warm. Only when True does the
    #: server start the provider's keep-alive and pass a Warmup RPC on to it;
    #: otherwise the Warmup RPC succeeds without touching the provider. The
    #: local engines lose their warm caches when idle and keep the default.
    #: A cloud provider sets False: it has nothing local to warm, and every
    #: warm-up would be a request its operator pays for.
    keep_warm: bool = True

    @property
    @abstractmethod
    def name(self) -> str:
        """Return the provider name (e.g., 'sherpa', 'whisper')."""
        pass

    @property
    @abstractmethod
    def is_available(self) -> bool:
        """Check if this provider's dependencies are installed."""
        pass

    @abstractmethod
    async def initialize(self) -> bool:
        """Initialize the STT provider (load models, etc.).

        Returns:
            True if initialization was successful, False otherwise.
        """
        pass

    @abstractmethod
    def create_session(self, session_id: str, participant_id: str) -> Optional[STTSession]:
        """Create a new transcription session.

        Args:
            session_id: Unique session identifier
            participant_id: Identity of the speaker

        Returns:
            STTSession instance or None if provider not ready.
        """
        pass

    @abstractmethod
    async def cleanup(self) -> None:
        """Clean up any resources held by the provider."""
        pass

    async def warmup(self, duration_ms: int = 1000) -> bool:
        """Warm up provider to eliminate cold-start latency.

        Default implementation is a no-op. Subclasses (like WhisperProvider)
        should override this to run dummy inference and prime GPU caches.

        Args:
            duration_ms: Duration of dummy audio to process (default 1000ms)

        Returns:
            True if warmup was successful, False otherwise.
        """
        return True

    def start_keepalive(self) -> None:
        """Start background work that keeps the model warm. No-op by default."""

    def note_language(self, language: Optional[str]) -> None:
        """A session declared this language; providers may use it to warm up. No-op by default."""

    async def redecode(
        self, audio_data: bytes, language: str, sample_rate: int = 16000
    ) -> Optional[str]:
        """Re-decode one utterance's own audio, forced to ``language`` (#57).

        Only called for a turn the agent's ``LanguageResolver`` found doubtful
        (too short, or below its keep-text confidence bar) — never a second
        call on a confident turn, and the result is never fed back as
        detection evidence. ``None`` by default: a provider with no language
        steering (this one) cannot do this, and the caller keeps the original
        free-decode text rather than losing it. Only ``WhisperProvider``
        overrides this.
        """
        return None

    def get_capabilities(self) -> dict:
        """Return provider capabilities.

        Returns:
            Dict with capabilities like:
            {
                "supports_streaming": True,
                "supports_gpu": True,
                "supported_languages": ["en", "de"],
                "model_size_mb": 180,
            }
        """
        return {
            "supports_streaming": True,
            "supports_gpu": False,
        }


def end_of_speech_fields(gate, now: float, decode_ms: float) -> dict:
    """The end-of-speech timing a final carries (#92), as TranscriptEvent kwargs.

    Logging only. Read off the provider's turn machine: the silence it waited
    through, how long the user spoke, and every pause it rescued inside the
    continuation window. `decode_ms` is the provider's own measurement of the
    final step. Fields it cannot know are left unset rather than sent as 0.
    """
    fields = {"decode_ms": int(round(max(decode_ms, 0.0)))}
    timing = gate.endpoint_timing(now)
    if timing:
        fields.update(timing)
    fields["rescued_pauses"] = [stt_pb2.RescuedPause(**p) for p in gate.rescued_pauses]
    return fields
