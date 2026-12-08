"""Azure AI Speech STT provider.

Recognition runs against Azure while the local Silero VAD and the shared
``SpeechGate`` stay the only turn-taking authority, exactly as for the other
providers: the gate decides when an utterance starts and ends and emits the
barge-in signals (``speech_started`` / ``speech_confirmed`` / ``speech_ended``).
Azure's own segmentation timeouts are pushed to their documented maxima, so it
effectively never endpoints on its own. Only the transcription call differs.

Four things make this provider different from the local ones:

* **Audio leaves the machine only while someone speaks.** Recognition is
  started when the gate opens an utterance and stopped when it closes it, so
  silence between turns is neither sent nor billed.
* **The bridge.** The Speech SDK is callback-driven on its own threads, while
  ``process_audio()`` is a plain synchronous call per chunk. SDK threads
  therefore *produce* into a bounded queue and ``process_audio`` *drains* it
  without ever waiting on Azure.
* **The flush.** Because Azure is told not to endpoint, its final for an
  utterance only lands after recognition has been stopped. When the gate ends
  an utterance the session waits up to ``AZURE_STT_FLUSH_BUDGET_MS`` for that
  final before it degrades to the latest partial. The wait is paid at the end
  of a turn only, never on barge-in: the first voiced window to arrive during
  a flush ends it on the spot and opens the next utterance.
* **Failure is visible.** There is no retry and no fallback to a local
  provider. An Azure error is raised out of ``process_audio``, which makes the
  service abort the stream with the cause.

The recognition locale is per session and follows the language the agent
declares on ``AudioChunk.language`` (``set_language_hint``), mapped through
``AZURE_SPEECH_LOCALE_MAP``. A session that declares none is recognised in
``AZURE_STT_LOCALE``; without it, the stream fails with an error that says so.
Azure can identify a language among candidates, but this provider does not use
that: it delays every result by seconds and returns nothing for a one-word
answer.
"""

import collections
import glob
import json
import os
import queue
import re
import threading
import time
import uuid
from dataclasses import dataclass
from typing import Callable, List, Optional

import numpy as np

from .base import STTProvider, STTSession, end_of_speech_fields
from vad.speech_gate import GateConfig, GateSignal, SpeechGate
import stt_pb2

# The Speech SDK is installed only in an image built for Azure
# (--build-arg STT_PROVIDER=azure): it is proprietary, see NOTICE.md.
try:
    import azure.cognitiveservices.speech as speechsdk
    from azure.cognitiveservices.speech import audio as speech_audio
    AZURE_SPEECH_AVAILABLE = True
except ImportError:
    speechsdk = None
    speech_audio = None
    AZURE_SPEECH_AVAILABLE = False

# sherpa-onnx is a base requirement and carries the Silero binding the sherpa
# provider uses too. Guarded so a broken install reads as "unavailable".
try:
    import sherpa_onnx
    SHERPA_ONNX_AVAILABLE = True
except ImportError:
    sherpa_onnx = None
    SHERPA_ONNX_AVAILABLE = False


SAMPLE_RATE = 16000

# language -> locale, for the language an agent declares. Regional variants are
# a deployment's choice: set AZURE_SPEECH_LOCALE_MAP (de=de-CH, en=en-GB, ...).
DEFAULT_LOCALE_MAP = "de=de-DE,en=en-US,fr=fr-FR,it=it-IT"

# raw|masked|removed -> ProfanityOption. An unmapped value is fatal instead of
# silently downgraded: a misconfigured service must not report healthy.
_PROFANITY_OPTIONS = {
    "raw": "Raw",
    "masked": "Masked",
    "removed": "Removed",
}

# Azure's own segmentation, at the documented maxima, so that it never ends a
# segment before the gate does. Higher values are clamped or rejected.
_SEGMENTATION_SILENCE_MS = 5000
_SEGMENTATION_MAX_MS = 70000

# How long a stop_continuous_recognition may stay in flight before the session
# gives up and fails loudly. A stop takes around 0.2 s, so exceeding this means
# the SDK session is wedged, and silently never restarting recognition would
# be worse than raising.
_STOP_TIMEOUT_MS = 2000

# Audio kept from before the VAD triggered and handed to Azure with the
# utterance, so the first word is not clipped.
_PRE_ROLL_SAMPLES = 3200  # 200 ms

# Audio held back while a start is queued behind a stop that is still landing.
_MAX_PENDING_SAMPLES = 16 * SAMPLE_RATE

# sherpa-onnx's VadModel adds a hysteresis of its own on top of the threshold
# (0.25 s of speech before it reports speech, 0.5 s of silence before it stops).
# The gate already owns both timings (BARGE_IN_MIN_SPEECH_MS, VAD_SILENCE_*), so
# leaving the model's in place counts them twice: measured on synthesized
# German and English sentences, speech_started came about 250 ms later and
# every turn ended about 540 ms later. Both are pinned below one VAD window,
# which switches the model's hysteresis off. Exactly 0.0 fails the config's
# own validation.
_VAD_MIN_SPEECH_DURATION = 0.001
_VAD_MIN_SILENCE_DURATION = 0.001

_LOCALE_RE = re.compile(r"^[A-Za-z]{2,3}(-[A-Za-z0-9]+)+$")


class AzureSTTError(RuntimeError):
    """An Azure recognition failure, surfaced into the synchronous audio path.

    A ``RuntimeError`` subclass so nothing else needs to know about it: it
    propagates out of ``process_audio`` into ``StreamTranscribe``, which logs
    the traceback and aborts the RPC with the message.
    """


@dataclass(frozen=True)
class _LocaleChoice:
    """What a recognizer is built for: its locale, and the language its finals
    report (the code an agent declares and reads)."""

    locale: str
    language: str


@dataclass(frozen=True)
class _AzureEvent:
    """One Speech SDK callback, handed from an SDK thread to the audio path."""

    kind: str            # "partial" | "final" | "error" | "stopped"
    text: str = ""
    confidence: float = 0.0
    detail: str = ""     # error code + details, or the cancellation reason
    # Which continuous-recognition run produced this. The SDK keeps delivering
    # events for a run after the stop that ended it, so without this an event
    # belonging to utterance N can be folded into utterance N+1.
    run_id: int = -1


class _AsyncHandleReaper:
    """Resolves Speech SDK ``ResultFuture``s away from the audio path.

    ``start_continuous_recognition_async`` / ``stop_continuous_recognition_async``
    hand back a ``ResultFuture`` whose native async handle is released **only**
    inside ``ResultFuture.get()``, and ``ResultFuture`` has no ``__del__``.
    Dropping the future therefore leaks that handle for the lifetime of the
    process, and this provider issues one start and one stop per user
    utterance in a shared, long-lived service.

    ``get()`` blocks until the operation completes (around 0.2 s for a stop),
    which is why ``process_audio`` does not call it: the audio of that stream,
    and with it the VAD's view of the conversation, would stand still for as
    long. One daemon thread drains the work instead, strictly in submission
    order, which is also what makes it safe to queue a recognizer's teardown
    behind its own in-flight stop.

    One reaper per provider, shared by its sessions: a wedged stop delays other
    sessions' handle release, but the alternative is a thread per session, and
    the live path already fails loudly on a stop that never completes (see
    ``_STOP_TIMEOUT_MS``).
    """

    def __init__(self, name: str = "azure-stt-reaper") -> None:
        self._work: "queue.Queue[Optional[tuple]]" = queue.Queue()
        self._thread = threading.Thread(target=self._run, name=name, daemon=True)
        self._thread.start()

    def submit(self, work: Callable[[], None], what: str) -> None:
        """Run ``work`` on the reaper thread, after everything already queued."""
        self._work.put((work, what))

    def resolve(self, future, what: str) -> None:
        """Release ``future``'s native handle once its operation completes."""
        if future is not None:
            self.submit(future.get, what)

    def _run(self) -> None:
        while True:
            item = self._work.get()
            if item is None:
                return
            work, what = item
            try:
                work()
            except Exception as e:
                # Reaping is best-effort bookkeeping; the live path reports
                # recognition failures through the event queue.
                print(f"[AzureSTT] {what} raised while being reaped: {e}")

    def shutdown(self, timeout: float = 5.0) -> None:
        """Stop the thread once everything already submitted has been run."""
        self._work.put(None)
        self._thread.join(timeout)
        if self._thread.is_alive():
            print(f"[AzureSTT] WARNING: async-handle reaper did not stop within {timeout}s")


# --------------------------------------------------------------------------
# Environment helpers
# --------------------------------------------------------------------------
def _env_str(name: str, default: str = "") -> str:
    """Read a string env var, trimming whitespace only (never a '#').

    For the key, which is the one value nothing may be cut out of. Every
    other setting goes through _env_scalar.
    """
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip() or default


def _env_scalar(name: str, default: str) -> str:
    """Read a setting, tolerating a trailing ``# comment``.

    Some env-file parsers (docker's ``--env-file``, for one) pass an inline
    comment through as part of the value, and ``.env.example`` carries comments
    on many of its lines. Tolerating them is cheaper than a crash at startup.
    None of the values read this way can contain a ``#``.
    """
    raw = os.getenv(name)
    if raw is None:
        return default
    value = raw.split("#", 1)[0].strip()
    return value or default


def _env_int(name: str, default: int) -> int:
    try:
        return int(float(_env_scalar(name, str(default))))
    except ValueError:
        print(f"[AzureSTTProvider] WARNING: {name} is not a number, using {default}")
        return default


def _env_float(name: str, default: float) -> float:
    try:
        return float(_env_scalar(name, str(default)))
    except ValueError:
        print(f"[AzureSTTProvider] WARNING: {name} is not a number, using {default}")
        return default


def _base_language(locale: str) -> str:
    """``de-CH`` -> ``de``: the language code an agent declares and reads."""
    return locale.split("-", 1)[0].lower()


def _parse_locale_map(raw: str) -> dict:
    """Parse ``<language>=<locale>,<language>=<locale>`` into a dict."""
    mapping = {}
    for entry in raw.split(","):
        entry = entry.strip()
        if not entry or "=" not in entry:
            continue
        language, locale = entry.split("=", 1)
        language, locale = language.strip().lower(), locale.strip()
        if language and locale:
            mapping[language] = locale
    return mapping


def _parse_fallback_locale(raw: str) -> str:
    """Parse ``AZURE_STT_LOCALE``: nothing, or exactly one full locale.

    Raises ValueError for anything else, so that the mistake stops the service
    at startup instead of every session that needs the value.
    """
    value = raw.strip()
    if not value:
        return ""
    if "," in value:
        raise ValueError(
            "AZURE_STT_LOCALE takes exactly one locale. A session that declares no "
            "language is recognised in it; identifying the language among several "
            "is not supported"
        )
    if not _LOCALE_RE.match(value):
        raise ValueError(
            f"AZURE_STT_LOCALE: '{value}' is not a full locale such as en-US"
        )
    return value


# --------------------------------------------------------------------------
# Silero VAD, through sherpa-onnx's binding
# --------------------------------------------------------------------------
def find_vad_model() -> Optional[str]:
    """The Silero VAD model file, or None when there is none.

    The same lookup as ``SherpaProvider._create_vad_model``: an explicit
    ``SILERO_VAD_MODEL_PATH``, then the known place inside
    ``SILERO_VAD_CACHE_DIR``, then a search of that directory.
    """
    cache_dir = os.getenv("SILERO_VAD_CACHE_DIR", os.path.expanduser("~/.cache/silero-vad"))
    model_path = os.getenv("SILERO_VAD_MODEL_PATH") or os.path.join(
        cache_dir, "snakers4_silero-vad", "src", "silero_vad", "data", "silero_vad.onnx",
    )
    if os.path.exists(model_path):
        return model_path
    found = sorted(glob.glob(os.path.join(cache_dir, "**", "silero_vad.onnx"), recursive=True))
    return found[0] if found else None


def create_vad(model_path: str, threshold: float):
    """One Silero VAD for exactly one session.

    The model carries recurrent state per audio stream, so an instance shared
    between sessions would mix their audio into one state. Building one is
    cheap next to a session, and it happens off the event loop, at the
    session's first audio.
    """
    config = sherpa_onnx.VadModelConfig()
    config.silero_vad.model = model_path
    config.silero_vad.threshold = float(threshold)
    config.silero_vad.min_speech_duration = _VAD_MIN_SPEECH_DURATION
    config.silero_vad.min_silence_duration = _VAD_MIN_SILENCE_DURATION
    config.sample_rate = SAMPLE_RATE
    config.num_threads = 1
    return sherpa_onnx.VadModel.create(config)


class AzureSTTSession(STTSession):
    """Azure continuous recognition, driven by the shared turn machine.

    The gate's three states (IDLE / SPEAKING / MAYBE_ENDING) are the turn. On
    top of them the session has one state of its own, the flush: the utterance
    is over for the gate, recognition has been stopped, and Azure's final is
    still on its way.

    The recognizer is built at the first utterance, for the locale in force
    then, and reused across turns; a restart of a warm recognizer costs a few
    milliseconds. It is rebuilt when the declared language changes.
    """

    def __init__(
        self,
        session_id: str,
        participant_id: str,
        speech_config,
        vad_factory: Callable[[], object],
        reaper: _AsyncHandleReaper,
        config: dict,
    ):
        self.session_id = session_id
        self.participant_id = participant_id
        self._speech_config = speech_config
        self._vad_factory = vad_factory
        self._reaper = reaper
        self.config = config

        # Voiced-or-not, per window. The model is built at the first audio:
        # create_session runs on the service's event loop.
        self.vad_model = None
        self.vad_window = 0
        self.vad_threshold = config.get('vad_threshold', 0.5)
        self.rms_threshold = config.get('rms_threshold', 0.008)
        self._window_buffer = np.empty(0, dtype=np.int16)
        self._pre_roll = np.empty(0, dtype=np.int16)

        # Turn boundaries: the shared machine, driven on AUDIO time (seconds of
        # audio seen), as the sherpa provider drives it. Chunk arrival is
        # bursty, and every window of one chunk would otherwise share a
        # timestamp, so endpointing would depend on how the network sliced the
        # stream. Everything that waits on Azure or on the stream itself runs
        # on the monotonic clock instead (see process_audio).
        self.gate = SpeechGate(GateConfig(
            silence_duration_ms=config.get('silence_duration_ms', 800),
            continuation_window_ms=config.get('continuation_window_ms', 1000),
            barge_in_min_speech_ms=config.get('barge_in_min_speech_ms', 600),
            max_endpointing_delay_ms=config.get('max_endpointing_delay_ms', 2000),
            sample_rate=SAMPLE_RATE,
        ))
        self.audio_position = 0.0
        self.max_speech_duration_ms = config.get('max_speech_duration_ms', 30000)
        self.audio_inactivity_timeout_ms = config.get('audio_inactivity_timeout_ms', 1500)
        self._last_audio_at = 0.0
        self.chunk_count = 0

        # Language
        self.locale_map = dict(config.get('locale_map') or {})
        self.fallback_locale = config.get('fallback_locale') or ""
        self._language_hint: Optional[str] = None
        self._choice: Optional[_LocaleChoice] = None
        self._warned_no_language = False

        # Azure
        self.flush_budget_ms = config.get('flush_budget_ms', 300)
        self.confidence_floor = config.get('confidence_floor', 0.30)

        self.transcript_id = None

        # --- SDK -> audio-path bridge ---------------------------------------
        self._events: "queue.Queue[_AzureEvent]" = queue.Queue(
            maxsize=config.get('event_queue_max', 256)
        )
        # Set whenever an SDK thread queued something, so finalize() can wait
        # for Azure without polling.
        self._wake = threading.Event()
        self._error: Optional[AzureSTTError] = None
        self._overflow_error: Optional[AzureSTTError] = None
        self._dropped_partials = 0

        # Latest text we could degrade to, plus any segments Azure endpointed
        # on its own mid-utterance (not authoritative, see _drain).
        self._latest_partial = ""
        self._final_prefix = ""
        # Whether this utterance's text has already reached the consumer. The
        # confidence floor can only discard an utterance nothing has been said
        # about yet, see _resolve_flush.
        self._partials_emitted = False

        # Recognition lifecycle
        self._recognizer = None
        self._audio_config = None
        self._push_stream = None
        self._recognition_running = False
        self._stop_pending = False
        self._stop_issued_at = 0.0
        self._start_queued = False
        self._pending_writes: List[np.ndarray] = []
        self._pending_write_samples = 0
        # Recognition runs are numbered so that events from a run that has
        # already been stopped cannot be attributed to a later utterance.
        # _utterance_run_id is the run carrying the currently open utterance's
        # audio, or -1 when no run has been started for it yet.
        self._run_id = 0
        self._utterance_run_id = -1
        # Which run an SDK event belongs to. A callback cannot read _run_id for
        # that: by the time it fires, the next run may already have been
        # issued. Each start hands its run id to the SDK thread through this
        # queue, and the SDK's session_started, which precedes every other
        # event of a recognition, picks it up.
        self._issued_runs: "collections.deque[int]" = collections.deque()
        self._sdk_run = -1
        # Which recognizer the session is listening to. A callback the SDK had
        # already picked up can still fire after its recognizer was replaced;
        # it carries the generation it was connected under and is dropped.
        self._generation = 0
        self._closed = False

        # Flush state
        self._flushing = False
        self._flush_deadline = 0.0
        self._flush_started = 0.0
        # True when the session ended the utterance itself (see
        # _force_endpoint). Audio that arrives during such a flush is held
        # back until it is over.
        self._flush_forced = False
        self._held: List[np.ndarray] = []
        self._held_samples = 0
        # The end-of-speech timing of the utterance being flushed, read off
        # the gate when the flush began: by the time the final is built, the
        # gate may already be counting the next utterance.
        self._flush_timing: dict = {}

        # Counters, for tests and for reading a session's health off its log.
        self.degraded_finals = 0
        self.discarded_finals = 0
        self.low_confidence_finals = 0
        self.stale_events = 0

        print(f"[AzureSTTSession] Session {session_id} ready "
              f"(flush_budget_ms={self.flush_budget_ms}, "
              f"confidence_floor={self.confidence_floor})")

    # ----------------------------------------------------------------------
    # State, as the rest of the service and the tests read it
    # ----------------------------------------------------------------------
    @property
    def state(self) -> str:
        """IDLE, SPEAKING or MAYBE_ENDING from the gate, or FLUSHING."""
        return "FLUSHING" if self._flushing else self.gate.state

    @property
    def locale(self) -> str:
        """The locale the current recognizer was built for."""
        return self._choice.locale if self._choice else ""

    # The gate's own bookkeeping, readable under the names the other sessions
    # use for it.
    @property
    def speech_start_time(self):
        return self.gate.speech_start_time

    @property
    def silence_start_time(self):
        return self.gate.silence_start_time

    @property
    def pending_final_time(self):
        return self.gate.pending_final_time

    @property
    def voiced_samples(self) -> int:
        return self.gate.voiced_samples

    @property
    def barge_in_signalled(self) -> bool:
        return self.gate.barge_in_signalled

    # ----------------------------------------------------------------------
    # Speech SDK callbacks: these run on SDK threads, never on the audio path
    # ----------------------------------------------------------------------
    def _emit(self, event: _AzureEvent) -> None:
        """Hand one SDK event to the consumer. Partials are droppable."""
        try:
            self._events.put_nowait(event)
            self._wake.set()
            return
        except queue.Full:
            pass

        if event.kind == "partial":
            # The next partial supersedes this one anyway.
            self._dropped_partials += 1
            if self._dropped_partials % 100 == 1:
                print(f"[AzureSTTSession] WARNING: event queue full, dropped "
                      f"{self._dropped_partials} partial(s). Is process_audio still being called?")
            return

        # A final / error / stopped is the only copy that will ever exist, so
        # it takes the place of the partials in the queue. Only partials are
        # evicted: an earlier final or stop is just as irreplaceable. Done
        # under the queue's own lock, so the consumer sees either state whole.
        with self._events.mutex:
            pending = self._events.queue
            kept = [queued for queued in pending if queued.kind != "partial"]
            self._dropped_partials += len(pending) - len(kept)
            pending.clear()
            pending.extend(kept)
            if len(pending) < self._events.maxsize:
                pending.append(event)
                self._events.not_empty.notify()
            else:
                # Nothing left to evict. Last-resort slot: a plain attribute
                # assignment, atomic in CPython.
                self._overflow_error = AzureSTTError(
                    f"azure event queue overflow, dropped {event.kind}"
                )
        self._wake.set()

    def _current(self, generation: Optional[int]) -> bool:
        return generation is None or generation == self._generation

    def _on_session_started(self, evt, generation: Optional[int] = None) -> None:
        """The SDK began the recognition of the oldest start not yet begun."""
        if not self._current(generation):
            return
        try:
            self._sdk_run = self._issued_runs.popleft()
        except IndexError:
            pass

    def _on_recognizing(self, evt, generation: Optional[int] = None) -> None:
        if not self._current(generation):
            return
        self._emit(_AzureEvent("partial", text=evt.result.text or "", run_id=self._sdk_run))

    def _on_recognized(self, evt, generation: Optional[int] = None) -> None:
        if not self._current(generation):
            return
        result = evt.result
        if result.reason == speechsdk.ResultReason.RecognizedSpeech:
            self._emit(_AzureEvent(
                "final",
                text=result.text or "",
                confidence=self._confidence_of(result),
                run_id=self._sdk_run,
            ))
        elif result.reason == speechsdk.ResultReason.NoMatch:
            # Still a resolution signal for a pending flush.
            self._emit(_AzureEvent("final", text="", confidence=0.0, run_id=self._sdk_run))

    def _on_canceled(self, evt, generation: Optional[int] = None) -> None:
        if not self._current(generation):
            return
        details = evt.cancellation_details
        reason = getattr(details, "reason", None)
        if reason == speechsdk.CancellationReason.Error:
            self._emit(_AzureEvent(
                "error",
                detail=f"{getattr(details, 'code', '?')}: {getattr(details, 'error_details', '')}",
                run_id=self._sdk_run,
            ))
        else:
            # EndOfStream / CancelledByUser: the normal outcome of a stop.
            self._emit(_AzureEvent("stopped", detail=str(reason), run_id=self._sdk_run))

    def _on_session_stopped(self, evt, generation: Optional[int] = None) -> None:
        if not self._current(generation):
            return
        self._emit(_AzureEvent("stopped", run_id=self._sdk_run))

    @staticmethod
    def _confidence_of(result) -> float:
        """NBest[0].Confidence of a final. Needs ``OutputFormat.Detailed``."""
        try:
            payload = json.loads(result.json)
            nbest = payload.get("NBest") or []
            if nbest:
                return float(nbest[0].get("Confidence", 0.0))
        except Exception as e:
            print(f"[AzureSTTSession] Could not read NBest confidence: {e}")
        return 0.0

    # ----------------------------------------------------------------------
    # Language
    # ----------------------------------------------------------------------
    def set_language_hint(self, language: Optional[str]) -> None:
        """Take the language the agent declares for this session.

        Called before every chunk, also with an empty value when the agent
        declares none (or no longer does). It decides the recognition locale
        of the NEXT utterance; an utterance already open keeps its recognizer.
        """
        hint = (language or "").strip().lower()
        hint = hint if hint and hint != "auto" else None
        if hint != self._language_hint:
            print(f"[AzureSTTSession] Declared language is now '{hint}' "
                  f"(was '{self._language_hint}')")
            self._language_hint = hint

    def _choose_locale(self) -> _LocaleChoice:
        """The locale to recognise the utterance that is starting in."""
        hint = self._language_hint
        if hint:
            locale = self.locale_map.get(hint)
            if not locale:
                # AZURE_STT_LOCALE does not apply: the agent speaks this
                # language, and hearing another one is the failure to avoid.
                raise AzureSTTError(
                    f"no Azure locale for the declared language '{hint}'. Add it to "
                    f"AZURE_SPEECH_LOCALE_MAP (it maps {sorted(self.locale_map)})"
                )
            return _LocaleChoice(locale, hint)

        if not self.fallback_locale:
            raise AzureSTTError(
                "the session declares no language, and Azure recognises one locale at "
                "a time. Declare a language on the agent or in the plan, or set "
                "AZURE_STT_LOCALE to the locale such sessions are spoken in"
            )
        return _LocaleChoice(self.fallback_locale, _base_language(self.fallback_locale))

    # ----------------------------------------------------------------------
    # Recognizer
    # ----------------------------------------------------------------------
    def _ensure_recognizer(self, choice: _LocaleChoice) -> None:
        """Have a recognizer for ``choice``, building or replacing as needed."""
        if self._recognizer is not None and choice == self._choice:
            return
        if self._recognizer is not None:
            print(f"[AzureSTTSession] Locale changes from {self.locale} to "
                  f"{choice.locale}: replacing the recognizer")
            self._release_recognizer()

        stream_format = speech_audio.AudioStreamFormat(
            samples_per_second=SAMPLE_RATE, bits_per_sample=16, channels=1
        )
        push_stream = speech_audio.PushAudioInputStream(stream_format=stream_format)
        audio_config = speech_audio.AudioConfig(stream=push_stream)
        # The SpeechConfig is shared by every session and names no language;
        # the locale is this recognizer's own.
        recognizer = speechsdk.SpeechRecognizer(
            speech_config=self._speech_config,
            audio_config=audio_config,
            language=choice.locale,
        )
        self._generation += 1
        generation = self._generation
        recognizer.session_started.connect(
            lambda evt: self._on_session_started(evt, generation))
        recognizer.recognizing.connect(lambda evt: self._on_recognizing(evt, generation))
        recognizer.recognized.connect(lambda evt: self._on_recognized(evt, generation))
        recognizer.canceled.connect(lambda evt: self._on_canceled(evt, generation))
        recognizer.session_stopped.connect(
            lambda evt: self._on_session_stopped(evt, generation))

        self._recognizer = recognizer
        self._audio_config = audio_config
        self._push_stream = push_stream
        self._choice = choice
        print(f"[AzureSTTSession] Recognizer ready (locale={self.locale})")

    def _release_recognizer(self) -> None:
        """Let go of the recognizer, its signal handlers and its push stream.

        The order matters. The signals hold a reference to this session
        and fire on SDK threads, so they go first: otherwise a late event
        reaches a session that has moved on, and the recognizer <-> session
        reference cycle keeps the native recognizer and its connection alive.
        The push stream is then closed *behind* any in-flight start or stop,
        never out from under it: the reaper is FIFO, so submitting the
        teardown after those futures is enough to order it.
        """
        recognizer, push_stream = self._recognizer, self._push_stream
        if recognizer is not None:
            for signal in (recognizer.session_started, recognizer.recognizing,
                           recognizer.recognized, recognizer.canceled,
                           recognizer.session_stopped):
                try:
                    signal.disconnect_all()
                except Exception as e:
                    print(f"[AzureSTTSession] Could not disconnect SDK signal: {e}")

            if self._recognition_running:
                try:
                    self._reaper.resolve(
                        recognizer.stop_continuous_recognition_async(),
                        "stop_continuous_recognition (release)",
                    )
                except Exception as e:
                    print(f"[AzureSTTSession] Stop on release failed: {e}")

        self._recognizer = None
        self._audio_config = None
        self._push_stream = None
        self._choice = None
        self._recognition_running = False
        self._stop_pending = False
        self._start_queued = False
        self._pending_writes = []
        self._pending_write_samples = 0
        # Whatever the old recognizer still had queued belongs to no run now,
        # and whatever it still delivers is no longer listened to.
        self._run_id += 1
        self._generation += 1
        self._issued_runs.clear()
        self._sdk_run = -1

        if recognizer is None and push_stream is None:
            return

        def _teardown(push_stream=push_stream, recognizer=recognizer) -> None:
            try:
                if push_stream is not None:
                    push_stream.close()
            except Exception as e:
                print(f"[AzureSTTSession] Push stream close failed: {e}")
            # `recognizer` is bound here purely so that the reaper thread holds
            # the last reference to it: it must not be finalised before its own
            # queued stop future has been resolved.
            del recognizer

        self._reaper.submit(_teardown, f"session {self.session_id} recognizer teardown")

    # ----------------------------------------------------------------------
    # Recognition lifecycle
    # ----------------------------------------------------------------------
    def _start_recognition(self) -> None:
        """Start recognition, deferring if a previous stop is still in flight."""
        if self._recognition_running:
            return
        if self._stop_pending:
            # Starting while the SDK is still tearing the previous run down is
            # undefined; queue instead and feed the audio in once it lands.
            self._start_queued = True
            return
        self._do_start()

    def _do_start(self) -> None:
        # A new run. Its id is handed to the SDK thread before the start is
        # issued, so the session_started that follows finds it.
        self._run_id += 1
        self._issued_runs.append(self._run_id)
        try:
            # Non-blocking: the SDK buffers the push stream, so writing before
            # the future resolves is safe. The future still goes to the reaper:
            # dropping it leaks the native async handle (see
            # _AsyncHandleReaper), and .get() would block the audio path.
            future = self._recognizer.start_continuous_recognition_async()
        except Exception as e:
            self._error = AzureSTTError(f"start_continuous_recognition failed: {e}")
            return
        self._reaper.resolve(future, "start_continuous_recognition")

        # Everything the SDK still delivers for the previous run is stale from
        # here on; if an utterance is open, this run is the one carrying its
        # audio.
        if self._utterance_active():
            self._utterance_run_id = self._run_id

        self._recognition_running = True
        self._start_queued = False
        self._flush_pending_writes()

    def _stop_recognition(self, now: float) -> None:
        if not self._recognition_running:
            return
        future = None
        try:
            # Non-blocking on purpose, see _do_start.
            future = self._recognizer.stop_continuous_recognition_async()
        except Exception as e:
            self._error = AzureSTTError(f"stop_continuous_recognition failed: {e}")
        self._reaper.resolve(future, "stop_continuous_recognition")
        self._recognition_running = False
        self._stop_pending = True
        self._stop_issued_at = now

    def _feed_azure(self, samples: np.ndarray) -> None:
        """Push audio at Azure, or hold it until recognition starts."""
        if not len(samples):
            return
        samples = np.asarray(samples, dtype=np.int16)
        if self._recognition_running:
            self._push_stream.write(samples.tobytes())
            return
        if not self._start_queued:
            # Not recognising and not about to: nothing to do.
            return
        self._pending_writes.append(samples)
        self._pending_write_samples += len(samples)
        while self._pending_write_samples > _MAX_PENDING_SAMPLES and self._pending_writes:
            dropped = self._pending_writes.pop(0)
            self._pending_write_samples -= len(dropped)

    def _flush_pending_writes(self) -> None:
        for samples in self._pending_writes:
            self._push_stream.write(samples.tobytes())
        self._pending_writes = []
        self._pending_write_samples = 0

    # ----------------------------------------------------------------------
    # Draining the SDK events
    # ----------------------------------------------------------------------
    def _drain(self, now: float) -> List[stt_pb2.TranscriptEvent]:
        """Consume everything the SDK threads queued. Never blocks."""
        events = []

        while True:
            try:
                event = self._events.get_nowait()
            except queue.Empty:
                break

            if event.kind == "error":
                # Sticky: once set, every later process_audio re-raises, so the
                # failure cannot be outlived by a retry loop.
                if self._error is None:
                    print(f"[AzureSTTSession] Azure recognition error: {event.detail}")
                    self._error = AzureSTTError(f"azure recognition failed: {event.detail}")
                # Stop draining: the caller raises immediately, and the queued
                # remainder (typically the matching "stopped") must not be
                # acted on. Restarting recognition into a failing session is
                # pointless.
                break

            if event.kind == "stopped":
                # A stop is signalled twice (canceled(EndOfStream) and then
                # session_stopped), and a stop belonging to an older run can
                # still be queued once a new one is live. Acting on either
                # would tear down the wrong recognition and, in the branch
                # below, start a second one on top of a running recognizer.
                if event.run_id != self._run_id:
                    continue
                if not self._stop_pending and not self._recognition_running:
                    continue  # already handled for this run
                self._stop_pending = False
                self._recognition_running = False
                if self._flushing and self._start_queued:
                    # The utterance being flushed never reached Azure: it began
                    # while this stop was landing, and ended before it had.
                    # Its audio is still held. Send it now and ask for its
                    # final; the flush budget starts over, because this is the
                    # moment the wait for Azure begins.
                    self._do_start()
                    self._stop_recognition(now)
                    self._flush_started = now
                    self._flush_deadline = now + self.flush_budget_ms / 1000.0
                elif self._flushing:
                    resolved = self._resolve_flush(now, final_text=None)
                    if resolved:
                        events.append(resolved)
                elif self._start_queued:
                    # Only restart if the utterance that asked for it is still
                    # open; otherwise recognition would sit open over silence.
                    if self._utterance_active():
                        self._do_start()
                    else:
                        self._start_queued = False
                elif self.gate.is_active:
                    # Azure ended its own session mid-utterance; restart so the
                    # rest of the turn is still recognised.
                    print("[AzureSTTSession] Azure session stopped mid-utterance, restarting recognition")
                    self._do_start()
                continue

            if event.kind == "partial":
                # A partial from a run that no longer carries the open
                # utterance is stale: it must not become the text a later
                # flush degrades to.
                if not self._belongs_to_utterance(event):
                    self._count_stale(event)
                    continue
                if event.text and self._utterance_active():
                    self._latest_partial = self._join_prefix(event.text)
                    partial = self._emit_partial(event.text)
                    if partial:
                        events.append(partial)
                continue

            if event.kind == "final":
                if not self._belongs_to_utterance(event):
                    self._count_stale(event)
                    continue
                if self._flushing:
                    resolved = self._resolve_flush(
                        now, final_text=event.text, confidence=event.confidence)
                    if resolved:
                        events.append(resolved)
                elif event.text and self._utterance_active():
                    # Azure endpointed on its own. NOT authoritative: the gate
                    # decides when the turn is over. Fold it into the running
                    # text and report it as a partial.
                    self._final_prefix = self._join_prefix(event.text)
                    self._latest_partial = self._final_prefix
                    partial = self._emit_partial(event.text)
                    if partial:
                        events.append(partial)
                # An empty (NoMatch) final outside a flush is ignored entirely.
                continue

        return events

    def _utterance_active(self) -> bool:
        """True while an utterance is open (so late SDK events can be ignored)."""
        return bool(self.transcript_id) and (self.gate.is_active or self._flushing)

    def _belongs_to_utterance(self, event: _AzureEvent) -> bool:
        """True iff ``event`` came from the run carrying the open utterance.

        ``_utterance_active()`` alone is not enough, because it only says that
        *some* utterance is open. The Speech SDK keeps delivering events for a
        run after the stop that ended it: the real final arrives 0.1 to 0.2 s
        after ``stop_continuous_recognition_async``, i.e. after a flush budget
        shorter than that has already emitted utterance N's degraded final.
        Without this check that late final lands while utterance N+1 is open
        and ``_join_prefix`` prepends N's whole transcript to N+1's: turn N is
        sent to the agent twice and turn N+1 is corrupted.
        """
        return event.run_id >= 0 and event.run_id == self._utterance_run_id

    def _count_stale(self, event: _AzureEvent) -> None:
        """Record a dropped late event. Empty ones are routine and stay quiet."""
        if not event.text:
            return
        self.stale_events += 1
        if self.stale_events <= 5 or self.stale_events % 50 == 0:
            print(f"[AzureSTTSession] Dropped stale {event.kind} from run {event.run_id} "
                  f"(utterance run={self._utterance_run_id}, state={self.state}): "
                  f"'{event.text[:60]}'")

    def _join_prefix(self, text: str) -> str:
        """Concatenate Azure's self-endpointed segments with the live text."""
        return f"{self._final_prefix} {text}".strip() if self._final_prefix else text.strip()

    def _emit_partial(self, text: str) -> Optional[stt_pb2.TranscriptEvent]:
        """Build a partial event, if one belongs to an active transcript.

        Partials never carry a confidence (Azure does not provide one for
        them), and the confidence floor never applies to them.
        """
        if not text or not self._utterance_active():
            return None
        # From here the consumer has seen this utterance's text, which is what
        # the confidence floor in _resolve_flush keys off.
        self._partials_emitted = True
        return stt_pb2.TranscriptEvent(
            text=self._latest_partial or text,
            is_final=False,
            transcript_id=self.transcript_id or "",
            participant_id=self.participant_id,
            confidence=0.0,
            timestamp_ms=int(time.time() * 1000),
        )

    def _boundary_event(
        self, *, started: bool = False, confirmed: bool = False, ended: bool = False,
    ) -> stt_pb2.TranscriptEvent:
        """A textless VAD event marking an edge of "the user is talking".

        From the gate alone, so it costs nothing and arrives at once: the
        agent ducks its own voice on ``started``, restores it on ``ended`` when
        the user turned out to be backchannelling, and yields the floor on
        ``confirmed``.
        """
        return stt_pb2.TranscriptEvent(
            text="",
            is_final=False,
            transcript_id=self.transcript_id or "",
            participant_id=self.participant_id,
            confidence=0.0,
            timestamp_ms=int(time.time() * 1000),
            speech_started=started,
            speech_confirmed=confirmed,
            speech_ended=ended,
        )

    def _final_event(
        self, text: str, confidence: float, elapsed_ms: float
    ) -> stt_pb2.TranscriptEvent:
        """A final, with the language it was recognised in and its timing."""
        # The recognizer hears one locale, so the language is known, not
        # detected, and says so with 1.0, as a Whisper session pinned to a
        # language does. A degraded final was recognised in it just the same.
        language = self._choice.language if self._choice is not None else ""

        timing = dict(self._flush_timing)
        # The wait for Azure's final is this provider's decode step.
        timing["decode_ms"] = int(round(max(elapsed_ms, 0.0)))
        return stt_pb2.TranscriptEvent(
            text=text,
            is_final=True,
            transcript_id=self.transcript_id or "",
            participant_id=self.participant_id,
            confidence=float(confidence),
            timestamp_ms=int(time.time() * 1000),
            detected_language=language,
            language_confidence=1.0 if language else 0.0,
            **timing,
        )

    # ----------------------------------------------------------------------
    # Flush
    # ----------------------------------------------------------------------
    def _begin_flush(self, now: float) -> None:
        """The utterance is over: stop Azure and wait for its final."""
        # Read the timing off the gate now. After FINALIZE it holds what it
        # recorded; when the session ends the utterance itself, it measures
        # live. Either way the next utterance has not touched it yet.
        self._flush_timing = end_of_speech_fields(self.gate, self.audio_position, 0.0)
        self._stop_recognition(now)
        self._flushing = True
        self._flush_started = now
        self._flush_deadline = now + self.flush_budget_ms / 1000.0

    def _force_endpoint(self, now: float, why: str) -> None:
        """End the open utterance without waiting for the gate to do it.

        The speaker may not have stopped at all (the length limit cuts a long
        turn in two). Speech during a flush normally ends it at once, which
        would cost this utterance Azure's final every time. So the audio that
        arrives during a forced flush is held back, for at most the flush
        budget, and goes through the gate once the flush is over.
        """
        print(f"[AzureSTTSession] {why}: ending the utterance")
        self._begin_flush(now)
        self._flush_forced = True
        self.gate.reset()

    def _resolve_flush(
        self,
        now: float,
        final_text: Optional[str],
        confidence: float = 0.0,
    ) -> Optional[stt_pb2.TranscriptEvent]:
        """End the flush. ``final_text=None`` degrades to the latest partial."""
        elapsed_ms = (now - self._flush_started) * 1000
        event = None

        text = self._join_prefix(final_text) if final_text else ""
        if text:
            if confidence < self.confidence_floor and not self._partials_emitted:
                # A transcript below the floor must not start a turn. Nothing
                # about this utterance has reached the consumer, so dropping
                # it is a complete discard.
                self.discarded_finals += 1
                print(f"[AzureSTTSession] Discarded final below confidence floor "
                      f"({confidence:.4f} < {self.confidence_floor}): '{text}'")
            else:
                if confidence < self.confidence_floor:
                    # The floor cannot un-send what has already been sent. This
                    # utterance's partials carried the same text and have
                    # already driven the consumer: the agent SDK starts a
                    # barge-in on a partial and resolves it only on a final
                    # WITH text, so suppressing the final here would leave the
                    # agent muted until its watchdog, and outside barge-in
                    # would leave the turn unanswered. Emitting is strictly
                    # better; the real confidence rides along on the event.
                    self.low_confidence_finals += 1
                    print(f"[AzureSTTSession] WARNING: final below confidence floor "
                          f"({confidence:.4f} < {self.confidence_floor}) after partials were "
                          f"already emitted, emitting it so the turn resolves: '{text}'")
                else:
                    print(f"[AzureSTTSession] Final after {elapsed_ms:.0f}ms "
                          f"(confidence={confidence:.4f}): '{text}'")
                event = self._final_event(text, confidence, elapsed_ms)
        else:
            # No usable final: either the budget expired, or Azure returned
            # NoMatch. Degrade to whatever the last partial said. There is no
            # score to compare, so the confidence floor does not apply.
            degraded = self._latest_partial.strip()
            if degraded:
                self.degraded_finals += 1
                print(f"[AzureSTTSession] WARNING: degraded to latest partial after "
                      f"{elapsed_ms:.0f}ms (budget={self.flush_budget_ms}ms): '{degraded}'")
                event = self._final_event(degraded, 0.0, elapsed_ms)
            else:
                print(f"[AzureSTTSession] WARNING: no transcript after {elapsed_ms:.0f}ms "
                      f"(budget={self.flush_budget_ms}ms), emitting nothing")

        self._end_utterance()
        return event

    def _end_utterance(self) -> None:
        """Forget the utterance that was just resolved. Leaves recognition stopped.

        The audio side is deliberately left alone: the VAD keeps its state and
        the pre-roll keeps the audio heard during the flush, so an utterance
        that starts right after this one, or ended its flush, has its onset.
        """
        self._flushing = False
        self._flush_forced = False
        self._flush_deadline = 0.0
        self._flush_started = 0.0
        self._flush_timing = {}
        self.transcript_id = None
        self._latest_partial = ""
        self._final_prefix = ""
        self._partials_emitted = False
        self._utterance_run_id = -1
        self._start_queued = False
        self._pending_writes = []
        self._pending_write_samples = 0

    # ----------------------------------------------------------------------
    # Audio path
    # ----------------------------------------------------------------------
    def _raise_if_failed(self) -> None:
        error = self._error or self._overflow_error
        if error:
            raise error

    def _ensure_vad(self):
        if self.vad_model is None:
            self.vad_model = self._vad_factory()
            self.vad_window = int(self.vad_model.window_size())
        return self.vad_model

    def process_audio(self, audio_data: bytes, sample_rate: int = 16000) -> List[stt_pb2.TranscriptEvent]:
        """Process an audio chunk through the VAD and return transcript events."""
        if self._closed:
            # The stream is already being torn down; the recognizer is gone.
            return []

        # Azure failures are propagated, never swallowed.
        self._raise_if_failed()

        # Monotonic, not wall time: every deadline that waits on Azure or on
        # the stream is a difference of this value, and a stepped wall clock
        # (NTP, a VM correcting its drift) would expire the flush budget before
        # Azure's final could land. Only event timestamps use the wall clock.
        now = time.monotonic()
        self.chunk_count += 1

        # Everything the SDK threads produced since the last call.
        events = self._drain(now)
        self._raise_if_failed()

        # A stop that never completes would leave the session unable to
        # restart recognition, transcribing nothing while looking healthy.
        if self._stop_pending and (now - self._stop_issued_at) * 1000 >= _STOP_TIMEOUT_MS:
            raise AzureSTTError(
                f"azure stop_continuous_recognition did not complete within {_STOP_TIMEOUT_MS}ms"
            )

        # Flush budget expired: degrade to the latest partial.
        if self._flushing and now >= self._flush_deadline:
            resolved = self._resolve_flush(now, final_text=None)
            if resolved:
                events.append(resolved)

        if self.gate.is_active:
            # Safety limit on one utterance, in audio time like the gate.
            spoken_ms = (self.audio_position - (self.gate.speech_start_time or 0.0)) * 1000
            if spoken_ms >= self.max_speech_duration_ms:
                self._force_endpoint(now, f"speech exceeded {self.max_speech_duration_ms}ms")
            # The stream stood still mid-utterance. Audio time cannot notice
            # that: no audio, no clock.
            elif self._last_audio_at and (
                (now - self._last_audio_at) * 1000 >= self.audio_inactivity_timeout_ms
            ):
                self._force_endpoint(
                    now, f"no audio for {(now - self._last_audio_at) * 1000:.0f}ms")

        samples = np.frombuffer(audio_data, dtype=np.int16)
        if len(samples) == 0:
            return events
        self._last_audio_at = now

        # Azure and the VAD are both fed 16 kHz.
        if sample_rate != SAMPLE_RATE and sample_rate > 0:
            if self.chunk_count == 1:
                print(f"[AzureSTTSession] Resampling from {sample_rate}Hz to {SAMPLE_RATE}Hz")
            from scipy import signal
            num_samples = int(len(samples) * SAMPLE_RATE / sample_rate)
            samples = signal.resample(samples, num_samples).astype(np.int16)

        vad = self._ensure_vad()
        if not self._warned_no_language and not self._language_hint and not self.fallback_locale:
            self._warned_no_language = True
            print("[AzureSTTSession] WARNING: no language declared and AZURE_STT_LOCALE is "
                  "not set. The stream will fail at the first utterance unless a "
                  "language arrives before it.")

        self._window_buffer = np.concatenate((self._window_buffer, samples))
        while len(self._window_buffer) >= self.vad_window:
            window = self._window_buffer[:self.vad_window]
            self._window_buffer = self._window_buffer[self.vad_window:]
            if self._flushing and self._flush_forced:
                self._hold(window)
                continue
            events.extend(self._release_held(vad, now))
            events.extend(self._on_window(vad, window, now))

        self._raise_if_failed()
        return events

    def _hold(self, window: np.ndarray) -> None:
        """Keep one window back while a forced flush is pending."""
        self._held.append(window)
        self._held_samples += len(window)
        while self._held_samples > _MAX_PENDING_SAMPLES and self._held:
            self._held_samples -= len(self._held.pop(0))

    def _release_held(self, vad, now: float) -> List[stt_pb2.TranscriptEvent]:
        """Put the windows a forced flush held back through the gate, in order."""
        if not self._held:
            return []
        held, self._held, self._held_samples = self._held, [], 0
        events: List[stt_pb2.TranscriptEvent] = []
        for window in held:
            events.extend(self._on_window(vad, window, now))
        return events

    def _on_window(self, vad, window: np.ndarray, now: float) -> List[stt_pb2.TranscriptEvent]:
        """Rule on one VAD window, then put its audio where it belongs.

        The window is voiced or not; everything that follows from that is the
        gate's. What is left here is what is Azure's: when to start and stop
        recognition, and which windows to send.
        """
        events: List[stt_pb2.TranscriptEvent] = []

        window_float = window.astype(np.float32) / 32768.0
        rms = float(np.sqrt(np.mean(window_float ** 2)))
        # The energy gate is only a cheap skip for digital silence in front of
        # the VAD; it decides nothing on its own.
        voiced = rms >= self.rms_threshold and bool(vad.is_speech(window_float))
        self.audio_position += len(window) / SAMPLE_RATE

        if voiced and self._flushing:
            # The user is already speaking again. Waiting out the budget would
            # delay speech_started by as much and cost the new utterance its
            # onset, so the flush ends here, on whatever Azure has delivered.
            print(f"[AzureSTTSession] Speech resumed {(now - self._flush_started) * 1000:.0f}ms "
                  f"into the flush: resolving now so the new utterance keeps its onset")
            resolved = self._resolve_flush(now, final_text=None)
            if resolved:
                events.append(resolved)

        for signal in self.gate.observe(
            voiced=voiced, samples=len(window), now=self.audio_position
        ):
            if signal == GateSignal.UTTERANCE_BEGAN:
                self._begin_utterance()
            elif signal == GateSignal.PAUSE_RESCUED:
                pause = self.gate.rescued_pauses[-1]
                print(f"[AzureSTTSession] Pause rescued ({pause['pause_ms']}ms, "
                      f"{pause['into_window_ms']}ms into the window)")
            elif signal == GateSignal.SPEECH_STARTED:
                events.append(self._boundary_event(started=True))
            elif signal == GateSignal.SPEECH_CONFIRMED:
                print(f"[AzureSTTSession] Barge-in signal ({self.gate.voiced_ms:.0f}ms voiced)")
                events.append(self._boundary_event(confirmed=True))
            elif signal == GateSignal.SPEECH_ENDED:
                events.append(self._boundary_event(ended=True))
            elif signal == GateSignal.FINALIZE:
                print("[AzureSTTSession] Endpointing ceiling reached"
                      if self.gate.last_exit_reason == "ceiling"
                      else "[AzureSTTSession] Continuation window expired")
                self._begin_flush(now)

        if self.gate.is_active:
            # Inside an utterance every window goes to Azure, pauses included:
            # speech may resume, and then the pause belongs to the utterance.
            self._feed_azure(window)
        else:
            # Outside one, keep the most recent audio as the next onset.
            self._pre_roll = np.concatenate((self._pre_roll, window))[-_PRE_ROLL_SAMPLES:]

        return events

    def _begin_utterance(self) -> None:
        """The gate opened an utterance: recognise it."""
        self.transcript_id = f"azure_{uuid.uuid4().hex[:8]}"
        try:
            choice = self._choose_locale()
        except AzureSTTError as e:
            # Sticky, like an Azure error: the stream is over.
            self._error = e
            raise
        self._ensure_recognizer(choice)
        print(f"[AzureSTTSession] Speech started (locale={self.locale})")

        self._start_recognition()
        # The audio from just before the VAD triggered, so the first word is
        # not clipped.
        pre_roll, self._pre_roll = self._pre_roll, np.empty(0, dtype=np.int16)
        self._feed_azure(pre_roll)

    def reset(self) -> None:
        """Drop whatever is open and start from silence."""
        now = time.monotonic()
        if self._recognition_running:
            self._stop_recognition(now)
        self.gate.reset()
        self._end_utterance()
        self._window_buffer = np.empty(0, dtype=np.int16)
        self._pre_roll = np.empty(0, dtype=np.int16)
        self._held, self._held_samples = [], 0
        self._last_audio_at = 0.0
        if self.vad_model is not None:
            try:
                self.vad_model.reset()
            except Exception as e:
                print(f"[AzureSTTSession] VAD reset error: {e}")

    def finalize(self) -> List[stt_pb2.TranscriptEvent]:
        """Resolve whatever is still open because the audio stream ended.

        Runs off the event loop, so unlike ``process_audio`` it may wait: an
        utterance still open is ended here, and Azure's final for it is
        awaited for up to the flush budget before it degrades to the latest
        partial. A hang-up in mid-sentence therefore still delivers the turn.
        """
        if self._closed:
            return []

        now = time.monotonic()
        events = self._drain(now)
        self._raise_if_failed()

        if self.gate.is_active:
            self._force_endpoint(now, "audio stream ended")

        budget_spent = False
        while self._flushing:
            self._wake.clear()
            now = time.monotonic()
            events.extend(self._drain(now))
            self._raise_if_failed()
            if not self._flushing:
                break
            remaining = self._flush_deadline - now
            if budget_spent or remaining <= 0:
                resolved = self._resolve_flush(now, final_text=None)
                if resolved:
                    events.append(resolved)
                break
            # Woken by the SDK thread that queued something, or timed out: then
            # the budget is spent, and one last drain decides.
            budget_spent = not self._wake.wait(remaining)
        return events

    def close(self) -> None:
        """Release the recognizer, its signal handlers and its push stream."""
        if self._closed:
            return
        self._closed = True
        self._release_recognizer()


class AzureSTTProvider(STTProvider):
    """Azure AI Speech recognition, with the local Silero VAD and the gate.

    Selected with ``STT_PROVIDER=azure``. ``AZURE_SPEECH_KEY`` and
    ``AZURE_SPEECH_REGION`` have no default and are required. There is no
    fallback: a service that cannot reach Azure with them does not transcribe.
    """

    # Nothing local to keep warm, and a warm-up would be a billed request.
    keep_warm = False

    def __init__(self):
        self.speech_config = None
        self.model_ready = False
        self._vad_model_path: Optional[str] = None
        # Sessions each build their own VAD; the provider keeps the reaper,
        # which is deliberately shared.
        self._reaper: Optional[_AsyncHandleReaper] = None

        if not AZURE_SPEECH_AVAILABLE:
            print("[AzureSTTProvider] azure-cognitiveservices-speech is not installed. "
                  "Build the stt-service image with --build-arg STT_PROVIDER=azure")

        # Credentials. Never log the key.
        self.speech_key = _env_str("AZURE_SPEECH_KEY", "")
        self.region = _env_scalar("AZURE_SPEECH_REGION", "")

        # Language. The agent's declared language picks the locale through the
        # map; AZURE_STT_LOCALE is only for sessions that declare none. A value
        # that is not one locale raises here, which stops the service.
        self.locale_map = _parse_locale_map(_env_scalar("AZURE_SPEECH_LOCALE_MAP", DEFAULT_LOCALE_MAP))
        self.fallback_locale = _parse_fallback_locale(_env_scalar("AZURE_STT_LOCALE", ""))

        self.profanity = _env_scalar("AZURE_STT_PROFANITY", "raw").lower()
        self.flush_budget_ms = _env_int("AZURE_STT_FLUSH_BUDGET_MS", 300)
        self.confidence_floor = _env_float("AZURE_STT_CONFIDENCE_FLOOR", 0.30)

        # Turn-taking: the same variables, defaults and meaning as for the
        # whisper provider. .env.example documents them.
        self.vad_threshold = _env_float("VAD_THRESHOLD", 0.5)
        self.silence_duration_ms = _env_int("VAD_SILENCE_DURATION_MS", 800)
        self.continuation_window_ms = _env_int("VAD_CONTINUATION_WINDOW_MS", 1000)
        self.max_endpointing_delay_ms = _env_int("VAD_MAX_ENDPOINTING_DELAY_MS", 2000)
        self.max_speech_duration_ms = _env_int("VAD_MAX_SPEECH_DURATION_MS", 30000)
        self.audio_inactivity_timeout_ms = _env_int("VAD_AUDIO_INACTIVITY_TIMEOUT_MS", 1500)
        self.rms_threshold = _env_float("VAD_RMS_THRESHOLD", 0.008)
        self.barge_in_min_speech_ms = _env_int("BARGE_IN_MIN_SPEECH_MS", 600)

        without_language = (f"are recognised in {self.fallback_locale}"
                            if self.fallback_locale else "fail")
        print(f"[AzureSTTProvider] Config: region={self.region or '(unset)'}, "
              f"languages={sorted(self.locale_map)}, profanity={self.profanity}; "
              f"sessions that declare no language {without_language}")
        print(f"[AzureSTTProvider] Turn-taking: threshold={self.vad_threshold}, "
              f"silence_ms={self.silence_duration_ms}, "
              f"continuation_window_ms={self.continuation_window_ms}, "
              f"barge_in_min_speech_ms={self.barge_in_min_speech_ms}, "
              f"flush_budget_ms={self.flush_budget_ms}, "
              f"confidence_floor={self.confidence_floor}")

    @property
    def name(self) -> str:
        return "azure"

    @property
    def is_available(self) -> bool:
        # The VAD is local and mandatory: without it there is no turn-taking,
        # so the Speech SDK alone is not enough.
        return AZURE_SPEECH_AVAILABLE and SHERPA_ONNX_AVAILABLE

    async def initialize(self) -> bool:
        """Build the SpeechConfig and prove the local VAD loads.

        Returns False on any misconfiguration, naming it; with no fallback
        provider behind this one, that stops the service. Azure itself is not
        probed here: a rejected key surfaces on the first utterance.
        """
        if not AZURE_SPEECH_AVAILABLE:
            print("[AzureSTTProvider] FATAL: azure-cognitiveservices-speech is not "
                  "installed. Build the stt-service image with --build-arg STT_PROVIDER=azure")
            return False
        if not SHERPA_ONNX_AVAILABLE:
            print("[AzureSTTProvider] FATAL: sherpa-onnx is not installed; it runs the "
                  "Silero VAD this provider takes its turns from")
            return False

        missing = [name for name, value in (
            ("AZURE_SPEECH_KEY", self.speech_key),
            ("AZURE_SPEECH_REGION", self.region),
        ) if not value]
        if missing:
            print(f"[AzureSTTProvider] FATAL: {' and '.join(missing)} "
                  f"{'is' if len(missing) == 1 else 'are'} not set. STT_PROVIDER=azure "
                  f"requires both, from your own Azure AI Speech resource")
            return False
        if self.profanity not in _PROFANITY_OPTIONS:
            print(f"[AzureSTTProvider] FATAL: AZURE_STT_PROFANITY='{self.profanity}' is "
                  f"invalid; expected one of {sorted(_PROFANITY_OPTIONS)}")
            return False

        self._vad_model_path = find_vad_model()
        if not self._vad_model_path:
            print("[AzureSTTProvider] FATAL: the Silero VAD model was not found. Run "
                  "download_silero_vad.py, or point SILERO_VAD_MODEL_PATH at the file")
            return False

        try:
            config = speechsdk.SpeechConfig(subscription=self.speech_key, region=self.region)
            # REQUIRED for NBest confidence; it is not the default.
            config.output_format = speechsdk.OutputFormat.Detailed
            config.set_profanity(getattr(speechsdk.ProfanityOption, _PROFANITY_OPTIONS[self.profanity]))
            config.set_property(
                speechsdk.PropertyId.Speech_SegmentationSilenceTimeoutMs,
                str(_SEGMENTATION_SILENCE_MS),
            )
            config.set_property(
                speechsdk.PropertyId.Speech_SegmentationMaximumTimeMs,
                str(_SEGMENTATION_MAX_MS),
            )
            self.speech_config = config

            # Build one VAD here purely to prove the model really loads, then
            # drop it. Sessions get their own.
            create_vad(self._vad_model_path, self.vad_threshold)

            if self._reaper is not None:
                self._reaper.shutdown()
            self._reaper = _AsyncHandleReaper()

            self.model_ready = True
            print(f"[AzureSTTProvider] Initialization complete (VAD model: {self._vad_model_path})")
            return True

        except Exception as e:
            print(f"[AzureSTTProvider] Initialization failed: {e}")
            import traceback
            traceback.print_exc()
            return False

    def create_session(self, session_id: str, participant_id: str) -> Optional[AzureSTTSession]:
        """Create a new transcription session."""
        if not self.model_ready or self._reaper is None:
            return None

        config = {
            'vad_threshold': self.vad_threshold,
            'silence_duration_ms': self.silence_duration_ms,
            'continuation_window_ms': self.continuation_window_ms,
            'max_endpointing_delay_ms': self.max_endpointing_delay_ms,
            'max_speech_duration_ms': self.max_speech_duration_ms,
            'audio_inactivity_timeout_ms': self.audio_inactivity_timeout_ms,
            'rms_threshold': self.rms_threshold,
            'barge_in_min_speech_ms': self.barge_in_min_speech_ms,
            'locale_map': self.locale_map,
            'fallback_locale': self.fallback_locale,
            'flush_budget_ms': self.flush_budget_ms,
            'confidence_floor': self.confidence_floor,
        }
        model_path, threshold = self._vad_model_path, self.vad_threshold

        return AzureSTTSession(
            session_id=session_id,
            participant_id=participant_id,
            speech_config=self.speech_config,
            vad_factory=lambda: create_vad(model_path, threshold),
            reaper=self._reaper,
            config=config,
        )

    async def cleanup(self) -> None:
        """Clean up resources."""
        self.speech_config = None
        self.model_ready = False
        if self._reaper is not None:
            self._reaper.shutdown()
            self._reaper = None
        print("[AzureSTTProvider] Cleanup completed")

    def get_capabilities(self) -> dict:
        return {
            "supports_streaming": True,
            "supports_gpu": False,
            # One locale per session: the declared language's, or the fallback.
            "supports_auto_detect": False,
            "model": "azure-speech",
            "region": self.region,
            "supported_languages": sorted(self.locale_map),
            "model_size_mb": 0,
            "latency_ms": "partials while speaking; final within the flush budget",
        }
